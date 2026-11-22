import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { verifyOlderCandles } from './chart-benchmark-checks.mjs'
import { hoverCandle, hoverValues } from './chart-browser.mjs'

const output = process.argv[2]
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } })
const base = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const target = '2026-11-09T17:58:00Z'
const evidence = {}, errors = []
page.on('pageerror', error => errors.push(error.message))
async function trace(action) {
  const url = base + '/api/benchmark/archive' + (action ? '/' + action : '')
  const response = action ? await page.request.post(url) : await page.request.get(url)
  assert(response.ok(), action + ' request failed with ' + response.status())
  return response.json()
}

async function checkDeepChart(corrected = false) {
  await page.goto(base)
  await page.waitForFunction(() => document.querySelector('.market-column')?.__vueParentComponent.props.market.candles.length === 256)
  const box = await page.locator('.chart').boundingBox()
  await page.mouse.move(box.x + box.width/2, box.y + 100)
  await page.mouse.wheel(-1800, 0)
  await page.waitForFunction(() => document.querySelector('.market-column').__vueParentComponent.props.market.candles.length >= 512)
  await verifyOlderCandles(page, corrected)
  await page.mouse.click(box.x + box.width/2, box.y + 100)  // stop wheel momentum before inspecting a single bar
  const plot = page.locator('.market-column')
  await plot.evaluate(el => el.__vueParentComponent.props.market.drawingAxes().scale.setVisibleLogicalRange({from:0,to:50}))
  await page.waitForFunction(() => document.querySelector('.market-column').__vueParentComponent.props.market.candles.length === 720)
  const verified = await verifyOlderCandles(page, corrected)
  await plot.evaluate(el => el.__vueParentComponent.props.market.drawingAxes().scale.setVisibleLogicalRange({from:195,to:221}))
  await page.waitForFunction(() => document.querySelector('.market-column').__vueParentComponent.props.market.visibleRange()?.from === Date.parse('2026-11-09T17:45Z')/1000)
  const card = await hoverCandle(page, target, { pin: true })
  const view = await hoverValues(card)
  for (const key of ['Open', 'High', 'Low', 'Close']) assert.equal(view[key], corrected ? '$777.00' : '$111.08')
  assert.equal(view['Observed volume'], '10')
  return { verified, hover: view }
}

try {
  evidence.valid = await checkDeepChart()
  const initial = await trace()
  assert(initial.reads.some(row => row.outcome === 'read' && row.rows === 240 && row.day === '2026-11-09'))
  evidence.initialReads = initial.reads
  await page.goto('about:blank')
  const damaged = await trace('damage')
  evidence.damagedFallback = await checkDeepChart()
  const failures = (await trace()).reads.slice(damaged.reads.length)
  assert(failures.some(row => row.outcome === 'failed'))
  assert(!failures.some(row => row.outcome === 'read'))
  await page.goto('about:blank')
  const repaired = await trace('repair')
  evidence.repaired = await checkDeepChart()
  assert((await trace()).reads.slice(repaired.reads.length).some(row => row.outcome === 'read'))
  await page.goto('about:blank')
  const goodReads = (await trace()).reads.length
  evidence.correction = await trace('correct')
  evidence.correctedFallback = await checkDeepChart(true)
  assert(!(await trace()).reads.slice(goodReads).some(row => row.outcome === 'read'))

  // A replay at the original receipt sees the price known then, after the day's correction arrived.
  const priorReads = (await trace()).reads.length
  const original = await page.evaluate(async () => {
    const instant = '2026-11-09T17:58:10+00:00'
    const params = new URLSearchParams({ symbol:'AAPL', timeframe:'1m', start:instant, end:instant })
    return new Promise((resolve, reject) => {
      const ws = new WebSocket('ws://' + location.host + '/api/replay?' + params)
      ws.onmessage = ({data}) => {
        const message = JSON.parse(data)
        if (message.type === 'error') { ws.close(); reject(Error(message.error)); return }
        if (!message.replay?.position) { ws.send(JSON.stringify({action:'next'})); return }
        ws.close()
        resolve(message.candles.at(-1))
      }
      ws.onerror = () => reject(Error('Replay connection failed'))
    })
  })
  assert.equal(original.timestamp, target)
  assert.equal(original.close, 111.08)
  assert.equal((await trace()).reads.length, priorReads)
  evidence.replayAtOriginalReceipt = original
  assert.deepEqual(errors, [])
  await writeFile(resolve(output,'archive.json'), JSON.stringify(evidence,null,2))
  console.log(JSON.stringify({ verifiedBars: evidence.correctedFallback.verified,
    checks: ['Real Parquet reads and SQLite boundary match every loaded OHLCV and SMA',
      'Damaged, repaired and late-corrected sessions yield correct visible candle and observed volume',
      'Original receipt replay sees the original price and performs no archive read'] }))
} finally { await browser.close() }
