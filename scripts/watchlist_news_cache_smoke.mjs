import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN ?? `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const key = 'arbitrade.watchlistNews.briefing.v1'
const path = '/api/watchlist/news'
function briefing(minute, headline, status = 'ok', count = 1) {
  const updated_at = `2026-12-08T19:${minute}:00Z`
  const items = headline ? Array.from({ length: count }, (_, index) => ({
    id: `story-${minute}-${index}`, headline: count === 1 ? headline : `${headline} ${index + 1}`,
    tickers: ['AAPL'], published_at: updated_at,
  })) : []
  return { status, updated_at, items }
}

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  for (const width of [320, 390, 1440]) {
    const mobile = width < 700
    const reduced = width === 320
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile,
      reducedMotion: reduced ? 'reduce' : 'no-preference' })
    page.setDefaultTimeout(8000)
    await seedOpeningChart(page)
    const frame = page.getByRole('region', { name: 'Watchlist news', exact: true })
    const date = frame.locator('.watchlist-news-header time')
    const headlines = frame.locator('.watchlist-news-list strong')
    const updating = frame.locator('.watchlist-news-header').getByRole('status')
      .filter({ hasText: /^(Updating…|Loading saved headlines…)$/ })
    const old = briefing('00', 'Previous watchlist headline')
    const fresh = { ...briefing('15', 'Replacement watchlist headline', 'partial', 4),
      coverage: { filings_checked: 42, watched: 43, researched: 35 } }
    const empty = briefing('30')
    let stars = ['AAPL'], response = old, hold
    await page.route('**/api/starred-charts', route => route.fulfill({ json: stars }))
    await page.route(url => url.pathname === path, async route => {
      if (hold) await hold.promise
      if (!response) return route.abort()
      await route.fulfill({ json: response })
    })
    async function openAI() {
      await page.getByRole(mobile ? 'button' : 'tab', { name: 'AI', exact: true }).click()
    }
    async function checkList(expected) {
      await frame.locator(`time[datetime="${expected.updated_at}"]`).first().waitFor()
      assert.equal(await date.getAttribute('datetime'), expected.updated_at)
      await checkHeadlines(expected)
    }
    async function checkHeadlines(expected) {
      assert.deepEqual(await headlines.allTextContents(), expected.items.map(item => item.headline))
      assert.equal(await frame.getByText(/News coverage is limited|Checked filings for .* · Researched/).count(), 0)
    }
    async function saved() {
      return page.evaluate(key => JSON.parse(localStorage.getItem(key)), key)
    }
    async function whileChecking(open, check) {
      hold = Promise.withResolvers()
      const checking = page.waitForRequest(req => new URL(req.url()).pathname === path)
      try {
        await open()
        await checking
        await check()
      } finally {
        hold.resolve()
        hold = null
      }
    }
    function reloadWhileChecking(check) {
      return whileChecking(async () => {
        await page.reload({ waitUntil: 'domcontentloaded' })
        await openAI()
      }, check)
    }
    async function checkUpdating(expected) {
      await updating.waitFor()
      assert.equal(await date.isVisible(), false)
      assert(await updating.evaluate(node => {
        const heading = node.closest('header').querySelector('h2')
        return node.offsetLeft === heading.offsetLeft && node.offsetTop >= heading.offsetTop + heading.offsetHeight
      }))
      await checkHeadlines(expected)
    }
    async function watchHeight() {
      await frame.evaluate(node => {
        const heights = [node.offsetHeight]
        const observer = new ResizeObserver(() => {
          if (heights.at(-1) !== node.offsetHeight) heights.push(node.offsetHeight)
        })
        observer.observe(node)
        window.readNewsHeights = () => {
          observer.disconnect()
          if (heights.at(-1) !== node.offsetHeight) heights.push(node.offsetHeight)
          return heights
        }
      })
    }
    async function checkSlide(direction) {
      await updating.waitFor({ state: 'hidden' })
      await page.waitForFunction(() => {
        const frame = document.querySelector('.watchlist-news-frame')
        return frame.offsetHeight === frame.firstElementChild.offsetHeight + 2 && !frame.getAnimations().length
      })
      const heights = await page.evaluate(() => window.readNewsHeights())
      assert.equal(Math.sign(heights.at(-1) - heights[0]), direction, `Unexpected news panel heights: ${heights}`)
      if (reduced) assert.equal(heights.length, 2, `Reduced motion height jumping: ${heights}`)
      else assert(heights.length > 3 && heights.slice(1).every((height, index) =>
        Math.sign(height - heights[index]) === direction), `Expected a smooth news panel slide: ${heights}`)
    }

    await page.goto(origin)
    await openAI()
    await checkList(old)
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.starred === 'AAPL', key)
    assert.deepEqual((await saved()).briefing, old)
    response = fresh
    await reloadWhileChecking(async () => {
      await checkUpdating(old)
      await watchHeight()
    })
    await checkList(fresh)
    await checkSlide(1)
    assert.deepEqual((await saved()).briefing, fresh)

    const fewer = briefing('20', 'Fewer watchlist headlines', 'ok', 2)
    response = fewer
    if (mobile) await page.getByRole('button', { name: 'Chart', exact: true }).click()
    else await page.getByRole('tab', { name: 'Indicators', exact: true }).click()
    await openAI()
    await checkList(fresh)
    await page.locator('.watchlist-news-header .market-preview-arrow').click()
    const expandedHeader = page.locator('.watchlist-news-headlines .watchlist-news-reader-header')
    const expandedDate = expandedHeader.locator('time')
    await expandedDate.waitFor()
    const expandedDateX = await expandedDate.evaluate(node => node.offsetLeft)
    await whileChecking(() => page.locator('.watchlist-news-refresh').click(), async () => {
      const status = expandedHeader.getByRole('status').filter({ hasText: /^Updating…$/ })
      await status.waitFor()
      assert.equal(await expandedDate.isVisible(), false)
      assert.equal(await status.evaluate(node => node.offsetLeft), expandedDateX)
      await page.locator('.watchlist-news-headlines').getByRole('button', { name: 'Back to AI' }).click()
      await page.locator('.watchlist-news-headlines').waitFor({ state: 'detached' })
      await checkUpdating(fresh)
      await watchHeight()
    })
    await checkList(fewer)
    await checkSlide(-1)

    for (const failure of [null, { status: 'unavailable', items: [], updated_at: null }]) {
      response = failure
      await reloadWhileChecking(() => checkUpdating(fewer))
      await frame.getByText('Showing the last available briefing.').waitFor()
      await updating.waitFor({ state: 'hidden' })
      await checkList(fewer)
      assert.deepEqual((await saved()).briefing, fewer)
    }
    response = empty
    await whileChecking(() => frame.getByRole('button', { name: 'Check again' }).click(), () => checkUpdating(fewer))
    await frame.getByText('No new relevant updates to report.').waitFor()
    await checkList(empty)
    assert.deepEqual((await saved()).briefing, empty)
    await reloadWhileChecking(() => checkUpdating(empty))

    stars = ['MSFT']
    response = briefing('45', 'Changed watchlist headline')
    await reloadWhileChecking(async () => {
      await frame.getByText('Loading headlines…').waitFor()
      assert.equal(await date.count(), 0)
    })
    await checkList(response)
    assert.equal((await saved()).starred, 'MSFT')
    await page.close()
    console.log(`${width}px: verified cached headlines and Updating… on reload and re-entry, ${reduced ? 'instant' : 'sliding'} expansion and contraction, failure, retry, and cache scope.`)
  }
} finally {
  await browser.close()
}
