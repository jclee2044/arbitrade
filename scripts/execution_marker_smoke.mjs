import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const output = process.argv[2]
const frontend = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const db = new DatabaseSync(process.env.ARBITRADE_CONFIG_DATABASE, { readOnly: true })
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const errors = [], checks = [], views = []
page.on('pageerror', error => errors.push(error.message))
page.setDefaultTimeout(6500)
const chart = page.locator('.chart')
const minute = value => Date.parse('2026-11-10T15:' + String(value).padStart(2, '0') + ':00Z') / 1000
const oneMinute = [[7,1,0],[9,0,1],[11,3,0],[13,0,4],[16,2,4]].map(([m,b,s]) => [minute(m), b, s])
const fiveMinutes = [[5,1,1],[10,3,4],[15,2,4]].map(([m,b,s]) => [minute(m), b, s])
const button = name => page.getByRole('button', { name, exact: true })

function ledger(account, ticker, minutes = 1) {
  const fills = db.prepare(`SELECT f.executed_at,o.side FROM paper_fills f JOIN paper_orders o ON o.id=f.order_id
    WHERE o.account_id=? AND o.symbol=? ORDER BY f.id`).all(account, ticker)
  const groups = new Map()
  for (const fill of fills) {
    const start = Math.floor(Date.parse(fill.executed_at) / (60000 * minutes)) * 60 * minutes
    if (!groups.has(start)) groups.set(start, [start, 0, 0])
    groups.get(start)[fill.side === 'buy' ? 1 : 2]++
  }
  return [...groups.values()].sort((a,b) => a[0] - b[0])
}

async function checkTable(expected) {
  await page.waitForFunction(expected => {
    const actual = [...document.querySelectorAll('tr[data-execution-time]')].map(row =>
      [Number(row.dataset.executionTime), Number(row.cells[1].textContent), Number(row.cells[2].textContent)])
    actual.sort((a,b) => a[0] - b[0])
    return JSON.stringify(actual) === JSON.stringify(expected)
  }, expected)
}

async function frame(first, last) {
  await page.locator('.market-column').evaluate((el, [first, last]) => {
    const m = el.__vueParentComponent.props.market
    m.drawingAxes().scale.setVisibleLogicalRange({ from: first, to: last })
  }, [first, last])
  await settle()
}

async function settle() {
  await page.mouse.move(1, 1)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function screenshot(name, expected, crops, capturedPng) {
  await checkTable(expected)
  await chart.scrollIntoViewIfNeeded()
  await settle()
  const points = await page.locator('.market-column').evaluate((el, expected) => {
    const m = el.__vueParentComponent.props.market
    const { prices, scale, size } = m.drawingAxes()
    return expected.map(([time,buy,sell]) => {
      const bar = m.candles.find(row => row.time === time)
      if (!bar) throw Error('Missing plotted bar ' + time)
      return { time, buy, sell, x: scale.timeToCoordinate(time), high: prices.priceToCoordinate(bar.high),
        low: prices.priceToCoordinate(bar.low), width: size.width, height: size.height }
    })
  }, expected)
  const path = resolve(output, name + '.png')
  const png = capturedPng || await chart.screenshot({ path, scale: 'css' })
  if (capturedPng) await writeFile(path, png)
  const result = await page.evaluate(async ({ png, points, crops }) => {
    const data = Uint8Array.from(atob(png), c => c.charCodeAt(0))
    const bmp = await createImageBitmap(new Blob([data], { type: 'image/png' }))
    const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')
    ctx.drawImage(bmp, 0, 0)
    const raster = ctx.getImageData(0, 0, bmp.width, bmp.height).data
    function ink(x, y) {
      const i = 4 * (Math.round(y) * bmp.width + Math.round(x))
      const [r,g,b] = raster.subarray(i, i+3)
      // Solid and antialiased interiors of the neutral #707070 stroke on the ivory chart.
      return r >= 110 && r <= 157 && Math.max(r,g,b) - Math.min(r,g,b) <= 6
    }
    const observations = []
    for (const point of points) {
      for (const side of ['buy','sell']) {
        const count = point[side], dir = side === 'buy' ? 1 : -1
        const wick = side === 'buy' ? point.low : point.high
        const expectedLength = 6 + 4.6 * Math.max(0,count-1) + 13
        const length = Math.ceil(expectedLength + 4)
        const columns = []
        for (let dx = -7; dx <= 7; dx++) {
          const runs = []
          for (let d = 2; d < length; d++) {
            if (ink(point.x + dx, wick + dir*d)) {
              const end = runs.at(-1)
              if (end && end[1] === d-1) end[1] = d
              else runs.push([d,d])
            }
          }
          columns.push({ dx, runs })
        }
        observations.push({ side, count, time: point.time, x: point.x, wick, columns })
      }
    }
    const snippets = []
    for (const [index,label] of (crops || []).entries()) {
      const p = points[index], width = Math.min(224,bmp.width), height = Math.min(200,bmp.height)
      const x = Math.max(0,Math.min(bmp.width-width,Math.round(p.x-width/2)))
      const y = Math.max(0,Math.min(bmp.height-height,Math.round((p.high+p.low-height)/2)))
      const c = document.createElement('canvas')
      c.width = width; c.height = height
      c.getContext('2d').drawImage(bmp,x,y,width,height,0,0,width,height)
      snippets.push([label,c.toDataURL('image/png').split(',')[1]])
    }
    bmp.close()
    return { observations, snippets }
  }, { png: png.toString('base64'), points, crops })
  for (const [filename,base64] of result.snippets) await writeFile(resolve(output, filename + '.png'), Buffer.from(base64,'base64'))
  const measurements = []
  for (const { side, count, time, x, wick, columns } of result.observations) {
    const detail = JSON.stringify({ name, side, count, time, x, wick, columns })
    const center = columns.filter(c => Math.abs(c.dx) <= 1)
    const tips = center.flatMap(c => c.runs.map(r => r[0]))
    if (!count) {
      assert(!tips.some(d => d >= 4 && d <= 10), 'Unexpected marker on opposite side: ' + detail)
      continue
    }
    const first = Math.min(...tips)
    assert(first >= 3 && first <= 9, 'Tip gap or color incorrect: ' + detail)
    const shaft = Math.max(...center.flatMap(c => c.runs.map(r => r[1])))
    assert(shaft >= 15 + 4.6*(count-1) && shaft <= 24 + 4.6*(count-1), 'Missing outer shaft: ' + detail)
    for (const sign of [-1,1]) {
      const wings = columns.filter(c => c.dx * sign >= 3 && c.dx * sign <= 6)
      assert(wings.some(c => c.runs.length === count && c.runs[0][0] > first
        && c.runs.at(-1)[1] < shaft - 3), 'Chevron count, direction or spacing incorrect: ' + detail)
    }
    measurements.push({ time, side, count, x: Math.round(x), wickY: Math.round(wick), tipGap: first, shaftEnd: shaft })
  }
  views.push({ name, measurements })
  return points
}

async function selectTicker(ticker) {
  const input = page.getByRole('textbox', { name: 'Ticker', exact: true })
  await input.fill(ticker)
  await input.press('Enter')
  await page.getByRole('heading', { name: ticker + ' · 1m candles' }).waitFor()
}

async function frozenChart() {
  const data = await page.locator('.market-column').evaluate(async el => {
    const m = el.__vueParentComponent.props.market
    return (await m.captureVisibleChart()).image
  })
  return Buffer.from(data.split(',')[1], 'base64')
}

try {
  assert.deepEqual(ledger('live','AAPL'), oneMinute)
  assert.deepEqual(ledger('live','AAPL',5), fiveMinutes)
  const first = db.prepare(`SELECT f.quantity,f.source_time_utc,f.executed_at
    FROM paper_fills f JOIN paper_orders o ON o.id=f.order_id
    WHERE o.account_id='live' AND o.symbol='AAPL' ORDER BY f.id LIMIT 1`).get()
  assert.equal(first.quantity, 10)
  assert.equal(Math.floor(Date.parse(first.source_time_utc)/60000)*60, minute(6))
  assert.equal(Math.floor(Date.parse(first.executed_at)/60000)*60, minute(7))
  for (const status of ['pending','rejected']) {
    assert(db.prepare("SELECT 1 FROM paper_orders WHERE account_id='live' AND symbol='AAPL' AND status=?").get(status))
  }
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM paper_fills f JOIN paper_orders o ON o.id=f.order_id
    WHERE o.account_id='live' AND o.symbol='AAPL' AND o.origin='protective'`).get().n, 1)
  await page.goto(frontend, { waitUntil: 'domcontentloaded' })
  await page.locator('[data-frame="1m"]').click()
  await checkTable(oneMinute)
  await frame(-8,37)
  const initial = await screenshot('desktop-chart',oneMinute,
    ['single-buy','single-sell','stacked-buys','stacked-sells','mixed-stacks'])
  checks.push('Actual chart pixels show one chevron per fill, mirrored V-shaped wings on both sides of a center shaft, neutral gray ink, and a wick-to-tip gap. Single buy corresponds to ten shares.')

  const noPointer = await frozenChart()
  const box = await chart.boundingBox()
  const cursor = initial[0]
  // An empty point at the candle's time activates the crosshair without
  // bringing the entire candle series above the SMA through native hover hit-testing.
  await page.mouse.move(box.x + cursor.x, box.y + cursor.low + 65)
  await page.waitForFunction(time =>
    document.querySelector('.market-column').__vueParentComponent.props.market.hoveredCandle?.time === time, cursor.time)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const hovered = await frozenChart()
  if (!noPointer.equals(hovered)) {
    await writeFile(resolve(output, 'capture-pointer-away.png'), noPointer)
    await writeFile(resolve(output, 'capture-pointer-over.png'), hovered)
  }
  assert(noPointer.equals(hovered), 'Moving the crosshair onto a candle changed the frozen chart pixels')
  await screenshot('frozen-chart', oneMinute, undefined, hovered)
  checks.push('The actual frozen chart PNG used by the desk captured every execution stack. Moving the crosshair onto a candle did not change the frozen PNG.')

  await frame(2,25)
  const zoomed = await screenshot('zoomed-chart',oneMinute)
  await frame(4,27)
  const panned = await screenshot('panned-chart',oneMinute)
  assert(Math.abs((initial[4].x - initial[0].x) - (zoomed[4].x - zoomed[0].x)) > 20)
  assert(Math.abs(zoomed[2].x - panned[2].x) > 12)
  checks.push('Changing the visible logical range zoomed then panned the real chart; chevron and shaft pixels remained attached to independently measured candle wicks.')
  await page.locator('[data-frame="5m"]').click()
  await checkTable(fiveMinutes)
  await frame(-4,10)
  await screenshot('five-minute-regrouping',fiveMinutes)
  await page.locator('[data-frame="1m"]').click()
  await checkTable(oneMinute)

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-frame="1m"]').click()
  await checkTable(oneMinute)
  const msft = ledger('live','MSFT')
  assert.equal(msft.length,1)
  await selectTicker('MSFT')
  await checkTable(msft)
  await selectTicker('AAPL')
  await checkTable(oneMinute)
  checks.push('Reload and MSFT → AAPL selection restored each symbol’s exact execution counts. Five-minute candles regrouped both sides independently.')

  await page.setViewportSize({ width: 390, height: 844 })
  await frame(3,20)
  await screenshot('mobile-chart',oneMinute)
  await page.screenshot({ path: resolve(output,'mobile-dashboard.png') })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.locator('#mode').selectOption('replay')
  await page.locator('#replay-symbol').selectOption('AAPL')
  await button('Load / restart replay').click()
  await page.locator('#replay-status').filter({ hasText: /^0 \/ / }).waitFor()
  await checkTable([])
  await button('Next observation').click()
  await page.locator('#replay-status').filter({ hasText: /^1 \/ / }).waitFor()
  await checkTable([])
  const account = await page.locator('.market-column').evaluate(el => el.__vueParentComponent.props.market.paperAccount)
  assert(account.startsWith('replay-'))
  const submitted = await page.request.post(frontend + '/api/paper/actions', { data: {
    account_id: account, request_id: 'marker-replay-buy', action: 'buy', symbol:'AAPL', quantity:1 } })
  assert.equal(submitted.status(),200)
  assert.equal((await submitted.json()).result.status,'pending')
  assert.deepEqual(ledger(account,'AAPL'),[])
  await checkTable([])
  await button('Next observation').click()
  await page.locator('#replay-status').filter({ hasText: /^2 \/ / }).waitFor()
  const replayFills = ledger(account,'AAPL')
  assert.equal(replayFills.length,1)
  await checkTable(replayFills)
  assert.deepEqual(ledger('live','AAPL'),oneMinute)
  checks.push('Replay initially exposed no live or future fills. The replay purchase first appeared after Next delivered its own fill receipt.')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ checks, views, live: oneMinute, fiveMinutes, msft, replayFills }))
} catch (error) {
  await page.screenshot({ path: resolve(output,'failure.png'), fullPage: true }).catch(() => {})
  throw error
} finally {
  db.close()
  await browser.close()
}
