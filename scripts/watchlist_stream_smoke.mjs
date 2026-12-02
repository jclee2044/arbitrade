import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { readFile } from 'node:fs/promises'

const roster = JSON.parse(await readFile(new URL('../frontend/src/watchlist-roster.json', import.meta.url)))
const origin = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const stream = '**/api/watchlist/stream?**'
const http = '**/api/watchlist/quotes?**'
const initial = ['105.00', '+5.00%', '-4.55%', '100K', '1.00×']
const row = (page, symbol) => page.locator(`tr[data-symbol="${symbol}"]`)
const percent = value => (Number(value.toFixed(2)) > 0 ? '+' : '') + Number(value.toFixed(2)).toFixed(2) + '%'
const numberFormat = new Intl.NumberFormat('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})
const browser = await chromium.launch({executablePath: '/usr/bin/chromium', chromiumSandbox: true})
const errors = []
const checks = []
const timing = {}
const latencyOnly = process.env.ARBITRADE_WATCHLIST_PERF_ONLY === '1'

function originalCells(symbol) {
  if (symbol === 'ANT') return Array(5).fill('—')
  const seed = [...symbol].reduce((total, ch) => total + ch.charCodeAt(0), 0)
  const fixed = {AMD: 105, XLK: 105, XLI: 57, '^GSPC': 5010, SGOV: 101}
  const price = fixed[symbol] ?? 50 + seed % 290
  const tech = ['AMD', 'XLK'].includes(symbol)
  const open = tech ? 100 : Number((price / (1 + (seed % 17 - 8) / 350)).toFixed(2))
  const previous = tech ? 110 : Number((price / (1 + (seed % 27 - 13) / 500)).toFixed(2))
  return [numberFormat.format(price), percent((price / open - 1) * 100), percent((price / previous - 1) * 100),
    ...(symbol.startsWith('^') ? ['—', '—'] : ['100K', '1.00×'])]
}

function tickCells(n) {
  const price = 120 + n / 10
  return [price.toFixed(2), percent((price / 100 - 1) * 100), percent((price / 110 - 1) * 100), (150 + n) + 'K', '1.00×']
}

async function accept(page, n) {
  const response = await page.request.post(origin + '/api/fixture/watchlist/sequence/' + n)
  assert(response.ok())
  return (await response.json()).acceptedMs
}

async function arm(page, expected) {
  await page.evaluate(cells => {
    const matches = () => Array.from(document.querySelectorAll('tr[data-symbol="AMD"] td'), td => td.textContent)
      .join('|') === cells.join('|')
    window.quotePaint = new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        if (!matches()) return
        observer.disconnect()
        requestAnimationFrame(() => requestAnimationFrame(() => {
          clearTimeout(deadline)
          if (matches()) resolve(performance.timeOrigin + performance.now())
          else reject(new Error('Price changed before the second frame'))
        }))
      })
      const deadline = setTimeout(() => { observer.disconnect(); reject(new Error('Tick never reached the AMD row')) }, 6000)
      observer.observe(document, { subtree: true, childList: true, characterData: true })
    })
  }, expected)
}

async function measure(page, size, first, payloads) {
  const samples = [], bytes = [], transports = new Set()
  for (let n = first; n < first + 30; n++) {
    // Sweep arrival phase through the legacy one-second polling period on both revisions.
    await page.waitForTimeout(37 + ((n - first) * 359) % 983)
    await arm(page, tickCells(n))
    const accepted = await accept(page, n)
    const elapsed = (await page.evaluate(() => window.quotePaint)) - accepted
    assert(elapsed >= 0)
    samples.push(Number(elapsed.toFixed(2)))
    const price = tickCells(n)[0]
    for (let i = 0; !payloads.has(price) && i < 50; i++) await page.waitForTimeout(10)
    const payload = payloads.get(price)
    assert(payload, 'No received payload for AMD ' + price)
    bytes.push(payload.bytes)
    transports.add(payload.transport)
  }
  const ordered = samples.toSorted((a, b) => a - b)
  const bySize = bytes.toSorted((a, b) => a - b)
  timing[size] = {samples, p50Ms: ordered[14], p95Ms: ordered[28], bytes, medianBytes: bySize[14],
    p95Bytes: bySize[28], transports: [...transports]}
}

async function verifyRoster(page, symbols, amdCells) {
  // The last batch may finish after the first renders. ANT is absent from the fixture.
  await page.waitForFunction(size => {
    const rows = [...document.querySelectorAll('tr[data-symbol]')]
    return rows.length === size && rows.filter(tr => tr.cells[1].textContent !== '—').length === size - 1
  }, symbols.length)
  const visible = await page.locator('tr[data-symbol]').evaluateAll(rows =>
    rows.map(tr => [tr.dataset.symbol, [...tr.querySelectorAll('td')].map(cell => cell.textContent)]))
  assert.deepEqual(visible.map(([symbol]) => symbol), symbols)
  for (const [symbol, cells] of visible)
    assert.deepEqual(cells, symbol === 'AMD' ? amdCells : originalCells(symbol), symbol)
}

async function realSocket() {
  const page = await browser.newPage({viewport: {width: 1560, height: 1024}})
  page.on('pageerror', error => errors.push(error.message))
  const sockets = new Set()
  const requests = []
  const rosters = []
  const payloads = new Map()
  function recordPayload(data, transport) {
    const quote = JSON.parse(data).quotes?.AMD
    if (Number.isFinite(quote?.price)) payloads.set(quote.price.toFixed(2), {bytes: Buffer.byteLength(data), transport})
  }
  page.on('response', async response => {
    if (response.ok() && response.url().includes('/api/watchlist/quotes?')) {
      // Cancellation is expected when a roster changes during a request.
      const body = await response.body().catch(() => null)
      if (body) recordPayload(body, 'HTTP')
    }
  })
  page.on('request', request => { if (request.url().includes('/api/watchlist/quotes?')) requests.push(request.url()) })
  page.on('websocket', ws => {
    if (!ws.url().includes('/api/watchlist/stream?')) return
    ws.on('framereceived', data => recordPayload(data.payload, 'WebSocket'))
    sockets.add(ws)
    rosters.push(new URL(ws.url()).searchParams.get('symbols').split(','))
    ws.on('close', () => sockets.delete(ws))
  })
  const symbols = all => [...roster.market, ...roster.sectors.flatMap(g => all || g.symbol === 'XLK' ? [g, ...g.stocks] : [g]),
    ...roster.benchmarks].map(item => item.symbol)
  const defaultSymbols = symbols(false)
  const expandedSymbols = symbols(true)
  assert.deepEqual([defaultSymbols.length, expandedSymbols.length], [29, 50])
  await page.addInitScript(expectedRows => {
    window.firstQuotes = {}
    const observer = new MutationObserver(() => {
      const rows = [...document.querySelectorAll('tr[data-symbol]')]
      const priced = rows.filter(tr => tr.cells[1]?.textContent !== '—').length
      if (priced && window.firstQuotes.firstMs === undefined) window.firstQuotes.firstMs = performance.now()
      if (rows.length === expectedRows && priced === expectedRows - 1) {
        window.firstQuotes.allMs = performance.now()
        observer.disconnect()
      }
    })
    observer.observe(document, {subtree: true, childList: true, characterData: true})
  }, defaultSymbols.length)
  await page.goto(origin)
  await verifyRoster(page, defaultSymbols, initial)
  timing.firstNavigation = await page.evaluate(() => window.firstQuotes)
  if (!latencyOnly) {
    assert.deepEqual(rosters.at(-1), defaultSymbols)
    await row(page, 'AMD').getByRole('img', {name: /Completed five-minute bar.*09:35:00/}).waitFor()
  }
  await measure(page, defaultSymbols.length, 0, payloads)

  for (const group of roster.sectors.filter(group => group.symbol !== 'XLK'))
    await page.getByRole('button', {name: 'Expand ' + group.label, exact: true}).click()
  await verifyRoster(page, expandedSymbols, tickCells(29))
  if (!latencyOnly) assert.deepEqual(rosters.at(-1), expandedSymbols)
  await measure(page, expandedSymbols.length, 30, payloads)
  await verifyRoster(page, expandedSymbols, tickCells(59))
  checks.push('Both rosters matched their independently constructed rows; each latency sample was associated with the actual decoded HTTP body or WebSocket text bytes that contained its tick.')
  if (latencyOnly) {
    await page.close()
    return
  }
  assert.match(await row(page, 'AMD').locator('td').nth(3).getAttribute('title'), /09:35:06/)
  assert.match(await row(page, 'AMD').locator('td').nth(4).getAttribute('title'), /09:35:00/)
  assert.equal(await row(page, 'ANT').getByRole('img', {name: /unknown/i}).count(), 1)
  checks.push(`Matched every six-column row to constructed bars in the ${defaultSymbols.length}- and ${expandedSymbols.length}-symbol views, then compared 60 accepted ticks to two browser frames; volume and RVOL timestamps remained independent.`)

  const second = await browser.newPage()
  await second.routeWebSocket(stream, ws => {
    const server = ws.connectToServer()
    server.onMessage(message => {
      if (JSON.parse(message).type === 'delta') setTimeout(() => ws.send(message), 120)
      else ws.send(message)
    })
  })
  await second.goto(origin)
  await verifyRoster(second, defaultSymbols, tickCells(59))
  await arm(page, tickCells(79))
  await arm(second, tickCells(79))
  let lastAccepted
  for (let n = 60; n < 80; n++) lastAccepted = await accept(page, n)
  const [direct, delayed] = await Promise.all([page.evaluate(() => window.quotePaint), second.evaluate(() => window.quotePaint)])
  timing.burst = {ticks: 20, injectedDelayMs: 120, activeMs: direct - lastAccepted, delayedMs: delayed - lastAccepted}
  assert(timing.burst.delayedMs >= 120)
  await page.waitForFunction(() => {
    const m = document.querySelector('.market-column').__vueParentComponent.props.market
    return m.symbol === 'AAPL' && m.latest?.close === 100
  })
  await second.close()
  checks.push('Two viewers with different rosters converged after a burst of 20 ticks while the active chart retained its fixture close. The second viewer received each quote delta with a controlled 120 ms delivery delay.')

  async function until(test) {
    for (let i = 0; i < 100 && !test(); i++) await page.waitForTimeout(25)
    assert(test())
  }
  async function paused(action) {
    await action()
    await until(() => !sockets.size)
    const requestCount = requests.length
    const rosterCount = rosters.length
    await page.waitForTimeout(1550)
    assert.equal(rosters.length, rosterCount)
    assert.equal(requests.length, requestCount)
  }
  await paused(() => page.getByRole('tab', {name: 'Indicators', exact: true}).click())
  await page.getByRole('tab', {name: 'Watchlist', exact: true}).click()
  await until(() => sockets.size === 1)
  await paused(() => page.locator('#mode').selectOption('replay'))
  assert.deepEqual(await row(page, 'AMD').locator('td').allTextContents(), Array(5).fill('—'))
  await page.locator('#mode').selectOption('live')
  await until(() => sockets.size === 1)
  // Chromium headless keeps both pages visible. Drive the document visibility API explicitly.
  async function hidden(value) {
    await page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', {configurable: true, value: hidden})
      document.dispatchEvent(new Event('visibilitychange'))
    }, value)
  }
  await paused(() => hidden(true))
  await hidden(false)
  await row(page, 'AMD').getByText(tickCells(79)[0], {exact: true}).waitFor()
  await until(() => sockets.size === 1)
  checks.push('Leaving the watchlist, replay mode and a simulated hidden document closed the socket and paused HTTP; returning to Live resubscribed.')
  await page.close()
}

async function rosterChanges() {
  const page = await browser.newPage({reducedMotion: 'reduce'})
  const session = '2026-11-27'
  const close = {price: 80, openChange: 2, previousChange: 1, volume: 100000, rvol: 1,
    asOf: '2026-11-27T18:00:00Z', freshness: 'current', source: 'daily-close'}
  const connections = []
  const retained = ['^GSPC', 'AMD', 'XLI', 'SGOV']
  const snapshot = (ws, symbols, price, status = 'ready') => ws.send(JSON.stringify({
    type: 'snapshot', epoch: String(price), version: 0, session, status,
    quotes: {ANT: {price: null, freshness: 'unknown'},
      ...Object.fromEntries(symbols.map(symbol => [symbol, {...close, price}]))},
  }))
  function cells(symbol) { return row(page, symbol).locator('td').allTextContents() }
  const pill = symbol => row(page, symbol).locator('.watch-freshness')
  try {
    const connect = Promise.withResolvers()
    await page.route(http, route => route.fulfill({json: {status: 'loading', session, quotes: {MSFT: close}}}))
    await page.routeWebSocket(stream, ws => { connections.push(ws); connect.resolve(ws) })
    await page.goto(origin)
    await row(page, 'AMD').waitFor()
    assert.equal(await page.locator('.watch-freshness').count(), 0)
    const first = await connect.promise
    snapshot(first, retained, 80, 'loading')
    const badge = row(page, 'AMD').getByRole('img', {name: /Regular-session closing price.*13:00:00 ET/})
    await badge.waitFor()
    assert.equal(await badge.getAttribute('data-label'), 'Close')
    assert.equal(await pill('ANT').count(), 0)
    first.send(JSON.stringify({type: 'delta', epoch: '80', version: 1, session, status: 'partial', quotes: {}}))
    await row(page, 'ANT').getByRole('img', {name: /unknown/i}).waitFor()

    for (const [action, previous, next] of [['Expand', 80, 81], ['Collapse', 81, 82]]) {
      const child = row(page, 'BA')
      await page.getByRole('button', {name: action + ' Industrials', exact: true}).click()
      assert.equal(await child.count(), action === 'Expand' ? 1 : 0)
      const expected = [previous.toFixed(2), '+2.00%', '+1.00%', '100K', '1.00×']
      for (const symbol of retained) {
        assert.deepEqual(await cells(symbol), expected, `${action} cleared ${symbol}`)
        assert.equal(await pill(symbol).count(), 0)
      }
      await row(page, 'MSFT').getByRole('img', {name: /closing price.*Using HTTP/}).waitFor()
      for (const symbol of retained) {
        assert.deepEqual(await cells(symbol), expected)
        assert.equal(await pill(symbol).count(), 0)
      }
      if (action === 'Expand') {
        assert.deepEqual(await cells('BA'), Array(5).fill('—'))
        assert.equal(await pill('BA').count(), 0)
      }
      snapshot(connections.at(-1), action === 'Expand' ? [...retained, 'BA'] : retained, next)
      await row(page, 'AMD').getByText(next.toFixed(2), {exact: true}).waitFor()
      await badge.waitFor()
      if (action === 'Expand') await child.getByText(next.toFixed(2), {exact: true}).waitFor()
    }
    assert.equal(connections.length, 3)
    checks.push('Initial loading, delayed snapshots and incomplete HTTP responses rendered no pill for pending rows. Sector toggles retained existing metrics. Fresh closing prices showed Close with an ET timestamp, and a completed unavailable quote showed its unknown badge.')
  } finally {
    await page.close()
  }
}

async function recovery() {
  const page = await browser.newPage()
  const quote = {price: 80, asOf: '2026-11-25T14:30:00Z', freshness: 'prior-close'}
  let connections = 0, polls = 0, failHTTP = true, route
  const session = '2026-11-25'
  let fallback = {status: 'loading', session, quotes: {}}
  page.on('pageerror', error => errors.push(error.message))
  await page.route(http, r => {
    polls++
    return failHTTP ? r.fulfill({status: 503}) : r.fulfill({json: {...fallback, pollAfterMs: 1000}})
  })
  await page.routeWebSocket(stream, ws => {
    connections++
    route = ws
    if (connections === 1) ws.send(JSON.stringify({type: 'snapshot', epoch: 'first', version: 0, session,
      quotes: {AMD: quote, MSFT: {...quote, price: 75}}}))
  })
  await page.goto(origin)
  const amd = row(page, 'AMD')
  const badge = text => amd.getByRole('img', {name: text})
  const price = n => amd.getByText(n, {exact: true}).waitFor()
  await badge(/Previous session close/).waitFor()
  await price('80.00')
  route.send(JSON.stringify({type: 'delta', epoch: 'first', version: 1, session, quotes: {AMD: {...quote, price: 81, freshness: 'disconnected'}}}))
  await badge(/Source feed disconnected/).waitFor()
  await price('81.00')
  // This skipped sequence must never render its price. A new connection must supply a full snapshot.
  const outage = page.waitForResponse(r => r.url().includes('/api/watchlist/quotes?') && r.status() === 503)
  route.send(JSON.stringify({type: 'delta', epoch: 'first', version: 3, quotes: {AMD: {...quote, price: 999}}}))
  await badge(/Quote connection lost/).waitFor()
  await price('81.00')
  await outage
  failHTTP = false
  await amd.locator('.watch-freshness').waitFor({state: 'detached'})
  await price('81.00')
  await row(page, 'MSFT').getByText('75.00', {exact: true}).waitFor()
  fallback = {status: 'partial', session, quotes: {AMD: {...quote, price: 82, freshness: 'delayed'}}}
  await price('82.00')
  assert.equal(await row(page, 'MSFT').locator('.watch-freshness').count(), 0)
  await badge(/Delayed source price.*HTTP/).waitFor()
  fallback = {status: 'partial', session: '2026-11-27', quotes: {MSFT: {price: null, freshness: 'unknown'}}}
  await row(page, 'AMD').getByRole('img', {name: /unknown/i}).waitFor()
  assert.deepEqual(await amd.locator('td').allTextContents(), Array(5).fill('—'))
  assert.deepEqual(await row(page, 'MSFT').locator('td').allTextContents(), Array(5).fill('—'))
  assert(polls >= 4 && connections >= 2)
  route.send(JSON.stringify({type: 'snapshot', epoch: 'new', version: 0, session: '2026-11-27',
    quotes: {AMD: {...quote, price: 83, freshness: 'current'}, MSFT: {price: null, freshness: 'unknown'}}}))
  await price('83.00')
  assert.equal(await amd.locator('[role="img"]').count(), 0)
  await row(page, 'MSFT').getByRole('img', {name: /unknown/i}).waitFor()
  await page.close()
  checks.push('A skipped delta triggered a new subscription. During a simulated 503 the UI marked the dated row offline, recovered a delayed price from HTTP, then replaced it with the new epoch snapshot. Partial and unknown rows stayed visible.')
}

try {
  if (!latencyOnly) await rosterChanges()
  await realSocket()
  if (!latencyOnly) await recovery()
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({stage: latencyOnly ? 'latency' : 'stream', checks, timing, errors}))
} finally {
  await browser.close()
}
