import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { inlineDate } from '../frontend/src/display-time.js'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN ?? `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const slot = '2026-12-08T16:00:00-05:00'
const day = '2026-12-08'
const paragraph = 'The saved report describes the market and its breadth.'
const linkedSummary = 'This summary belongs to the linked report.'
const cacheKey = 'arbitrade.analysis.latestReport.v6'
const revision = 7
const setup = (status, fields = {}) => ({ side: 'long', status, family: 'initial', pivot: 100,
  invalidation: 94, observed_on: '2026-12-04', status_on: day, followup_as_of: day,
  followup_complete: true, volume_confirmed: true, entry: 'in_range', distance_pct: 2, ...fields })
const row = (ticker, structure, choice = 'long') => ({ ticker, status: 'candidate', checks: {},
  entry_in_range: true, quote: { price: 102, change_pct: 2, as_of: slot }, chart_decision: { status: 'valid', choice },
  weekly_setups: { [structure.side]: structure } })
const confirmed = () => setup('confirmed', { status_on: '2026-12-04' })
const quiet = [
  row('AAPL', setup('failed', { status_on: '2026-12-07' }), 'wait'),
  row('MSFT', setup('retested', { followup_complete: false })),
  row('NVDA', setup('confirmed', { volume_confirmed: false })),
  row('TSLA', confirmed(), 'wait'),
  row('META', setup('retested', { entry: 'extended' })),
  row('COST', setup('failed_probe'), 'wait'),
]
const leaders = [
  row('MSFT', confirmed()), row('AAPL', confirmed()),
  row('AMZN', setup('confirmed', { side: 'short', status_on: '2026-12-04' }), 'short'),
  row('COST', confirmed()),
]

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  for (const width of [320, 390, 1440]) {
    console.error(`Checking Market Analysis at ${width}px`)
    const mobile = width < 700
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block' })
    page.setDefaultTimeout(8000)
    const errors = [], pinned = []
    let entries = quiet
    let summary = paragraph, generatedAt = slot, generation = 0, latestReads = 0, freshRuns = 0
    let pauseLatest, unavailable = false
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/market-analysis/run') freshRuns++
    })
    await page.route(url => url.pathname === '/api/market-analysis', async route => {
      const query = new URL(route.request().url()).searchParams
      if (query.size) pinned.push(Object.fromEntries(query))
      else {
        latestReads++
        if (pauseLatest) await pauseLatest
        if (unavailable) return route.fulfill({ status: 503 })
      }
      return route.fulfill({ json: { revision, due: slot, labels: {}, report: {
        slot, generated_at: generatedAt, session: day, market: true, entries,
        analysis: { status: 'ready', recommendation: 'review_longs', summary: query.size ? linkedSummary : summary },
      } } })
    })
    await page.route(url => url.pathname === '/api/watchlist/news', route =>
      route.fulfill({ json: { status: 'ok', updated_at: generatedAt, items: [] } }))
    const card = page.locator('.market-analysis-card')
    const overview = card.getByRole('button', { name: 'Market analysis', exact: true })
    const setups = card.getByRole('list', { name: 'Market setups and alerts' })
    const report = page.getByRole('region', { name: 'Market Analysis', exact: true })
    const back = report.getByRole('button', { name: 'Back to AI' })
    const ai = page.getByRole(mobile ? 'button' : 'tab', { name: 'AI', exact: true })
    async function loadReport(rows) {
      entries = rows
      generatedAt = new Date(Date.parse(slot) + ++generation * 1000).toISOString()
      await page.goto(origin)
      await ai.click()
      await overview.locator(`time[datetime="${generatedAt}"]`).waitFor()
    }
    async function checkLinks(names) {
      assert.deepEqual(await setups.getByRole('listitem').allTextContents(), names)
      assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth))
      assert.equal(await card.locator('button button').count(), 0)
    }
    async function checkDestination(name, ticker) {
      const link = card.getByRole('button', { name, exact: true })
      const saved = page.waitForResponse(response => new URL(response.url()).searchParams.get('revision') === String(revision))
      if (mobile) await link.tap()
      else await link.press('Enter')
      await saved
      await report.getByText(linkedSummary, { exact: true }).waitFor()
      assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).report.analysis.summary, cacheKey), paragraph)
      const detail = report.locator(`[data-analysis-ticker="${ticker}"] details[open][data-expanded]`)
      await detail.waitFor()
      await detail.getByText('Chart decision', { exact: true }).waitFor()
      assert.deepEqual(pinned.at(-1), { revision: String(revision), slot })
      await back.click()
      await overview.waitFor()
    }
    async function checkChart(source, ticker, keyboard = false) {
      const target = source.getByRole('button', { name: `Open ${ticker} chart`, exact: true })
      const socket = page.waitForEvent('websocket', ws => {
        const url = new URL(ws.url())
        return url.pathname === '/api/live' && url.searchParams.get('symbol') === ticker
      })
      const reads = pinned.length
      if (mobile) await target.tap()
      else if (keyboard) await target.press('Enter')
      else await target.click()
      await socket
      await report.waitFor({ state: 'hidden' })
      await page.getByRole('img', { name: new RegExp(`^${ticker} candlesticks`) }).waitFor()
      const field = page.getByRole('textbox', { name: 'Ticker', exact: true })
      assert.equal(await field.inputValue(), ticker)
      assert.equal(await page.evaluate(() => localStorage.getItem('arbitrade.lastLiveSymbol')), ticker)
      assert.equal(pinned.length, reads, 'opening a chart does not open a saved report')
      if (mobile) {
        assert.equal(await page.getByRole('button', { name: 'Chart', exact: true }).getAttribute('aria-current'), 'page')
        await ai.tap()
      } else assert.equal(await page.evaluate(() => document.activeElement.id), 'desk')
    }

    await loadReport(quiet)
    const stamp = await overview.locator('time').innerText()
    const newsStamp = page.locator('.watchlist-news-header time')
    assert.equal(await newsStamp.innerText(), stamp)
    assert.equal(await newsStamp.getAttribute('datetime'), generatedAt)
    assert.equal(await card.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 253, 248)')
    assert.equal(await overview.getByText('New report', { exact: true }).count(), 0)
    for (const [title, strip, date] of [
      [overview.locator('#market-preview-title'), overview.locator('.market-preview-heading'), overview.locator('time')],
      [page.locator('#watchlist-news-heading'), page.locator('.watchlist-news-header'), newsStamp],
    ]) {
      const nodes = await Promise.all([title, strip, date].map(node => node.elementHandle()))
      const [heading, header, label] = await page.evaluate(elements =>
        elements.map(element => element.getBoundingClientRect().toJSON()), nodes)
      assert(Math.abs(label.x - heading.x) < 1 && label.x + label.width <= header.x + header.width)
      assert(label.y >= heading.y + heading.height && label.y + label.height <= header.y + header.height)
      assert.equal(await strip.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(224, 241, 249)')
    }
    await checkLinks([])
    assert.equal(await card.evaluate(el => el.lastElementChild.lastElementChild.textContent), paragraph)
    await overview.click()
    await report.getByText(paragraph, { exact: true }).waitFor()
    const tickers = report.getByRole('list', { name: 'Ranked tickers' }).getByRole('listitem')
    const more = report.getByRole('button', { name: 'See more', exact: true })
    const symbols = () => tickers.evaluateAll(items => items.map(item => item.dataset.analysisTicker))
    assert.deepEqual(await symbols(), quiet.map(item => item.ticker))
    assert.equal(await more.count(), 0)
    assert.equal(stamp, 'As of ' + inlineDate(await report.locator('.analysis-header time').innerText()))
    await back.click()

    const topTen = [...leaders, ...['IBM', 'ORCL', 'V', 'MA', 'CRM', 'DIS'].map(ticker => row(ticker, confirmed(), 'wait'))]
    await loadReport(topTen)
    await overview.click()
    await tickers.last().waitFor()
    assert.deepEqual(await symbols(), topTen.map(item => item.ticker))
    assert.equal(await more.count(), 0)
    await back.click()

    const allRows = [...topTen, row('NVDA', setup('failed'), 'wait'), row('META', setup('retested'))]
    await loadReport(allRows)
    await checkLinks(['MSFT · breakout in range', 'AAPL · breakout in range', 'COST · breakout in range', 'Alert · NVDA · failed breakout'])
    await checkDestination('COST · breakout in range', 'COST')
    await checkDestination('Alert · NVDA · failed breakout', 'NVDA')
    await checkChart(setups, 'MSFT')
    await overview.click()
    await more.waitFor()
    assert.deepEqual(await symbols(), topTen.map(item => item.ticker))
    if (mobile) await more.tap()
    else await more.press('Enter')
    assert.deepEqual(await symbols(), allRows.map(item => item.ticker))
    assert.equal(await more.count(), 0)
    assert.equal(await tickers.nth(10).locator('summary').evaluate(el => el === document.activeElement), true)
    const ranked = report.locator('[data-analysis-ticker="NVDA"]')
    await ranked.locator('summary').click()
    await ranked.locator('details[open][data-expanded]').waitFor()
    await checkChart(ranked, 'NVDA', true)

    await loadReport([row('MSFT', setup('retested'))])
    await checkLinks(['Alert · MSFT · retest held · in range'])
    await loadReport([row('COST', setup('confirmed', { observed_on: day }))])
    await checkLinks(['Alert · COST · new breakout · in range'])

    const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), cacheKey)
    assert.equal((await saved()).report.generated_at, generatedAt)
    const release = Promise.withResolvers()
    pauseLatest = release.promise
    summary = 'A newer market summary is ready.'
    const backgroundRead = page.waitForRequest(request => new URL(request.url()).pathname === '/api/market-analysis')
    try {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await ai.click()
      await backgroundRead
      await overview.getByText(paragraph, { exact: true }).waitFor()
      const reads = latestReads
      await overview.click()
      await report.getByText(paragraph, { exact: true }).waitFor()
      await back.click()
      await overview.click()
      await report.getByText(paragraph, { exact: true }).waitFor()
      assert.equal(latestReads, reads, 'opening a cached report does not fetch it again')
    } finally {
      pauseLatest = null
      release.resolve()
    }
    await report.getByText(summary, { exact: true }).waitFor()
    assert.equal((await saved()).report.analysis.summary, summary)

    await back.click()
    unavailable = true
    const failedRead = page.waitForResponse(response => new URL(response.url()).pathname === '/api/market-analysis' && response.status() === 503)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await ai.click()
    await failedRead
    await overview.getByText(summary, { exact: true }).waitFor()
    assert.equal(freshRuns, 0)
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log(JSON.stringify({ widths: [320, 390, 1440], checked: ['paragraph-only quiet state', 'three ranked setups',
    'top ten, one-step expansion in report order, and direct opening of rank eleven',
    'latest failure, retest and new breakout', 'merged setup and alert', 'saved report expansion by tap and keyboard',
    'Live chart navigation from preview and ranked tickers by click, tap and keyboard',
    'linked reports preserve the latest cache', 'cached summary and report while refresh waits',
    'no request on reopen', 'background replacement', 'cache after refresh failure'] }))
} finally {
  await browser.close()
}
