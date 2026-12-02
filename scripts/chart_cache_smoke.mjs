import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { RecentCharts } from '../frontend/src/recent-charts.js'
import { verifyOlderCandles } from './chart-benchmark-checks.mjs'

const view = count => ({
  data: { candles: Array(count) }, averages: { rows: Array(count) },
  configured: [{ rows: Array(count) }], presets: [],
})
const cache = new RecentCharts(2, 24)
for (const key of ['A', 'B']) cache.save(key, view(2))
cache.save('A', cache.take('A'))
cache.save('C', view(2))
assert.equal(cache.take('B'), undefined)
assert.equal(cache.rows, 24)
cache.save('deep', view(5))
assert.equal(cache.take('deep'), undefined)
cache.save('bigger', view(3))
assert.deepEqual([...cache.entries.keys()], ['bigger'])
assert.equal(cache.rows, 18)
cache.clear()
assert.equal(cache.rows, 0)

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    const Native = window.WebSocket
    window.market = () => document.querySelector('.market-column')?.__vueParentComponent?.props.market
    window.received = []
    window.held = []
    window.WebSocket = class extends Native {
      set onmessage(fn) {
        if (!this.url.includes('/api/live?')) { super.onmessage = fn; return }
        super.onmessage = event => {
          const data = JSON.parse(event.data)
          window.received.push({ type: data.type, symbol: data.symbol, rows: data.candles?.length || 0,
            studyRows: data.moving_averages?.rows.length || 0 })
          if (window.replaceFirstWithStatus && data.type === 'validated') {
            window.replaceFirstWithStatus = false
            const { revision, ...status } = data
            fn(new MessageEvent('message', { data: JSON.stringify({ ...status, type: 'status' }) }))
            return
          }
          if (window.holdChart) window.held.push(() => fn(event))
          else fn(event)
        }
      }
    }
  })
  await page.goto('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT)
  await page.locator('[data-frame="1m"]').click()
  const ready = symbol => page.waitForFunction(s => market()?.symbol === s && market().chartVerified, symbol)
  const ticker = page.getByLabel('Ticker', { exact: true })
  const select = async symbol => { await ticker.fill(symbol); await ticker.press('Enter') }
  const hold = () => page.evaluate(() => { window.holdChart = true; window.held = []; window.received = [] })
  const release = () => page.evaluate(() => { window.holdChart = false; window.held.splice(0).forEach(fn => fn()) })
  await ready('AAPL')
  await page.evaluate(() => market().drawingAxes().scale.setVisibleLogicalRange({ from: -0.25, to: 52 }))
  await page.waitForFunction(() => market().candles.length === 512)
  const olderCount = await verifyOlderCandles(page)
  const range = await page.evaluate(() => market().visibleRange())
  await select('MSFT'); await ready('MSFT')
  await hold(); await select('AAPL')
  await page.waitForFunction(() => window.received.some(row => row.symbol === 'AAPL') && market().chartPreviewAt)
  assert.equal(await page.getByText(/Cached chart as of/).isVisible(), true)
  assert.deepEqual(await page.evaluate(() => market().visibleRange()), range)
  const preview = await page.evaluate(async () => {
    const m = market()
    let blocked = false
    try { await m.captureVisibleChart() } catch { blocked = true }
    return { blocked, verified: m.chartVerified, completed: m.completed.length, retained: m.candles.length,
      plotted: m.drawingAxes().prices.dataByIndex(m.candles.length - 1).close, wire: window.received.find(row => row.symbol === 'AAPL') }
  })
  assert.deepEqual(preview, { blocked: true, verified: false, completed: 0, retained: 512, plotted: 113.39,
    wire: { type: 'validated', symbol: 'AAPL', rows: 0, studyRows: 0 } })
  await release(); await ready('AAPL')
  assert.equal(await verifyOlderCandles(page), olderCount)

  // A new receipt while the view is inactive requires an authoritative replacement.
  await select('MSFT'); await ready('MSFT')
  assert((await page.request.post(new URL('/api/benchmark/receipt', page.url()).href)).ok())
  await hold(); await select('AAPL')
  await page.waitForFunction(() => window.received.some(row => row.symbol === 'AAPL') && market().chartPreviewAt)
  assert.equal(await page.evaluate(() => window.received.find(row => row.symbol === 'AAPL').type), 'snapshot')
  assert.equal(await page.evaluate(() => market().latest.close), 113.39)
  await release(); await ready('AAPL')
  assert.equal(await page.evaluate(() => market().latest.close), 120)
  await page.evaluate(() => { window.received = [] })
  assert((await page.request.post(new URL('/api/benchmark/receipt', page.url()).href)).ok())
  await page.waitForFunction(() => market().latest.close === 120.1 && market().chartVerified)
  const tail = await page.evaluate(() => {
    const m = market()
    const avg = m.averages.rows.at(-1)
    return { wire: window.received.find(row => row.type === 'tail'), close: m.drawingAxes().prices.dataByIndex(m.candles.length-1).close,
      volume: m.latest.volume, average: avg.short, coverage: m.coverage[m.latest.time].complete, rows: m.candles.length }
  })
  assert.deepEqual(tail.wire, { type: 'tail', symbol: 'AAPL', rows: 1, studyRows: 1 })
  assert.equal(tail.close, 120.1); assert.equal(tail.volume, 10); assert.equal(tail.coverage, true)
  assert(Math.abs(tail.average - (Array.from({length:18}, (_,i) => 113.22+i/100).reduce((a,b) => a+b,0)+240.1)/20) < 1e-9)
  assert.equal(tail.rows, 514)

  // Old generations cannot confirm a newer ticker.
  await hold(); await select('MSFT'); await page.waitForFunction(() => window.held.length)
  await select('AAPL')
  await page.waitForFunction(() => window.held.length >= 2)
  await release(); await ready('AAPL')
  assert.equal(await page.evaluate(() => market().latest.close), 120.1)
  // Simulate a dropped bootstrap followed by a legacy revisionless heartbeat.
  // No heartbeat grants capture eligibility, even if the retained prices match.
  await page.evaluate(() => { window.replaceFirstWithStatus = true; window.received = [] })
  await select('MSFT')
  await page.waitForFunction(() => !window.replaceFirstWithStatus && market().transport.includes('Disconnected'))
  assert.deepEqual(await page.evaluate(() => [market().chartVerified, market().completed.length]), [false, 0])
  await ready('MSFT')
  assert.equal(await page.evaluate(() => window.received.filter(row => row.symbol === 'MSFT').at(-1).type), 'snapshot')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ olderCount, preview, tail, checks: [
    'bounded chart LRU', 'exact paged preview and viewport', 'no preview capture or completed rows',
    'row-free validation', 'stale revision replacement', 'exact tail update', 'superseded socket ignored', 'dropped initial frame requires authoritative resync',
  ] }))
} finally {
  await browser.close()
}
