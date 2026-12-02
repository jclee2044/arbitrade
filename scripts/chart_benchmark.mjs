import { openCrossovers } from './chart-browser.mjs'
import { verifyOlderCandles } from './chart-benchmark-checks.mjs'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const output = process.argv[2]
const loops = Number(process.env.ARBITRADE_BENCH_REPEATS || 30)
assert(Number.isInteger(loops) && loops >= 1 && loops <= 100)
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } })
const errors = [], samples = {}
page.on('pageerror', error => errors.push(error.message))

// Independent expected values from the fixture's arithmetic price sequence.
function expected(symbol = 'AAPL', frame = '1m', period = 20, count = 256) {
  const base = symbol === 'MSFT' ? 400 : 100
  const close = base + 11 + 2.39
  const daily = frame === '1d'
  return { symbol, frame, period, close, count: daily ? 3 : count,
    open: daily ? base + 11 : close, volume: daily ? null : 10,
    timestampMs: Date.parse(daily ? '2026-11-11T14:30Z' : '2026-11-11T18:29Z'),
    short: daily ? null : close - (period - 1) / 200 }
}

function instrument(cold) {
  let wire = []
  const Native = window.WebSocket
  window.WebSocket = class extends Native {
    constructor(url, ...args) {
      super(url, ...args)
      const params = new URL(url).searchParams
      if (!String(url).includes('/api/live?')) return
      this.addEventListener('message', ({ data }) => {
        wire.push({ arrived: performance.now(), bytes: new TextEncoder().encode(data).byteLength,
          symbol: params.get('symbol'), frame: params.get('timeframe'), ack: data.includes('"type":"validated"') })
      })
    }
  }
  window.arm = (target, event) => {
    wire = []
    window.measurement = new Promise(resolve => {
      function start() {
        const began = event === 'navigation' ? 0 : performance.now()
        let firstPaint, firstWasPreview = false, frames = 0
        function inspect() {
          frames++
          const el = document.querySelector('.market-column')
          const m = el?.__vueParentComponent?.props.market
          const latest = m?.latest, lastAverage = m?.averages?.rows.at(-1)
          const front = m?.candles[0]
          const eligible = latest && m.symbol === target.symbol && m.timeframe === target.frame &&
            m.candles.length >= target.count && latest.close === target.close &&
            latest.time * 1000 === target.timestampMs && latest.volume === target.volume &&
            latest.open === target.open && latest.high === target.close && latest.low === target.open &&
            m.averages?.short_window === target.period && lastAverage?.timestamp === latest.timestamp &&
            (target.short === undefined || (target.short === null ? lastAverage.short === null :
              Math.abs(lastAverage.short - target.short) < 1e-9)) &&
            (!target.older || front.time <= target.older)
          if (eligible) {
            // Confirm chart-series data, not just the Vue model. Wait through a paint frame.
            const plotted = m.drawingAxes().prices.dataByIndex(m.candles.length-1)
            if (plotted?.close === latest.close && plotted.time === latest.time) {
              const pending = m.chartVerified === false
              const firstFrame = frames
              requestAnimationFrame(() => {
                const painted = performance.now()
                if (!firstPaint) {
                  firstPaint = { ms: painted-began, frames: firstFrame + 1 }
                  firstWasPreview = pending
                }
                if (pending) {
                  if (painted-began > 10000) resolve({ error: 'Chart preview never confirmed', target })
                  else inspect()
                  return
                }
                const messages = wire.filter(row => row.arrived >= began && row.symbol === target.symbol && row.frame === target.frame)
                const arrived = messages.at(-1)?.arrived
                resolve({ ms: painted-began, paintedEpoch: performance.timeOrigin+painted,
                  firstPaintMs: firstPaint.ms, firstPaintFrame: firstPaint.frames, firstWasPreview,
                  validated: messages.some(row => row.ack),
                  arrivalMs: arrived === undefined ? null : arrived-began,
                  renderMs: arrived === undefined ? null : painted-arrived,
                  bytes: messages.reduce((n, row) => n + row.bytes, 0) })
              })
              return
            }
          }
          if (performance.now()-began > 10000) {
            resolve({ error: 'No matching chart series', target, actual: {
              symbol: m?.symbol, frame: m?.timeframe, candles: m?.candles.length,
              first: front, latest, lastAverage, failure: m?.failure } })
          } else requestAnimationFrame(inspect)
        }
        requestAnimationFrame(inspect)
      }
      if (event === 'navigation' || event === 'receipt') start()
      else window.addEventListener(event, start, { once: true, capture: true })
    })
  }
  window.arm(cold, 'navigation')
}

async function finish(name) {
  const result = await page.evaluate(() => window.measurement)
  assert(!result.error, JSON.stringify(result))
  if (!samples[name]) samples[name] = []
  samples[name].push(result)
  return result
}
async function perform(name, target, event, action) {
  await page.evaluate(([t, e]) => window.arm(t, e), [target, event])
  await action()
  return finish(name)
}
function stats(rows, field) {
  const nums = rows.map(r => r[field]).filter(Number.isFinite).sort((a,b) => a-b)
  if (!nums.length) return null
  const percentile = q => Number(nums[Math.ceil(q*nums.length)-1].toFixed(2))
  return { n: nums.length, median: percentile(.5), p95: percentile(.95) }
}


try {
  await page.addInitScript(instrument, expected('AAPL', '1d'))
  await page.goto('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT, { waitUntil: 'domcontentloaded' })
  await finish('cold_open')
  await page.locator('[data-frame="1m"]').click()
  await openCrossovers(page)
  await page.getByText('Crossover windows', { exact: true }).click()
  const ticker = page.getByLabel('Ticker', { exact: true })
  async function changeTicker(symbol) {
    await ticker.fill(symbol)
    await perform('ticker_' + symbol, expected(symbol), 'submit', () => ticker.press('Enter'))
  }
  async function changeStudy(period) {
    await page.locator('#sma-short').fill(String(period))
    await perform('study_' + period, expected('AAPL', '1m', period), 'submit',
      () => page.getByRole('button', { name: 'Apply SMA windows' }).click())
  }
  for (let i = 0; i < loops; i++) {
    for (const frame of ['1d', '1m']) {
      await perform('frame_' + frame, expected('AAPL', frame), 'click',
        () => page.locator('[data-frame="' + frame + '"]').click())
    }
    await changeTicker('MSFT')
    await changeTicker('AAPL')
    await changeStudy(12)
    await changeStudy(20)
    const box = await page.locator('.chart').boundingBox()
    await page.mouse.move(box.x + box.width/2, box.y + 100)
    // The first older page starts at input row 208, on November 9 at 17:58 UTC.
    const target = { ...expected('AAPL', '1m', 20, 512), older: Date.parse('2026-11-09T17:58Z')/1000 }
    await perform('older_page', target, 'wheel', () => page.mouse.wheel(-1800, 0))
  }
  const verifiedOlderBars = await verifyOlderCandles(page)
  // Space commits independently of the one-second upstream sampling loop. The
  // fixture reports a real host clock immediately after each SQLite commit.
  await page.locator('[data-frame="1d"]').click()
  await page.waitForFunction(() => document.querySelector('.market-column').__vueParentComponent.props.market.candles.length === 3)
  await perform('receipt_setup', expected(), 'click', () => page.locator('[data-frame="1m"]').click())
  const first = Date.now()
  for (let i=0; i<Math.min(loops, 30); i++) {
    const due = first + i * 1970
    await new Promise(done => setTimeout(done, Math.max(0, due-Date.now())))
    const close = 120 + i/10
    const target = { ...expected(), count: 1, close, open: close, short: undefined,
      timestampMs: Date.parse('2026-11-11T18:30Z') + i*60000 }
    await page.evaluate(t => window.arm(t, 'receipt'), target)
    const response = await page.request.post(new URL('/api/benchmark/receipt', page.url()).href)
    assert(response.ok())
    const receipt = await response.json()
    assert.equal(receipt.close, close)
    const sample = await finish('receipt_to_paint')
    sample.ms = sample.paintedEpoch - receipt.committed_ms
    if (sample.renderMs !== null) sample.arrivalMs = sample.ms - sample.renderMs
    assert(sample.ms >= 0)
  }

  assert.deepEqual(errors, [])
  const builds = await (await page.request.get(new URL('/api/benchmark/builds', page.url()).href)).json()
  await writeFile(resolve(output, 'timings.json'), JSON.stringify({ samples, builds }, null, 2))
  const summary = Object.fromEntries(Object.entries(samples).map(([name, rows]) => [name, {
    ms: stats(rows, 'ms'), firstPaintMs: stats(rows, 'firstPaintMs'), firstPaintFrames: stats(rows, 'firstPaintFrame'),
    previewFirst: rows.filter(row => row.firstWasPreview).length, validated: rows.filter(row => row.validated).length, wsBytes: stats(rows, 'bytes'), arrivalMs: stats(rows, 'arrivalMs'), renderMs: stats(rows, 'renderMs') }]))
  let archive
  if (process.env.ARBITRADE_VERIFY_ARCHIVE === '1') {
    archive = await (await page.request.get(new URL('/api/benchmark/archive', page.url()).href)).json()
    assert.deepEqual(archive.reads, [{day:'2026-11-09', rows:240, outcome:'read'}],
      'Cold hydration reads the partition once. Hot switches and ordinary appended receipts reuse its verified prefix.')
  }
  console.log(JSON.stringify({ loops, verifiedOlderBars, archive, timing: 'event to correct plotted series plus one animation frame on localhost',
    summary, server: { calculationsMs: stats(builds, 'build_ms'), sharedSnapshotMs: stats(builds, 'shared_ms') } }))
} finally {
  await browser.close()
}
