import { candleCount } from './chart-browser.mjs'
import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  const page = await browser.newPage()
  await page.addInitScript(() => {
    const NativeSocket = window.WebSocket
    window.chartPages = []
    window.WebSocket = class extends NativeSocket {
      constructor(url, ...args) {
        super(url, ...args)
        if (String(url).includes('/api/live?')) {
          window.chartSocket = this
          this.addEventListener('message', ({data}) => {
            const frame = JSON.parse(data)
            if (['snapshot','older'].includes(frame.type)) window.chartPages.push(frame)
          })
        }
      }
    }
  })
  await page.goto('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT)
  const count = n => page.waitForFunction(n => document.querySelector('.market-column')?.__vueParentComponent?.props.market.candles.length === n, n)
  await count(256)
  const box = await page.locator('.chart').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + 100)
  await page.mouse.wheel(-1800, 0)
  await count(360)
  const [initial, older] = await page.evaluate(() => window.chartPages)
  assert.equal(initial.candles.length, 256)
  assert.equal(older.type, 'older')
  assert.equal(older.before, initial.candles[0].timestamp)
  assert.equal(older.candles.length, 104)
  assert(older.candles.at(-1).timestamp < older.before)
  assert.equal(older.has_older, false)
  for (const series of [older.coverage, older.moving_averages.rows, ...older.presets.map(s => s.rows)]) {
    assert.deepEqual(series.map(row => row.timestamp), older.candles.map(row => row.timestamp))
  }
  await page.evaluate(() => window.chartSocket.close())
  await page.waitForFunction(() => document.querySelector('#transport-status')?.textContent.includes('Disconnected from FastAPI'))
  assert.equal(await candleCount(page), 360)
  await page.waitForFunction(() => window.chartSocket.readyState === 1 && window.chartSocket.url.includes('oldest='))
  await page.evaluate(() => new Promise(resolve => window.chartSocket.addEventListener('message', resolve, { once: true })))
  await count(360)
  const legacy = await page.evaluate(() => new Promise((resolve, reject) => {
    const url = new URL(window.chartSocket.url)
    url.searchParams.delete('incremental_pages')
    url.searchParams.delete('oldest')
    const socket = new WebSocket(url)
    const counts = []
    socket.onmessage = ({data}) => {
      const packet = JSON.parse(data)
      if (packet.type === 'error') reject(Error(packet.error))
      if (packet.type === 'snapshot') {
        counts.push(packet.candles.length)
        if (counts.length === 1) socket.send(JSON.stringify({action:'older'}))
        else { socket.close(); resolve(counts) }
      }
    }
  }))
  assert.deepEqual(legacy, [256, 360])
  await page.reload()
  await count(256)
  const requested = await page.locator('.market-column').evaluate(el => {
    const m = el.__vueParentComponent.props.market
    const result = { from: m.candles[24].time, to: m.candles[76].time }
    m.drawingAxes().scale.setVisibleLogicalRange({ from: 24, to: 76 })
    return result
  })
  await count(360)
  await page.waitForFunction(expected => {
    const r = document.querySelector('.market-column').__vueParentComponent.props.market.visibleRange()
    return r?.from === expected.from && r?.to === expected.to
  }, requested)
  console.log(JSON.stringify({ checks: ['256 initial candles, 104 missing rows and their studies on scroll; both visible time endpoints preserved; all 360 retained during disconnect and reconnect; legacy socket expanded snapshot'] }))
} finally {
  await browser.close()
}
