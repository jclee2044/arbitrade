import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const updatedAt = new Date().toISOString()
const items = Array.from({ length: 6 }, (_, index) => ({
  id: `azure-swell-${index}`, headline: `Briefing headline ${index + 1}`,
  tickers: index === 0 ? ['NVDA'] : index === 5 ? ['AMZN'] : ['MSFT'],
  event_at: updatedAt, published_at: updatedAt,
}))
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })

try {
  for (const width of [1440, 390, 320]) {
    const phone = width < 700
    const reduced = width === 320
    const page = await browser.newPage({ viewport: { width, height: 820 }, isMobile: phone,
      hasTouch: phone, reducedMotion: reduced ? 'reduce' : 'no-preference' })
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await seedOpeningChart(page)
    const newsHold = Promise.withResolvers()
    let newsRequests = 0, reportRequests = 0
    await page.route(url => url.pathname === '/api/watchlist/news', async route => {
      if (new URL(route.request().url()).searchParams.has('manual')) await newsHold.promise
      newsRequests++
      return route.fulfill({ json: { status: 'ok', items, more_items: [], updated_at: updatedAt } })
    })
    const reportState = { schedule_enabled: false, report: null, revision: 1 }
    await page.route(url => url.pathname === '/api/market-analysis', route => route.fulfill({ json: reportState }))
    await page.route(url => url.pathname === '/api/market-analysis/run', route => {
      assert.equal(route.request().method(), 'POST')
      reportRequests++
      reportState.manual_status = 'running'
      reportState.manual_progress = { phase: 'reviewing_charts', completed: 3, total: 5 }
      return route.fulfill({ status: 202, json: reportState })
    })

    await page.goto(origin)
    await page.getByRole(phone ? 'button' : 'tab', { name: 'AI', exact: true }).click()
    const run = page.getByRole('button', { name: 'Refresh market analysis', exact: true })
    const tickerText = 'NVDA, MSFT, and 1 more'
    const news = page.getByRole('button', { name: `View all headlines for ${tickerText}`, exact: true })
    assert.equal(await page.getByRole('button', { name: 'Run fresh analysis' }).count(), 0)
    await news.waitFor()
    assert.equal(await news.innerText(), tickerText)
    assert.equal(await news.locator('svg path').getAttribute('d'), 'M5 12h14 M12 5l7 7-7 7')
    const alignment = await news.evaluate(button => {
      const style = getComputedStyle(button)
      const { left, right } = button.getBoundingClientRect()
      const label = button.querySelector('span').getBoundingClientRect()
      const arrow = button.querySelector('svg').getBoundingClientRect()
      return [style.textAlign, style.justifyContent, label.left - left, right - arrow.right, arrow.width]
    })
    assert.deepEqual(alignment, ['start', 'space-between', 13, 13, 18])

    {
      const button = news
      await button.scrollIntoViewIfNeeded()
      if (!phone) await button.hover()
      const details = await button.evaluate(async (element, reduced) => {
        const style = getComputedStyle(element)
        const image = new Image()
        image.src = style.backgroundImage.slice(5, -2)
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0)
        const palette = [71, 327, 583, 839].map(x => [...context.getImageData(x, 0, 1, 1).data].slice(0, 3))
        const [animation] = element.getAnimations()
        if (reduced) return { image: [image.naturalWidth, image.naturalHeight], palette, position: style.backgroundPositionX,
          color: style.color, size: style.backgroundSize, font: style.fontSize, weight: style.fontWeight, animation: style.animationName }
        const duration = animation.effect.getTiming().duration
        await new Promise(resolve => requestAnimationFrame(resolve))
        const started = animation.currentTime > 0 && animation.playState === 'running'
        animation.pause()
        await animation.ready
        const positions = [0, .25, .75, 1, 1.25].map(phase => {
          animation.currentTime = duration * phase
          return Math.round(parseFloat(style.backgroundPositionX) * 100) / 100
        })
        animation.play()
        return { image: [image.naturalWidth, image.naturalHeight], palette, positions, duration, started,
          color: style.color, size: style.backgroundSize, font: style.fontSize, weight: style.fontWeight,
          animation: style.animationName, iterations: style.animationIterationCount, timing: style.animationTimingFunction }
      }, reduced)
      assert.deepEqual(details, {
        image: [1024, 1], palette: [[184, 225, 248], [158, 204, 242], [132, 183, 236], [158, 204, 242]],
        color: 'rgb(7, 28, 57)', size: '520% 100%', font: '13px', weight: '550',
        ...(reduced ? { position: '0px', animation: 'none' } : {
          positions: [0, -30.95, -92.86, 0, -30.95], duration: 6400, started: true,
          animation: 'azure-swell', iterations: 'infinite', timing: 'linear',
        }),
      })
    }

    async function checkRefresh(button) {
      await button.and(page.locator('[aria-busy="true"]:disabled')).waitFor()
      const angles = await button.locator('svg').evaluate(svg => {
        const animation = svg.getAnimations().find(item => item.animationName === 'ai-refresh-turn')
        if (!animation) return []
        animation.pause()
        return [0, 120, 300, 600, 900, 1120, 1400, 1620].map(ms => {
          animation.currentTime = ms
          const m = new DOMMatrix(getComputedStyle(svg).transform)
          return Math.atan2(m.b, m.a) * 180 / Math.PI
        })
      })
      const expected = reduced ? [] : [0, 125, -119, -31, -4, 0, 0, 125]
      assert.equal(angles.length, expected.length)
      expected.forEach((angle, i) => assert(Math.abs(angles[i] - angle) < 1, JSON.stringify(angles)))
    }

    const requestsBeforeOpen = newsRequests
    await news.click({ position: { x: 8, y: 22 } })
    const list = page.locator('.watchlist-news-headlines')
    await list.getByText(items.at(-1).headline, { exact: true }).waitFor()
    assert.equal(newsRequests, requestsBeforeOpen)
    const refreshNews = list.getByRole('button', { name: 'Refresh watchlist news' })
    await refreshNews.click()
    try { await checkRefresh(refreshNews) } finally { newsHold.resolve() }
    await refreshNews.and(page.locator(':enabled')).waitFor()
    assert.equal(await refreshNews.locator('svg').evaluate(svg => svg.getAnimations().length), 0)
    await list.getByRole('button', { name: 'Back to AI' }).click()
    await list.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Market analysis', exact: true }).click()
    await run.click()
    await page.getByText('Running fresh market analysis…', { exact: true }).waitFor()
    assert.equal(reportRequests, 1)
    assert.equal(await run.isDisabled(), true)
    const progress = page.getByRole('progressbar', { name: 'Market analysis progress' })
    await progress.and(page.locator('[aria-valuenow="60"]')).waitFor()
    assert.equal(await progress.getAttribute('aria-valuenow'), '60')
    await checkRefresh(run)
    assert.deepEqual(errors, [])
    console.log(width, 'news gradient, refresh from empty report, 60% progress and motion passed')
    await page.close()
  }
} finally {
  await browser.close()
}
