// Observe the live dashboard from a fresh, read-only browser context.
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const usage = 'node scripts/verify_market_open.mjs --url http://127.0.0.1:5173 --session YYYY-MM-DD --output /path/browser.json [--timeout-seconds 120]'
let origin, session, output, timeout
try {
  const { values } = parseArgs({ options: {
    url: { type: 'string' }, session: { type: 'string' }, output: { type: 'string' },
    'timeout-seconds': { type: 'string', default: '120' }, help: { type: 'boolean' },
  } })
  if (values.help) { console.log(usage); process.exit(0) }
  const u = new URL(values.url)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || !['http:', 'https:'].includes(u.protocol)
      || u.username || u.password || u.search || u.hash || u.pathname !== '/') throw Error()
  origin = u.origin
  session = values.session
  output = values.output
  timeout = Number(values['timeout-seconds'])
  if (!output || !/^\d{4}-\d{2}-\d{2}$/.test(session) || new Date(session).toISOString().slice(0, 10) !== session
      || !Number.isInteger(timeout) || timeout < 1 || timeout > 300) throw Error()
} catch { console.error(usage); process.exit(2) }

// This function executes in the page before the app starts. Packets are observed
// without holding, editing or injecting them. Only bounded summaries are kept.
function instrument(day) {
  const start = Date.now()
  const eastern = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23' })
  function local(stamp) {
    const ms = Date.parse(stamp)
    return Number.isFinite(ms) ? eastern.format(ms) : ''
  }
  function regular(stamp) {
    const at = local(stamp)
    return at.slice(0, 10) === day && at.slice(11) >= '09:30:00' && at.slice(11) <= '16:00:00'
  }
  function stampLabel(stamp) {
    const at = local(stamp)
    const today = eastern.format(Date.now()).slice(0, 10)
    const date = at.slice(0, 10)
    const days = (Date.parse(today) - Date.parse(date)) / 86400000
    const label = ['today', 'yesterday', '2 days ago', '3 days ago'][days] ??
      new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(Date.parse(date))
    const hours = Number(at.slice(11, 13))
    return label + ' at ' + (hours % 12 || 12) + at.slice(13, 16) + (hours < 12 ? ' a.m.' : ' p.m.')
  }
  const dollars = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const volume = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
  const fields = ['price', 'openChange', 'previousChange', 'volume', 'rvol']
  const counts = { socketAttempts: 0, snapshots: 0, deltas: 0, httpResponses: 0, eligibleTicks: 0 }
  const pending = new Map(), httpRows = new Map(), stamps = {}, byRevision = new Map()
  let chart, chartReceipt, matched, httpMatch, lastMismatch, nullCandidate, nullVolume, chartNumber = 0
  const diagnostics = { counts, stamps, chartReceipt: () => chartReceipt ?? null, result: () => matched ?? null,
    fallbackResult: () => httpMatch ?? null, nullVolume: () => nullVolume ?? null, mismatch: () => lastMismatch ?? null,
    chartNumber: () => chartNumber }
  window.marketOpenCheck = diagnostics

  function expected(field, value) {
    if (!Number.isFinite(value)) return '—'
    if (field === 'price') return dollars.format(value)
    if (field === 'volume') return volume.format(value)
    if (field === 'rvol') return value.toFixed(2) + '×'
    const rounded = Number(value.toFixed(2))
    return (rounded > 0 ? '+' : '') + rounded.toFixed(2) + '%'
  }
  function shade(value) {
    const rounded = Math.abs(Number(value?.toFixed(2)))
    const band = [0.1, 0.5, 1, 2].filter(cutoff => rounded >= cutoff).length
    const palette = value > 0 ? ['226, 240, 222','203, 231, 195','174, 219, 162','134, 200, 122']
      : ['245, 231, 227','241, 210, 204','238, 183, 173','231, 152, 139']
    return band ? { name: 'watch-' + (value > 0 ? 'gain-' : 'loss-') + band, css: 'rgb(' + palette[band-1] + ')' }
      : { name: '', css: 'rgba(0, 0, 0, 0)' }
  }
  function readVisible(candidates, push) {
    for (const [symbol, { row, arrival, version }] of candidates) {
      const tr = document.querySelector('tr[data-symbol="' + CSS.escape(symbol) + '"]')
      if (!tr || tr.closest('[inert]') || !tr.checkVisibility()) continue
      const box = tr.getBoundingClientRect()
      if (box.bottom <= 0 || box.top >= innerHeight) continue
      const cells = [...tr.querySelectorAll('td')]
      if (cells.length !== 5) continue
      const values = cells.map(cell => cell.textContent)
      const names = [1, 2].map(i => cells[i].className)
      const colors = [1, 2].map(i => getComputedStyle(cells[i]).backgroundColor)
      const shades = [row.openChange, row.previousChange].map(shade)
      const failures = fields.filter((field, i) => expected(field, row[field]) !== values[i])
      if (shades.some((s, i) => s.name !== names[i] || s.css !== colors[i])) failures.push('return colors')
      if (tr.dataset.priceAsOf !== row.asOf || !tr.title.includes(stampLabel(row.asOf)) || (push && tr.querySelector('.watch-freshness'))) failures.push('price freshness')
      for (const [i, stamp] of [[3, row.volumeAsOf], [4, row.rvolAsOf]]) {
        if (stamp && (cells[i].dataset.asOf !== stamp || !cells[i].title.includes(stampLabel(stamp)))) failures.push(fields[i] + ' timestamp')
      }
      if (failures.length) { if (push) lastMismatch = { symbol, asOf: row.asOf, failures }; continue }
      return { symbol, version, asOf: row.asOf, source: row.source ?? null, freshness: row.freshness ?? null, visibleCells: values,
        providerFields: Object.fromEntries(fields.map(field => [field, row[field] ?? null])),
        returnClasses: names, returnBackgrounds: colors, volumeAsOf: row.volumeAsOf ?? null, rvolAsOf: row.rvolAsOf ?? null,
        priceTitle: tr.title, sourceToBrowserArrivalMs: arrival - Date.parse(row.asOf),
        browserArrivalToDomCheckMs: Date.now() - arrival }
    }
    return null
  }
  diagnostics.inspect = () => {
    if (chart && !chart.firstPaint) diagnostics.chartView(chart.symbol, chart.number - 1)
    if (!httpMatch && httpRows.size) httpMatch = readVisible(httpRows, false)
    if (!nullVolume && nullCandidate) {
      const { symbol, asOf } = nullCandidate
      const row = document.querySelector('tr[data-symbol="' + CSS.escape(symbol) + '"]')
      if (row?.checkVisibility() && row.dataset.priceAsOf === asOf && row.title.includes(stampLabel(asOf)) && row.cells[4]?.textContent === '—'
          && row.cells[5]?.textContent === '—') nullVolume = { symbol, asOf, volume: null, rvol: null, displayed: ['—', '—'] }
    }
    if (!matched) matched = readVisible(pending, true)
    return Boolean(matched)
  }
  function remember(rows, transport) {
    for (const [symbol, row] of Object.entries(rows ?? {})) {
      if (!row || !/^[A-Z0-9.^=-]{1,16}$/.test(symbol)) continue
      if (symbol.startsWith('^') && Number.isFinite(row.price) && row.asOf && row.volume === null && row.rvol === null)
        nullCandidate = { symbol, asOf: row.asOf }
      stamps[symbol] = { asOf: row.asOf ?? null, source: row.source ?? null, freshness: row.freshness ?? null,
        volumeAsOf: row.volumeAsOf ?? null, rvolAsOf: row.rvolAsOf ?? null, transport }
    }
  }
  const nativeFetch = window.fetch
  window.fetch = function (...args) {
    const response = nativeFetch.apply(this, args)
    if (new URL(args[0]?.url || args[0], location.href).pathname === '/api/watchlist/quotes') {
      response.then(r => {
        if (r.ok) return r.clone().json().then(body => {
          counts.httpResponses++
          remember(body.quotes, 'http')
          httpRows.clear()
          for (const [symbol, row] of Object.entries(body.quotes ?? {})) {
            if (row?.asOf && Number.isFinite(row.price)) httpRows.set(symbol, { row, arrival: Date.now(), version: null })
          }
        })
      }).catch(() => {})
    }
    return response
  }
  const Native = window.WebSocket
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args)
      const u = new URL(this.url)
      if (u.pathname === '/api/watchlist/stream') {
        counts.socketAttempts++
        const last = new Map()
        let epoch, version
        this.addEventListener('message', ({data}) => {
          const msg = JSON.parse(data)
          if (msg.type === 'snapshot' && msg.version === 0 && typeof msg.epoch === 'string') {
            counts.snapshots++; epoch = msg.epoch; version = 0; last.clear(); pending.clear()
          } else if (msg.type === 'delta' && msg.epoch === epoch && msg.version === version + 1) {
            counts.deltas++; version = msg.version
          } else return
          const arrival = Date.now()
          for (const [symbol, row] of Object.entries(msg.quotes ?? {})) {
            const ms = Date.parse(row?.asOf)
            const previous = last.get(symbol)
            pending.delete(symbol)
            if (msg.type === 'delta' && msg.session === day && row?.session === day && row.source === 'tick' && row.freshness === 'current'
                && Number.isFinite(row.price) && row.price > 0 && regular(row.asOf) && ms >= start - 2000 && ms <= arrival
                && (!Number.isFinite(previous) || ms > previous)) {
              counts.eligibleTicks++
              pending.set(symbol, { row, arrival, version })
            }
            last.set(symbol, ms)
          }
          remember(msg.quotes, 'push')
        })
      }
      if (u.pathname !== '/api/live') return
      const visit = { number: ++chartNumber, symbol: u.searchParams.get('symbol'), requested: u.searchParams.get('revision'),
        boot: null, latest: null, axis: null, preview: false, started: performance.now() }
      // A row-free validation can keep the preview's already-painted axis.
      // chartView still waits for the server's reply before confirming it.
      visit.latest = byRevision.get(visit.requested) ?? null
      chart = visit
      this.addEventListener('message', ({data}) => {
        const m = JSON.parse(data)
        if (m.symbol !== visit.symbol) return
        const obs = m.feed?.latest_observation, ids = m.feed?.recording
        if (!chartReceipt && obs?.ticker === visit.symbol && Number.isFinite(obs.price) && Number.isInteger(ids?.observation_id)
            && Number.isInteger(ids?.receipt_id) && regular(obs.source_time_utc) && regular(obs.backend_received_at_utc)) {
          chartReceipt = { symbol: obs.ticker, observationId: ids.observation_id, receiptId: ids.receipt_id,
            sourceTime: obs.source_time_utc, receivedAt: obs.backend_received_at_utc, price: obs.price }
        }
        if (chart !== visit) return
        if (!visit.boot && ['snapshot', 'validated'].includes(m.type)) visit.boot = {
          type: m.type, revision: m.revision ?? null, rows: m.candles?.length ?? 0 }
        if (m.type === 'validated') visit.latest = byRevision.get(m.revision) ?? null
        const candle = m.type === 'candle' ? m.candle : ['snapshot', 'tail'].includes(m.type) ? m.candles?.at(-1) : null
        if (candle && (m.type === 'snapshot' || !visit.latest || candle.timestamp >= visit.latest.timestamp))
          visit.latest = { timestamp: candle.timestamp, close: candle.close }
        if (m.revision && visit.latest) {
          byRevision.set(m.revision, visit.latest)
          if (byRevision.size > 64) byRevision.delete(byRevision.keys().next().value)
        }
      })
    }
  }
  const fillText = CanvasRenderingContext2D.prototype.fillText
  CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
    const result = fillText.call(this, text, ...args)
    if (chart?.latest && text === chart.latest.close.toFixed(2) && this.canvas.closest('.chart')
        && this.canvas.clientWidth > 0 && this.canvas.clientWidth <= 180)
      chart.axis = { close: chart.latest.close, timestamp: chart.latest.timestamp }
    return result
  }
  new MutationObserver(() => {
    if (chart && document.querySelector('.chart-preview')) chart.preview = true
  }).observe(document, { childList: true, subtree: true })
  diagnostics.chartView = (symbol, after) => {
    if (chart?.symbol !== symbol || chart.number <= after || !chart.boot) return null
    if (chart.firstPaint) return chart.firstPaint
    const canvas = document.querySelector('.chart canvas')
    const visible = Boolean(canvas?.checkVisibility() && canvas.getBoundingClientRect().width > 0)
    const close = chart.latest?.close
    const axisMatches = Number.isFinite(close) && chart.axis?.close === close && chart.axis.timestamp === chart.latest.timestamp
    const title = document.getElementById('chart-title')?.textContent
    if (!visible || !axisMatches || title !== symbol + ' · 1m candles'
        || document.querySelector('.chart-preview,.chart-error,.chart-empty')) return null
    chart.firstPaint = { symbol, socket: chart.number, serverMessage: chart.boot.type, snapshotRows: chart.boot.rows,
      revisionRequested: Boolean(chart.requested), revisionReceived: Boolean(chart.boot.revision),
      sameRevision: Boolean(chart.requested && chart.requested === chart.boot.revision), previewObserved: chart.preview,
      canvasPrice: chart.axis.close.toFixed(2), candle: chart.latest, socketToCheckMs: Math.round(performance.now() - chart.started) }
    return chart.firstPaint
  }
  diagnostics.incompleteChart = () => chart && { symbol: chart.symbol, serverMessage: chart.boot?.type ?? null,
    revisionRequested: Boolean(chart.requested), revisionReceived: Boolean(chart.boot?.revision), candle: chart.latest,
    priceAxis: chart.axis,
    previewVisible: Boolean(document.querySelector('.chart-preview')) }
}

const report = { schemaVersion: 1, status: 'failed', session, startedAt: new Date().toISOString(), finishedAt: null,
  transport: 'none', watchlist: { status: 'failed', reason: 'Dashboard not observed' },
  chart: { status: 'failed', reason: 'Chart not observed', visits: [] }, chartReceipt: null, errors: [] }
let browser, page
try {
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true, timeout: 12000 })
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1560, height: 1100 }, serviceWorkers: 'block' })
  await context.route('**/*', route => {
    const req = route.request(), url = new URL(req.url())
    return url.origin === origin && ['GET', 'HEAD'].includes(req.method()) && !url.pathname.startsWith('/api/paper')
      ? route.continue() : route.abort('blockedbyclient')
  })
  page = await context.newPage()
  page.setDefaultTimeout(5000)
  await page.addInitScript(instrument, session)
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 12000 })
  await page.locator('tr[data-symbol="AAPL"]').waitFor()
  await page.waitForFunction(() => window.marketOpenCheck.inspect(), null, {timeout: timeout * 1000})
    .catch(error => { if (error.name !== 'TimeoutError') throw error })
  const watch = await page.evaluate(() => {
    const m = window.marketOpenCheck
    return { counts: m.counts, rows: m.stamps, matched: m.result(), fallbackMatched: m.fallbackResult(),
      nullIndexVolume: m.nullVolume(), lastMismatch: m.mismatch() }
  })
  report.transport = watch.counts.snapshots ? 'push' : watch.counts.httpResponses ? 'http-fallback' : 'none'
  const reason = watch.matched ? 'New regular-session push tick matched five visible cells, timestamps and return shading'
    : watch.counts.eligibleTicks ? 'Fresh push ticks arrived without a matching verified visible row'
    : report.transport === 'push' ? 'No newly advancing current-session Yahoo tick qualified during observation'
    : report.transport === 'http-fallback' ? 'HTTP quotes arrived without a watchlist socket snapshot; push unavailable or legacy backend'
    : 'No watchlist socket snapshot or successful HTTP fallback arrived'
  report.watchlist = { status: watch.matched ? 'pass' : 'degraded', reason, ...watch }
  const ticker = page.getByLabel('Ticker', {exact: true})
  await page.locator('[data-frame="1m"]').click()
  for (const [i, symbol] of ['AAPL', 'MSFT', 'AAPL'].entries()) {
    let after = 0
    if (i > 0) {
      after = await page.evaluate(() => window.marketOpenCheck.chartNumber())
      await ticker.fill(symbol)
      await ticker.press('Enter')
    }
    const visit = await page.waitForFunction(([s, n]) => window.marketOpenCheck.chartView(s, n), [symbol, after], {timeout: 16000})
    report.chart.visits.push(await visit.jsonValue())
    await visit.dispose()
  }
  const last = report.chart.visits.at(-1)
  const reused = last.revisionRequested && last.revisionReceived && (last.serverMessage === 'validated'
    ? last.sameRevision && last.snapshotRows === 0 : last.serverMessage === 'snapshot' && !last.sameRevision && last.snapshotRows > 0)
  report.chart.status = reused ? 'pass' : 'degraded'
  report.chart.reason = reused ? (last.serverMessage === 'validated' ? 'Unchanged cached chart validated without candle rows'
    : 'Cached revision changed while away; returned chart matched the authoritative replacement') : 'Chart rendered without a confirmed cache-revision handshake'
  report.status = report.watchlist.status === 'pass' && reused ? 'pass' : 'degraded'
} catch (e) {
  // Keep browser exception messages and upstream payloads out of the scheduled report.
  report.errors.push(e.name === 'TimeoutError' ? 'Timed out waiting for dashboard or plotted chart evidence' : 'Browser check failed (' + e.name + ')')
  if (report.watchlist.status !== 'failed') {
    report.chart.reason = 'Confirmed chart sequence incomplete'
    report.chart.incomplete = await page.evaluate(() => window.marketOpenCheck.incompleteChart()).catch(() => null)
  }
} finally {
  if (page && !page.isClosed()) report.chartReceipt = await page.evaluate(() => window.marketOpenCheck?.chartReceipt()).catch(() => null) ?? null
  await browser?.close()
  report.finishedAt = new Date().toISOString()
  await mkdir(dirname(output), {recursive: true})
  await writeFile(output, JSON.stringify(report, null, 2) + '\n')
}
console.log(JSON.stringify({ status: report.status, transport: report.transport, watchlist: report.watchlist.status, chart: report.chart.status }))
process.exitCode = report.status === 'pass' ? 0 : 1
