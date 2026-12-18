import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const hosted = Boolean(process.env.ARBITRADE_SMOKE_ORIGIN)
const path = '/api/watchlist/news'
const stamp = '2026-12-08T16:00:00Z'
const extraTicker = { 1: 'NVDA', 7: 'AMD', 9: 'MSFT', 12: 'TSLA' }
const fixture = Array.from({ length: 14 }, (_, index) => ({
  id: `fixture-${index + 1}`, headline: `Material event ${index + 1}`,
  tickers: ['AAPL', extraTicker[index + 1]].filter(Boolean), published_at: stamp, event_at: stamp,
}))
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })

try {
  for (const width of [1440, 390, 320]) {
    const phone = width < 700
    const page = await browser.newPage({ viewport: { width, height: phone ? 540 : 900 }, isMobile: phone,
      hasTouch: phone, reducedMotion: width === 320 ? 'reduce' : 'no-preference' })
    if (width === 390) await page.clock.install()
    await seedOpeningChart(page)
    if (hosted) {
      let checked = false
      await page.route(url => url.pathname === path, route => {
        if (route.request().method() === 'POST') checked = true
        return route.fulfill({ headers: { 'X-News-Refresh-Seconds': checked ? '10800' : '0' }, json: checked ? {
          status: 'partial', items: fixture.slice(0, 6), more_items: fixture.slice(6), updated_at: stamp,
          coverage: { filings_checked: 42, watched: 43, researched: 35 },
        } : { status: 'not_checked', items: [], more_items: [], updated_at: null } })
      })
      await page.route(url => url.pathname === `${path}/${fixture.at(-1).id}`, route => route.fulfill({ json: {
        ...fixture.at(-1), summary: 'Fixture story detail.', why: 'The event may affect operations.', sources: [],
      } }))
    } else {
      assert((await page.request.post(origin + '/api/fixture/watchlist-news/limit?seed=false')).ok())
    }
    const errors = [], requests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname
      if (pathname.startsWith(path)) requests.push(pathname)
    })
    const response = page.waitForResponse(response => new URL(response.url()).pathname === path)
    const automaticResponse = () => page.waitForResponse(res => new URL(res.url()).searchParams.get('automatic') === 'true')
    const firstScan = automaticResponse()
    await page.goto(origin)
    const ai = phone ? page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
      : page.getByRole('tab', { name: 'AI', exact: true })
    await ai.click()
    const preview = page.locator('section.watchlist-news-frame')
    assert.equal((await response).request().method(), 'GET')
    const initial = await firstScan
    assert.equal(initial.request().method(), 'POST')
    assert.equal(initial.headers()['x-news-refresh-seconds'], '10800')
    await preview.getByText('Material event 5', { exact: true }).waitFor()
    assert.deepEqual(requests, [path, path], 'First foreground visit read the cache and requested the due scan')
    if (!hosted) {
      const scanned = await initial.json()
      for (const read of [await page.request.post(origin + path), await page.request.get(origin + path + '?manual=true'),
                          await page.request.post(origin + path + '?automatic=true')]) {
        assert.equal((await read.json()).checked_at, scanned.checked_at)
        assert.equal(read.headers()['x-news-refresh-seconds'], '10800')
      }
    }
    async function manualRefresh(container) {
      const button = container.getByRole('button', { name: 'Refresh watchlist news' })
      const [header, bounds, gear] = await container.locator('header').evaluate(node =>
        [node, node.querySelector('.ai-refresh'), node.querySelector('[aria-controls="news-settings"]')]
          .map(element => element.getBoundingClientRect().toJSON()))
      assert(gear.right > header.right - 24 && bounds.right <= gear.left + 1 && gear.left - bounds.left < 60,
        JSON.stringify({ header, bounds, gear }))
      const sent = page.waitForResponse(res => new URL(res.url()).searchParams.get('manual') === 'true')
      await button.click()
      const result = await sent
      assert.equal(result.request().method(), 'POST')
      await page.waitForFunction(() => !document.querySelector('.watchlist-news-refresh').disabled)
      return result.json()
    }
    assert.equal(await preview.locator('.watchlist-news-refresh').count(), 0)
    const previewArrow = preview.locator('.market-preview-arrow')
    const arrowPosition = await previewArrow.evaluate(node => {
      const icon = node.getBoundingClientRect(), header = node.closest('header').getBoundingClientRect()
      return [icon.width, header.right - icon.right, icon.y + icon.height / 2 - header.y - header.height / 2]
    })
    assert(arrowPosition[0] === 31 && Math.abs(arrowPosition[1] - 12) < 1 && Math.abs(arrowPosition[2]) < 1, JSON.stringify(arrowPosition))
    await previewArrow.click()
    const drawer = page.locator('.watchlist-news-headlines')
    const gear = drawer.getByRole('button', { name: 'Watchlist news settings' })
    await gear.click()
    const size = drawer.getByLabel('Headlines on the AI tab')
    await size.selectOption('3')
    assert.equal(await preview.locator('li').count(), 3)
    assert.equal(await page.evaluate(() => localStorage.getItem('arbitrade.watchlistNews.previewLimit')), '3')
    await size.selectOption('5')
    await gear.click()
    const first = await manualRefresh(drawer)
    await drawer.getByRole('button', { name: 'Back to AI' }).click()
    await drawer.waitFor({ state: 'detached' })
    await preview.getByText('Material event 5', { exact: true }).waitFor()
    assert.equal(await preview.locator('header').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(224, 241, 249)')
    const { items, more_items: more, updated_at: updatedAt } = first
    assert.equal(items.length, 6)
    assert.equal(more.length, 8)
    assert.deepEqual(await preview.locator('li strong').allTextContents(), items.slice(0, 5).map(item => item.headline))
    const coverageCopy = /News coverage is limited|Checked filings for .* · Researched/
    assert.equal(await preview.getByText(coverageCopy).count(), 0)
    assert(more.every(item => !('summary' in item || 'sources' in item)))

    await preview.getByText('Updating…', { exact: true }).waitFor({ state: 'hidden' })
    let before = requests.length
    const heading = preview.getByRole('heading', { name: 'Watchlist news' })
      .getByRole('button', { name: 'Watchlist news' })
    const opener = preview.locator('.watchlist-news-more')
    assert.equal(await opener.innerText(), 'AAPL, NVDA, and 3 more')
    assert.equal(await opener.getAttribute('aria-label'), 'View all headlines for AAPL, NVDA, and 3 more')
    const list = page.locator('.watchlist-news-headlines')
    const last = list.getByRole('button', { name: /^Material event 14\b/ })
    const back = list.getByRole('button', { name: 'Back to AI' })
    if (phone) await heading.tap()
    else await heading.click()
    await last.waitFor()
    assert.equal(await list.locator('li button').count(), 14)
    const banner = list.locator('header')
    const bannerDate = banner.locator('time')
    assert.equal(await bannerDate.count(), 1, 'The expanded timestamp belongs to the sky-blue banner')
    assert.equal(await bannerDate.getAttribute('datetime'), updatedAt)
    assert.equal(await bannerDate.innerText(), await preview.locator('time.ai-briefing-date').textContent())
    assert.equal(await list.locator('.watchlist-news-frame time.ai-briefing-date').count(), 0)
    assert.equal(await banner.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(170, 219, 241)')
    assert.deepEqual(await banner.locator('h2, time, button').evaluateAll(nodes =>
      nodes.map(node => getComputedStyle(node).color)), Array(5).fill('rgb(25, 73, 100)'))
    const [titleLeft, titleBottom, dateLeft, dateTop] = await banner.evaluate(node => {
      const title = node.querySelector('h2').getBoundingClientRect()
      const date = node.querySelector('time').getBoundingClientRect()
      return [title.left, title.bottom, date.left, date.top]
    })
    assert.equal(dateLeft, titleLeft, 'The expanded timestamp aligns with its heading')
    assert(dateTop >= titleBottom, 'The expanded timestamp sits below its heading')
    assert(await back.evaluate(node => node === document.activeElement))
    await manualRefresh(list)
    before = requests.length
    await back.click()
    await list.waitFor({ state: 'detached' })
    assert(await heading.evaluate(node => node === document.activeElement))

    await opener.scrollIntoViewIfNeeded()
    const pill = await opener.boundingBox()
    const arrow = await opener.locator('svg').boundingBox()
    const lastPreview = await preview.locator('li').last().boundingBox()
    assert(arrow.x > pill.x + pill.width / 2, 'The arrow sits at the right end of the pill')
    assert(pill.y > lastPreview.y + lastPreview.height, 'The pill sits below the preview headlines')
    if (width === 320) await opener.press('Enter')
    else await opener.click({ position: { x: phone ? pill.width - 10 : 10, y: pill.height / 2 } })
    await last.waitFor()
    assert.deepEqual(await list.locator('li strong').allTextContents(), [...items, ...more].map(item => item.headline))
    assert.equal(await list.getByText(coverageCopy).count(), 0)
    assert.equal(await last.locator('strong').evaluate(node => getComputedStyle(node).userSelect), 'text')
    await page.waitForFunction(() => {
      const view = document.querySelector('#watchlist-news-view')
      const bounds = view.getBoundingClientRect()
      return bounds.left === 0 && bounds.width >= Math.min(window.innerWidth, 480) - 1
    })
    assert.equal(requests.length, before, 'Expanding the same briefing adds no news request')
    assert(await back.evaluate(node => node === document.activeElement))
    const scroll = list.locator('.watchlist-news-headlines-scroll')
    const bannerY = (await banner.boundingBox()).y
    await last.scrollIntoViewIfNeeded()
    const position = await scroll.evaluate(node => node.scrollTop)
    if (phone) assert(position > 0, 'The full list scrolls on phones')
    assert.equal((await banner.boundingBox()).y, bannerY, 'The sky-blue banner stays above the scrolling list')
    if (!hosted) {
      const unopened = await (await page.request.get(origin + path + '/' + more.at(-1).id)).json()
      assert.equal(unopened.summary, '')
      assert.equal(unopened.why, '')
    }
    await last.click()
    const reader = page.locator('.watchlist-news-reader')
    await reader.getByRole('heading', { name: 'Material event 14', exact: true }).waitFor()
    const storyBanner = reader.locator('header')
    assert.equal(await storyBanner.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(170, 219, 241)')
    assert.deepEqual(await storyBanner.locator('h2, button').evaluateAll(nodes =>
      nodes.map(node => getComputedStyle(node).color)), Array(2).fill('rgb(25, 73, 100)'))
    await reader.getByRole('heading', { name: 'Why it matters', exact: true }).waitFor()
    if (!hosted) {
      const saved = await (await page.request.get(origin + path + '/' + more.at(-1).id)).json()
      assert(saved.summary && saved.why)
    }
    assert.deepEqual(requests.slice(before), [`${path}/${more.at(-1).id}`])
    await reader.getByRole('button', { name: 'Back to headlines' }).click()
    await last.waitFor()
    assert(await last.evaluate(node => node === document.activeElement))
    assert.equal(await scroll.evaluate(node => node.scrollTop), position)
    if (phone) {
      await scroll.evaluate(node => { node.scrollTop = 0 })
      const y = Math.round((await scroll.boundingBox()).y + 30)
      const session = await page.context().newCDPSession(page)
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 10, y }] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 116, y }] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await session.detach()
    } else {
      await page.keyboard.press('Escape')
    }
    await list.waitFor({ state: 'detached' })
    assert(await opener.evaluate(node => node === document.activeElement))
    assert.deepEqual(requests.slice(before), [`${path}/${more.at(-1).id}`])

    let nextBriefing
    await page.route(url => url.pathname === path, route => route.fulfill({ json: nextBriefing }))
    async function showBriefing(updated_at, rows) {
      nextBriefing = { status: 'ok', updated_at, items: rows, more_items: [] }
      await page.reload()
      await ai.click()
      await preview.locator(`time[datetime="${updated_at}"]`).waitFor()
    }
    const five = items.slice(0, 5).map(item => ({ ...item, tickers: ['AAPL'] }))
    await showBriefing('2026-12-08T16:01:00Z', [...five, { ...items[5], tickers: ['NVDA'] }])
    assert.equal(await opener.innerText(), 'AAPL and NVDA')
    assert.equal(await preview.locator('li button').count(), 5)
    await opener.click()
    await list.getByText(items[5].headline, { exact: true }).waitFor()
    assert.equal(await list.locator('li button').count(), 6)
    await list.getByRole('button', { name: 'Back to AI' }).click()
    await list.waitFor({ state: 'detached' })
    await showBriefing('2026-12-08T16:01:30Z', [...five, { ...items[5], tickers: ['NVDA', 'AMD'] }])
    assert.equal(await opener.innerText(), 'AAPL, NVDA, and 1 more')
    await showBriefing('2026-12-08T16:02:00Z', five)
    assert.equal(await opener.count(), 0)
    const beforeHeading = requests.length
    await heading.press('Enter')
    await back.waitFor()
    assert.equal(await list.locator('li button').count(), 5)
    await back.click()
    await list.waitFor({ state: 'detached' })
    assert(await heading.evaluate(node => node === document.activeElement))
    assert.equal(requests.length, beforeHeading)

    if (width === 390) {
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      const count = requests.length
      await page.clock.fastForward('04:00:00')
      assert.equal(requests.length, count, 'Hidden PWA did not request overdue news')
      await page.evaluate(() => {
        delete document.hidden
        Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false })
        document.dispatchEvent(new Event('visibilitychange'))
        window.dispatchEvent(new Event('pageshow'))
      })
      await page.clock.fastForward('00:05:00')
      assert.equal(requests.length, count, 'Visible but unfocused dashboard stayed idle')
      const resumed = automaticResponse()
      await page.evaluate(() => {
        delete document.hasFocus
        window.dispatchEvent(new Event('focus'))
      })
      await resumed
      await preview.getByText('Updating…').waitFor({ state: 'hidden' })
      await page.clock.fastForward('02:59:59')
      assert.equal(requests.length, count + 1, 'No early foreground refresh')
      const next = automaticResponse()
      await page.clock.fastForward('00:00:02')
      await next
      assert.equal(requests.length, count + 2, 'One more check after three foreground hours')
    }

    assert.deepEqual(errors, [])
    console.log(`${width}px: verified the sky-blue headlines and story banners, pinned timestamp, heading focus, five-, six-, and fourteen-headline drawers, numeric ticker pill, and manual refresh and scheduled foreground checks`)
    await page.close()
  }
} finally {
  await browser.close()
}
