import assert from 'node:assert/strict'
import { chromium } from '../../frontend/node_modules/playwright-core/index.mjs'
import { verifyOlderCandles } from '../chart-benchmark-checks.mjs'

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } })
  await page.addInitScript(() => {
    window.wire = []
    window.market = () => document.querySelector('.market-column')?.__vueParentComponent?.props.market
    const Native = WebSocket
    window.WebSocket = class extends Native {
      constructor(url, ...args) {
        super(url, ...args)
        const parsed = new URL(url)
        if (parsed.pathname === '/api/live' && parsed.searchParams.get('symbol') === 'AAPL')
          this.addEventListener('message', ({data}) => {
            const packet = JSON.parse(data)
            window.wire.push({ bytes: new TextEncoder().encode(data).byteLength, type: packet.type,
              candles: packet.candles?.length || 0, studies: packet.moving_averages?.rows.length || 0 })
          })
      }
    }
  })
  const ticker = page.getByLabel('Ticker', { exact: true })
  const select = async symbol => { await ticker.fill(symbol); await ticker.press('Enter') }
  const ready = symbol => page.waitForFunction(s => market()?.symbol === s && market().chartVerified !== false &&
    market().candles.at(-1)?.close === (s === 'AAPL' ? 113.39 : 413.39), symbol)
  async function inspectRange() {
    // Inspect the same source interval on each return. The normal time-scale
    // listener requests a page when that interval is outside the loaded series.
    await page.evaluate(() => {
      if (market().candles.length < 512) market().drawingAxes().scale.setVisibleLogicalRange({ from: 15, to: 75 })
    })
    await page.waitForFunction(() => market().candles.length >= 512 && market().chartVerified !== false)
    const count = await verifyOlderCandles(page)
    const plotted = await page.evaluate(() => {
      const m = market()
      const series = m.drawingAxes().prices
      return m.candles.every(({time, open, high, low, close}, index) => {
        const bar = series.dataByIndex(index)
        return bar?.time === time && bar.open === open && bar.high === high && bar.low === low && bar.close === close
      })
    })
    assert(plotted)
    return count
  }
  await page.goto('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT)
  await page.locator('[data-frame="1m"]').click()
  await ready('AAPL')
  await inspectRange()
  const samples = []
  for (let i = 0; i < 6; i++) {
    await select('MSFT')
    await ready('MSFT')
    await page.evaluate(() => { window.wire = [] })
    await select('AAPL')
    await ready('AAPL')
    const count = await inspectRange()
    // Include messages sent after the first correct paint, through a quiet period.
    await page.waitForTimeout(150)
    const packets = await page.evaluate(() => window.wire)
    samples.push({ count, bytes: packets.reduce((total, p) => total + p.bytes, 0), packets })
  }
  console.log(JSON.stringify({ samples }))
} finally {
  await browser.close()
}
