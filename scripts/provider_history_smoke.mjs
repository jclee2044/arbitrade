import { candleCount, hoverCandle, pinCandle } from './chart-browser.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
const output = process.argv[2], checks = [], errors = []
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } })
page.on('pageerror', e => errors.push(e.message))
let olderRequests = 0
const olderReplies = []
page.on('websocket', socket => {
  if (!new URL(socket.url()).pathname.endsWith('/live')) return
  socket.on('framesent', ({ payload }) => { if (JSON.parse(payload).action === 'older') olderRequests++ })
  socket.on('framereceived', ({ payload }) => {
    const message = JSON.parse(payload)
    if (message.older_ack) olderReplies.push(message)
  })
})
const market = (fn, arg) => page.locator('.market-column').evaluate((el, { source, arg }) => {
  const m = el.__vueParentComponent.props.market
  return Function('m', 'arg', `return (${source})(m, arg)`)(m, arg)
}, { source: fn.toString(), arg })
async function until(fn) {
  for (let i=0;i<100;i++) { if (await fn()) return; await page.waitForTimeout(100) }
  throw Error('Timed out waiting for historical chart')
}
try {
  await page.goto(`http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`, { waitUntil: 'networkidle' })
  await page.locator('[data-frame="1m"]').click()
  await until(async () => await candleCount(page) >= 2)
  const historyCaption = page.getByText(/Three-month window ·/)
  assert.equal(await historyCaption.count(), 0)
  await page.getByRole('tab', { name: 'Indicators', exact: true }).click()
  const daily10 = page.getByRole('button', {name:'SMA 10 · 1D', exact:true})
  const minute10 = page.getByRole('button', {name:'SMA 10 · 1m', exact:true})
  await daily10.click()
  await until(async () => await market(m => m.presets.find(i => i.id === '1d-sma-10')?.rows.at(-1)?.value > 0))
  assert.equal(await minute10.getAttribute('aria-pressed'), 'false')
  assert.equal(await market(m => m.timeframe), '1m')
  assert(await page.locator('.overlay-legend').getByText('SMA 10 · 1D', {exact:true}).isVisible())
  const dailyOverlay = await market(m => m.presets.find(i => i.id === '1d-sma-10').rows.at(-1).value)
  await page.locator('[data-frame="1d"]').click()
  await until(async () => await candleCount(page) >= 60)
  const priorCloses = await market(m => m.candles.slice(-11,-1).map(c=>c.close))
  assert.equal(dailyOverlay, priorCloses.reduce((a,b)=>a+b,0)/10)
  await daily10.click()
  await until(async () => await daily10.getAttribute('aria-pressed') === 'false')
  assert.equal(await page.locator('.overlay-legend').getByText('SMA 10 · 1D', {exact:true}).count(),0)
  checks.push('Daily SMA 10 on a minute chart matches ten completed daily closes and toggles independently')
  const dailyEma = page.getByRole('button', {name:'EMA 200 · 1D', exact:true})
  await dailyEma.click()
  await until(async () => await market(m => m.presets.find(i => i.id === '1d-ema-200')?.rows[0]?.value > 0))
  const daily = await market(m => ({ count:m.candles.length, first:m.candles[0].timestamp, range:m.visibleRange() }))
  assert.equal(daily.first, '2026-08-12T13:30:00Z')
  assert.equal(daily.range.from, Date.parse(daily.first)/1000)
  assert.equal(await historyCaption.count(), 0)
  await hoverCandle(page, daily.first)
  await page.screenshot({ path:resolve(output,'daily.png'), fullPage:true })
  checks.push('D loads three months of daily candles; earliest date is visible on the chart')
  const requestCount = olderRequests
  const firstTime = Date.parse(daily.first) / 1000
  const windowAtEdge = from => market((m, start) => {
    const scale = m.drawingAxes().scale
    const { to, from: previous } = scale.getVisibleLogicalRange()
    const anchor = m.candles[0].time
    const expected = scale.timeToCoordinate(anchor) + (previous - start) * scale.options().barSpacing
    scale.setVisibleLogicalRange({ from: start, to: to + start - previous })
    return expected
  }, from)
  await windowAtEdge(0.25)
  await page.waitForTimeout(150)
  assert.equal(olderRequests, requestCount)
  const expectedPosition = await windowAtEdge(-2)
  await until(() => olderReplies.length === 1)
  assert.equal(olderRequests, requestCount + 1)
  assert.equal(olderReplies[0].type, 'older')
  assert.equal(olderReplies[0].candles.length, 256)
  for (const id of ['1d-sma-200', '1d-ema-200']) {
    assert.equal(olderReplies[0].presets.find(p => p.id === id).rows.length, 256)
    assert(olderReplies[0].presets.find(p => p.id === id).rows.every(row => row.value !== null))
  }
  await until(async () => await candleCount(page) === daily.count + 256)
  const firstPosition = await market(m => m.drawingAxes().scale.timeToCoordinate(Date.parse('2026-08-12T13:30:00Z') / 1000))
  assert(Math.abs(firstPosition - expectedPosition) <= 1,
    `Viewport anchor moved from ${expectedPosition}px to ${firstPosition}px during prepend`)
  assert((await market(m => m.visibleRange())).from < firstTime)
  await windowAtEdge(-2)
  await until(() => olderReplies.length === 2)
  assert.equal(olderReplies[1].has_older, false)
  const oldest = '2024-11-12T14:30:00Z'
  await until(async () => await market((m, time) => m.candles[0].timestamp === time, oldest))
  const matched = await market(m => ['1d-sma-200', '1d-ema-200'].every(id => {
    const rows = m.presets.find(p => p.id === id).rows
    return rows.length === m.candles.length && rows.every(({ timestamp, value }, i) => {
      const bar = m.candles[i]
      // The constructed closes rise by one each session. Once the full
      // window is seeded, both averages trail the current close by 99.5.
      const expected = m.coverage[bar.time].ended ? bar.close - 99.5 : null
      return timestamp === bar.timestamp && (expected === null
        ? value === null : value !== null && Math.abs(value - expected) < 1e-9)
    })
  }))
  assert(matched)
  await pinCandle(page, oldest)
  const oldestAverage = (await market(m => m.candles[0].close - 99.5))
    .toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  for (const name of ['SMA 200 · 1D', 'EMA 200 · 1D']) {
    const reading = page.locator('.study-readings > div').filter({ hasText: name })
    assert.equal(await reading.locator('dd').textContent(), oldestAverage)
  }
  await page.screenshot({path:resolve(output,'daily-oldest-studies.png'),fullPage:true})
  await windowAtEdge(-2)
  await page.waitForTimeout(150)
  assert.equal(olderRequests, requestCount + 2)
  checks.push('Crossing the left edge requests one page at a time, keeps visible candles in place, and stops at the oldest bar')
  checks.push('Daily SMA and EMA prepend complete values with both pages, show the expected reading on the oldest candle, and leave the forming candle blank')
  await page.locator('[data-frame="1w"]').click()
  await until(async () => { const n=await candleCount(page); return n>=13 && n<=15 })
  const weekly = await market(m => ({count:m.candles.length,first:m.candles[0].timestamp,range:m.visibleRange()}))
  assert.equal(weekly.first,'2026-08-10T13:30:00Z')
  assert.equal(weekly.range.from,Date.parse(weekly.first)/1000)
  assert.equal(await historyCaption.count(), 0)
  await page.screenshot({path:resolve(output,'weekly.png'),fullPage:true})
  checks.push('W loads three months of aggregated weekly candles and initially fits the full range')
  const cachePath = process.env.ARBITRADE_DATABASE.replace(/\.sqlite3$/,'.history.json')
  const cached = JSON.parse(readFileSync(cachePath,'utf8'))
  assert(cached.rows.length>=125)
  const oldFetch = cached.fetched_at
  await page.locator('.feed-details summary').click()
  await page.request.post(`http://127.0.0.1:${process.env.ARBITRADE_BACKEND_PORT}/fixture/history-failure`)
  await until(async () => await page.getByRole('status').filter({hasText:'Cached history; download retry pending'}).isVisible())
  assert.equal(await candleCount(page),weekly.count)
  assert.equal(JSON.parse(readFileSync(cachePath,'utf8')).fetched_at,oldFetch)
  checks.push('Provider outage preserves visible history and stored cache, and reports automatic retry')
  await page.setViewportSize({width:390,height:844})
  await page.locator('[data-frame="1d"]').click()
  await until(async () => await candleCount(page) === daily.count)
  await page.waitForTimeout(300)
  assert.equal((await market(m=>m.visibleRange())).from,Date.parse(daily.first)/1000)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.screenshot({path:resolve(output,'mobile.png'),fullPage:true})
  for (const frame of ['1h', '30m', '15m', '5m', '1m']) {
    await page.locator(`[data-frame="${frame}"]`).click()
    await until(async () => (await market(m => m.candles[0]?.timestamp))?.startsWith('2026-08-12'))
    await hoverCandle(page, await market(m => m.candles[0].timestamp))
  }
  checks.push('All five intraday charts allow navigation to the earliest fixture period')
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({checks,daily,weekly,cache_rows:cached.rows.length,errors}))
} catch(error) {
  await page.screenshot({path:resolve(output,'failure.png'),fullPage:true})
  throw error
} finally { await browser.close() }
