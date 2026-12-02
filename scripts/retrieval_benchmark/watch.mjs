import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const roster = JSON.parse(await readFile(new URL('../frontend/src/watchlist-roster.json', import.meta.url)))
const symbols = [...roster.market, ...roster.sectors.flatMap(sector =>
  sector.symbol === 'XLK' ? [sector, ...sector.stocks] : [sector]), ...roster.benchmarks].map(row => row.symbol)
assert.equal(symbols.length, 29)
const origin = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const initial = ['105.00', '+5.00%', '-4.55%', '100K', '1.00×']

async function arm(page, expected) {
  await page.evaluate(values => {
    function matches() {
      const cells = document.querySelectorAll('tr[data-symbol="AMD"] td')
      return cells.length === values.length && [...cells].every((cell, i) => cell.textContent === values[i])
    }
    window.watchPaint = new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        observer.disconnect()
        reject(new Error('Expected fixture quote never rendered: ' + values.join(', ')))
      }, 8000)
      function check() {
        if (!matches()) return
        observer.disconnect()
        requestAnimationFrame(() => requestAnimationFrame(() => {
          clearTimeout(deadline)
          if (matches()) resolve({ paintedMs: performance.now(), epoch: performance.timeOrigin + performance.now() })
          else reject(new Error('Quote changed before paint'))
        }))
      }
      const observer = new MutationObserver(check)
      observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
      check()
    })
  }, expected)
}

function percent(value) {
  const rounded = Number(value.toFixed(2))
  return (rounded > 0 ? '+' : '') + rounded.toFixed(2) + '%'
}

function percentiles(rows, key) {
  const values = rows.map(row => row[key]).sort((a, b) => a - b)
  const percentile = p => Number(values[Math.ceil(p * values.length) - 1].toFixed(2))
  return { n: values.length, p50: percentile(.5), p95: percentile(.95) }
}

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const rows = { initial: [], http: [], paint: [] }
const errors = []
const coldOnly = process.env.ARBITRADE_BENCH_COLD_ONLY === '1'
try {
  let page
  for (let i = 0; i < (coldOnly ? 1 : 12); i++) {
    const context = await browser.newContext({ viewport: { width: 1560, height: 1024 } })
    page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(({ symbols, initial }) => {
      window.watchWire = []
      const Socket = window.WebSocket
      window.WebSocket = class extends Socket {
        constructor(url, ...args) {
          super(url, ...args)
          if (String(url).includes('/watchlist/')) this.addEventListener('message', ({data}) => {
            window.watchWire.push({ time: performance.now(), bytes: new TextEncoder().encode(data).byteLength })
          })
        }
      }
      let first, all
      const observer = new MutationObserver(() => {
        const rows = [...document.querySelectorAll('tr[data-symbol]')]
        const known = rows.filter(row => row.cells[1]?.textContent?.match(/\d/))
        if (!first && known.length) {
          first = true
          requestAnimationFrame(() => requestAnimationFrame(() => { window.firstQuotePaint = performance.now() }))
        }
        if (!all && known.length === symbols.length - 1 && rows.find(row => row.dataset.symbol === 'AMD')
            ?.cells[1]?.textContent === initial[0]) {
          all = true
          requestAnimationFrame(() => requestAnimationFrame(() => { window.fullQuotePaint = performance.now() }))
          observer.disconnect()
        }
      })
      observer.observe(document, { subtree: true, childList: true, characterData: true })
    }, { symbols, initial })
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await arm(page, initial)
    const result = await page.evaluate(() => window.watchPaint)
    await page.waitForFunction(() => window.fullQuotePaint && window.firstQuotePaint)
    rows.initial.push({ ...result, ...await page.evaluate(() => ({ firstMs: window.firstQuotePaint, allMs: window.fullQuotePaint })) })
    const displayed = await page.locator('tr[data-symbol]').evaluateAll(items =>
      Object.fromEntries(items.map(row => [row.dataset.symbol, [...row.querySelectorAll('td')].map(cell => cell.textContent)])))
    assert.equal(await page.locator('tr[data-symbol]').count(), symbols.length)
    assert.deepEqual(Object.keys(displayed), symbols)
    assert.deepEqual(displayed.AMD, initial)
    assert.deepEqual(displayed.ANT, Array(5).fill('—'))
    assert.deepEqual(displayed['^GSPC'].slice(3), ['—', '—'])
    if (i < 11) await context.close()
  }

  if (coldOnly) {
    console.log(JSON.stringify(rows.initial[0]))
  } else {
  // Measure the public snapshot independently of the UI's bootstrap or update transport.
  const quoteUrl = new URL('/api/watchlist/quotes', origin)
  quoteUrl.searchParams.set('symbols', symbols.join(','))
  const available = symbols.filter(symbol => symbol !== 'ANT').sort()
  for (let i = 0; i < 30; i++) {
    const start = performance.now()
    const response = await fetch(quoteUrl)
    const data = Buffer.from(await response.arrayBuffer())
    const elapsed = performance.now() - start
    assert.equal(response.status, 200)
    const { quotes } = JSON.parse(data)
    assert.deepEqual(Object.keys(quotes).sort(), available)
    assert.equal(quotes.AMD.price, 105)
    assert.equal(quotes.AMD.volume, 100000)
    assert.equal(quotes.AMD.rvol, 1)
    rows.http.push({ ms: elapsed, bytes: data.length, quotes: available.length })
  }

  for (let i = 0; i < 30; i++) {
    const price = 120 + i / 10
    // Vary arrival phase through the whole current one-second polling interval.
    await new Promise(resolve => setTimeout(resolve, 37 + (i * 359) % 983))
    await arm(page, [price.toFixed(2), percent((price / 100 - 1) * 100),
      percent((price / 110 - 1) * 100), (150 + i) + 'K', '1.00×'])
    await page.evaluate(() => { window.watchWire = [] })
    const response = await page.request.post(origin + '/api/bench/accepted/' + i)
    assert(response.ok())
    const fixture = await response.json()
    assert.equal(fixture.price, price)
    assert.equal(fixture.day_volume, (150 + i) * 1000)
    const result = await page.evaluate(() => window.watchPaint)
    assert(result.epoch >= fixture.accepted_ms)
    const wire = await page.evaluate(() => window.watchWire)
    rows.paint.push({ ms: result.epoch - fixture.accepted_ms, bytes: wire.reduce((n,r) => n+r.bytes,0) })
  }
  assert.deepEqual(errors, [])
  const summary = {
    initialColdMs: rows.initial[0].paintedMs, initialWarm: percentiles(rows.initial.slice(1), 'paintedMs'),
    firstWarm: percentiles(rows.initial.slice(1), 'firstMs'), allWarm: percentiles(rows.initial.slice(1), 'allMs'),
    tickSocketBytes: percentiles(rows.paint, 'bytes'), tickPaint: percentiles(rows.paint, 'ms'), quoteHTTP: percentiles(rows.http, 'ms'), httpBytes: percentiles(rows.http, 'bytes'),
    visibleSymbols: symbols.length, available: available.length, errors,
  }
  await writeFile(join(process.argv[2], 'watch.json'), JSON.stringify({ rows, summary }, null, 2) + '\n')
  console.log(JSON.stringify(summary))
  }
} finally {
  await browser.close()
}
