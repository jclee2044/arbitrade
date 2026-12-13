import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const [input, ...more] = process.argv.slice(2)
const isHosted = /^https?:/.test(input)
const directory = !isHosted && resolve(input ?? 'frontend/dist')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
const server = directory && createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  const filename = resolve(directory, '.' + (path === '/' ? '/index.html' : path))
  try {
    assert(filename.startsWith(directory + '/'))
    const data = await readFile(filename)
    response.writeHead(200, { 'Content-Type': types[extname(filename)] ?? 'application/octet-stream' }).end(data)
  } catch {
    response.writeHead(404).end()
  }
})

function snapshot(symbol, interval) {
  const base = { NVDA: 130, AAPL: 250, MSFT: 470 }[symbol] ?? 100
  const spacing = interval === '1w' ? 7 : 1
  const candles = Array.from({ length: 80 }, (_, index) => {
    const timestamp = new Date(Date.UTC(2026, 11, 7 - (79 - index) * spacing)).toISOString()
    const price = base + Math.sin(index / 5) * 4
    return { timestamp, open: price, close: price + 1, low: price - 2, high: price + 2, volume: 1200 + index }
  })
  return { type: 'snapshot', symbol, interval, candles, coverage: [],
    indicators: [], presets: [], source: 'Synthetic split-chart smoke data',
    feed: { status: 'disabled' }, has_older: false }
}

async function browserPage(browser, width, origin) {
  const mobile = width <= 700
  const page = await browser.newPage({ viewport: { width, height: 850 }, isMobile: mobile, hasTouch: mobile,
    reducedMotion: 'reduce' })
  const errors = [], sessions = []
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('arbitrade.lastLiveSymbol', 'NVDA'))
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/paper/account') return route.fulfill({ json: { account: { id: 'live', cash: '1000' },
      position: { shares: 0 }, positions: [], fills: [], orders: [] } })
    if (path === '/api/instrument-name') return route.fulfill({ json: { name: 'Fixture company' } })
    if (path === '/api/watchlist/quotes') return route.fulfill({ json: { status: 'ready', quotes: {} } })
    return route.fulfill({ json: [] })
  })
  await page.routeWebSocket('**/api/**', route => {
    const url = new URL(route.url())
    if (url.pathname === '/api/watchlist/stream') {
      route.send(JSON.stringify({ type: 'snapshot', epoch: 'fixture', version: 0, status: 'ready', quotes: {} }))
    }
    if (url.pathname !== '/api/live') return
    const symbol = url.searchParams.get('symbol')
    const frame = url.searchParams.get('timeframe')
    sessions.push({ symbol, frame })
    route.send(JSON.stringify(snapshot(symbol, frame)))
  })
  await page.goto(origin)
  await page.locator('.chart').first().waitFor()
  try {
    await page.locator('#arbitrade-opening').waitFor({ state: 'hidden' })
  } catch (error) {
    console.error({ sessions, errors, chart: await page.locator('.market-column').first().textContent(),
      pending: await page.locator('[data-opening-pending]').count() })
    throw error
  }
  return { page, errors, sessions }
}

async function chartOrder(page) {
  const boxes = await Promise.all(['#timeframe', '.instrument'].map(selector => page.locator(selector).first().boundingBox()))
  assert(boxes[0].y + boxes[0].height <= boxes[1].y, 'Timeframe toolbar is above ticker and company')
}

async function visibleDates(page) {
  return page.locator('.market-column').evaluateAll(elements =>
    elements.map(el => Array.from(el.querySelectorAll('.chart-visible-range time'), time => time.dateTime)))
}

async function waitForCharts(page, lastDate) {
  await page.waitForFunction(lastDate => {
    const ranges = [...document.querySelectorAll('.chart-visible-range')]
      .map(el => [...el.querySelectorAll('time')].map(time => time.dateTime))
    return ranges.length === 2 && ranges.every(range => range.length === 2 && (!lastDate || range[1] === lastDate))
  }, lastDate)
}

async function changeLocalViewport(page, pane, gesture) {
  const before = await visibleDates(page)
  const box = await page.locator('.chart-pane .chart').nth(pane).boundingBox()
  await page.mouse.move(box.x + box.width * 0.5, box.y + 100)
  await gesture()
  await page.waitForFunction(({ pane, previous }) => {
    const times = document.querySelectorAll('.chart-pane')[pane]?.querySelectorAll('.chart-visible-range time')
    return times?.length === 2 && [...times].map(time => time.dateTime).join() !== previous.join()
  }, { pane, previous: before[pane] })
  // End this wheel gesture's momentum before testing the other chart.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.deepEqual((await visibleDates(page))[1 - pane], before[1 - pane], 'The other chart keeps its visible dates')
}

async function desktop(browser, origin) {
  const { page, errors, sessions } = await browserPage(browser, 1440, origin)
  try {
    const primary = page.getByRole('textbox', { name: 'Ticker', exact: true })
    const secondary = page.getByRole('textbox', { name: 'Comparison ticker' })
    const open = page.getByRole('button', { name: 'Split view', exact: true })
    const close = page.getByRole('button', { name: 'Exit split view', exact: true })
    const line = page.getByRole('separator', { name: 'Resize chart panes' })
    assert.equal(await primary.inputValue(), 'NVDA')
    assert.equal(await page.locator('.market-column').count(), 1)
    await chartOrder(page)
    await open.click()
    await secondary.waitFor()
    assert.equal(await secondary.inputValue(), 'AAPL')
    assert(await secondary.evaluate(el => document.activeElement === el))
    await waitForCharts(page)
    await secondary.fill('MSFT')
    await secondary.press('Enter')
    await page.locator('#comparison-chart-title').filter({ hasText: 'MSFT · 1d candles' }).waitFor({ state: 'attached' })
    await waitForCharts(page)
    assert.equal(await primary.inputValue(), 'NVDA')
    assert.equal(await page.evaluate(() => localStorage.getItem('arbitrade.lastLiveSymbol')), 'NVDA')
    assert.equal(await page.getByRole('group', { name: 'Candle timeframe' }).count(), 1)
    await page.locator('#timeframe [data-frame="1w"]').click()
    await page.locator('#comparison-chart-title').filter({ hasText: 'MSFT · 1w candles' }).waitFor({ state: 'attached' })
    await waitForCharts(page, '2026-12-07T00:00:00.000Z')
    assert(sessions.some(session => session.symbol === 'NVDA' && session.frame === '1w'))
    assert(sessions.some(session => session.symbol === 'MSFT' && session.frame === '1w'))

    const whole = await page.locator('.chart-panes').boundingBox()
    const grip = await line.boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(whole.x + whole.width * 0.6, grip.y + grip.height / 2)
    await page.mouse.up()
    assert.equal(await line.getAttribute('aria-valuenow'), '60')
    await line.press('ArrowLeft')
    assert.equal(await line.getAttribute('aria-valuenow'), '55')
    for (const pane of [1, 0]) {
      await changeLocalViewport(page, pane, () => page.mouse.wheel(0, -400))
      await changeLocalViewport(page, pane, () => page.mouse.wheel(-140, 0))
      const field = pane ? secondary : primary
      await page.mouse.move(6, 6)
      await page.keyboard.press('/')
      assert(await field.evaluate(el => document.activeElement === el && el.selectionStart === 0 &&
        el.selectionEnd === el.value.length), 'Slash selects the ticker last used')
      await field.press('/')
      assert.equal(await field.inputValue(), pane ? 'MSFT' : 'NVDA')
      await field.press('Tab')
    }
    await page.locator('.comparison-pane .chart').hover()
    await page.mouse.move(6, 6)
    await page.keyboard.press('/')
    assert(await secondary.evaluate(el => el === document.activeElement))
    await page.locator('.comparison-pane .chart').hover()
    await primary.focus()
    await page.mouse.wheel(0, -40)
    await page.keyboard.press('/')
    assert(await secondary.evaluate(el => el === document.activeElement), 'Wheel input selects the pane under a stationary pointer')
    await close.click()
    assert.equal(await page.locator('.market-column').count(), 1)
    await page.keyboard.press('/')
    assert(await primary.evaluate(el => el === document.activeElement))

    await page.getByRole('tab', { name: 'AI', exact: true }).click()
    assert.equal(await page.getByText(/Compare tickers and market|Market overview/).count(), 0)
    await open.click()
    await secondary.waitFor()
    await page.setViewportSize({ width: 700, height: 850 })
    await secondary.waitFor({ state: 'detached' })
    assert.equal(await page.locator('.market-column').count(), 1)
    assert.equal(await open.count(), 0)
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}

async function mobile(browser, origin, width) {
  const { page, errors, sessions } = await browserPage(browser, width, origin)
  try {
    await page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'Chart', exact: true }).click()
    const timeframe = page.getByRole('group', { name: 'Candle timeframe' })
    const [plot, toolbar, actions] = await Promise.all([
      page.locator('.plot-wrap').boundingBox(), timeframe.boundingBox(), page.locator('.mobile-chart-actions').boundingBox(),
    ])
    assert(plot.y + plot.height <= toolbar.y, 'Mobile timeframe selector is below the chart and volume pane')
    assert(toolbar.y + toolbar.height <= actions.y, 'Mobile timeframe selector is above the chart actions')
    const weekly = timeframe.getByRole('button', { name: 'W', exact: true })
    const startDate = page.locator('.chart-visible-range time').first()
    const dailyStart = await startDate.getAttribute('datetime')
    await weekly.tap()
    await page.getByRole('heading', { name: 'NVDA · 1w candles' }).waitFor()
    await page.waitForFunction(dailyStart => {
      const date = document.querySelector('.chart-visible-range time')?.dateTime
      return date && date !== dailyStart
    }, dailyStart)
    assert.equal(await weekly.getAttribute('aria-pressed'), 'true')
    assert(sessions.some(session => session.symbol === 'NVDA' && session.frame === '1w'))
    assert.equal(await page.locator('.market-column').count(), 1)
    assert.equal(await page.getByRole('button', { name: /split view/i }).count(), 0)
    assert(sessions.every(session => session.symbol === 'NVDA'))
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}

let browser
try {
  if (server) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
  const origins = server ? ['http://127.0.0.1:' + server.address().port] : [input, ...more]
  for (const origin of origins) {
    await desktop(browser, origin)
    for (const width of [320, 390]) await mobile(browser, origin, width)
    console.log('Split chart SmokeTest passed at ' + origin)
  }
} finally {
  await browser?.close()
  if (server?.listening) await new Promise(resolve => server.close(resolve))
}
