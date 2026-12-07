import { candleCount, hoverCandle, hoverValues, market } from './chart-browser.mjs'
// UI driver for ui_smoke.py. It is run only after Playwright use is approved.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline/promises'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'

const require = createRequire(new URL('../frontend/package.json', import.meta.url))
const { chromium } = require('playwright-core')
const output = resolve(process.argv[2] || '/tmp/arbitrade-ui-results')
const live = process.argv[3] === 'live'
await mkdir(output, { recursive: true })
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
async function request(action) {
  process.stdout.write(JSON.stringify({ action }) + '\n')
  const reply = await lines.next()
  assert(!reply.done, 'Test coordinator disconnected')
  return JSON.parse(reply.value)
}
async function until(check, description, timeout = 10000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`Timed out: ${description}`)
}
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true })
const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: 'UTC' })
const page = await context.newPage()
const errors = []
const checks = []
const frames = ['1m', '5m', '15m', '30m', '1h', '1d', '1w']
const sockets = new Set()
page.on('pageerror', (error) => errors.push(error.message))
page.on('websocket', (socket) => {
  // Vite also opens a development/HMR socket; count only chart transport.
  if (new URL(socket.url()).pathname !== '/api/live') return
  sockets.add(socket)
  socket.on('close', () => sockets.delete(socket))
})
const eastern = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' })
const usd = value => value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })
async function checkStructureToggle() {
  const label = 'Smart Money Concepts'
  const structure = page.getByRole('button', { name: label, exact: true })
  const settings = page.getByText('Overlays and recent signals', { exact: true })
  for (const pressed of [false, true]) {
    assert.equal(await structure.getAttribute('aria-pressed'), String(pressed))
    assert.equal(await structure.innerText(), label)
    assert(await structure.evaluate(button => {
      const text = document.createRange()
      text.selectNodeContents(button)
      const label = text.getBoundingClientRect()
      const control = button.getBoundingClientRect()
      return Math.abs(label.x + label.width / 2 - control.x - control.width / 2) < 1
    }), 'The Smart Money Concepts label is centered')
    await settings.waitFor({ state: pressed ? 'visible' : 'hidden' })
    await structure.click()
  }
}
async function checkShadingIcon(button, mobile = false) {
  const icon = button.locator('svg')
  await icon.waitFor({ state: 'visible' })
  const fibonacci = page.getByRole('button', { name: 'Fibonacci Retracement', exact: true }).locator('svg')
  const { width, height } = await fibonacci.boundingBox()
  const shading = await icon.boundingBox()
  assert.deepEqual([shading.width, shading.height], [width, height])
  assert.equal(await icon.evaluate(svg => getComputedStyle(svg).stroke), 'rgb(0, 0, 0)')
  if (mobile) assert.equal(await icon.evaluate(svg => getComputedStyle(svg).backgroundColor), 'rgb(205, 222, 213)')
}
async function compare(snapshot, index = snapshot.candles.length - 1) {
  const candle = snapshot.candles[index]
  const completion = snapshot.coverage[index]
  assert(candle, 'Expected a candle from stored observations')
  await until(async () => await candleCount(page) === snapshot.candles.length, 'matching number of chart candles')
  const card = await hoverCandle(page, candle.timestamp)
  const expected = {
    Open: usd(candle.open), High: usd(candle.high), Low: usd(candle.low), Close: usd(candle.close),
  }
  if (candle.volume != null) {
    const label = completion.volume_provenance === 'yahoo_quote_counter' ? 'Observed volume' : 'Volume'
    expected[label] = candle.volume.toLocaleString('en-US')
  }
  await until(async () => JSON.stringify(await hoverValues(card)) === JSON.stringify(expected), 'hover values equal stored backend candle')
  assert.equal(await card.locator('strong').innerText(), eastern.format(new Date(candle.timestamp)) + ' ET')
  const shown = await market(page).evaluate(el => el.__vueParentComponent.props.market.hoveredCandle?.time)
  assert.equal(shown, Date.parse(candle.timestamp) / 1000)
  assert.equal(await page.locator('#timeframe [aria-pressed=true]').getAttribute('data-frame'), snapshot.interval)
  await page.getByRole('heading', { name: `AAPL · ${snapshot.interval} candles`, exact: true }).waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
}
async function fillsViewport() {
  await until(() => page.locator('.chart').evaluate(chart =>
    Math.abs(chart.getBoundingClientRect().bottom - innerHeight) <= 1 &&
    document.documentElement.scrollHeight <= innerHeight + 1), 'chart reaches the viewport bottom')
}
async function checkTimeframes() {
  const buttons = page.getByRole('group', { name: 'Candle timeframe' }).getByRole('button')
  assert.deepEqual(await buttons.evaluateAll(elements => elements.map(button => button.value)), frames)
}
const desktopShades = { premarket: '251,247,233,255', after_hours: '251,245,226,255' }
const mobileShades = { premarket: '243,233,201,255', after_hours: '238,219,168,255' }
async function shadedPanes(snapshot, expected, colors = desktopShades) {
  const rows = snapshot.coverage.map(row => [Date.parse(row.timestamp) / 1000, row.session_phase ?? 'regular'])
  await until(async () => {
    const panes = await page.locator('.chart').evaluate((el, { rows, colors }) => {
      const { scale, size } = el.closest('.market-column').__vueParentComponent.props.market.drawingAxes()
      const xs = rows.map(([time]) => scale.timeToCoordinate(time))
      if (xs.some(x => x == null || x < 0 || x >= size.width)) return null
      const samples = rows.flatMap(([, phase], index) => {
        const next = rows[index + 1]?.[1]
        const center = [xs[index], colors[phase]]
        if (!colors[phase] || !colors[next]) return [center]
        return [center, [(xs[index] + xs[index + 1]) / 2, phase === next ? colors[phase] : undefined]]
      })
      return [...el.querySelectorAll('canvas')].filter(canvas => Math.abs(canvas.clientWidth - size.width) <= 1)
        .map(canvas => {
          return samples.map(([x, shade]) => {
            const color = canvas.getContext('2d').getImageData(Math.floor(x * canvas.width / size.width),
              Math.floor(canvas.height / canvas.clientHeight * 26), 1, 1).data.join(',')
            return { shade, color: Object.values(colors).includes(color) ? color : undefined }
          })
        })
    }, { rows, colors })
    return panes?.length && panes[0].every(({ shade }, index) => {
      const painted = panes.map(pane => pane[index].color).filter(Boolean)
      return painted.length === (shade ? expected : 0) && painted.every(color => color === shade)
    })
  }, `shading behind every extended-hours candle on ${expected} panes, with a clear seam and regular hours`)
}
async function foregroundPixels() {
  return page.locator('.chart').evaluate(el => {
    const m = el.closest('.market-column').__vueParentComponent.props.market
    const { prices, scale, size } = m.drawingAxes()
    const canvas = [...el.querySelectorAll('canvas')]
      .find(canvas => Math.abs(canvas.clientWidth - size.width) <= 1 && canvas.clientHeight === size.height)
    const ratioX = canvas.width / canvas.clientWidth
    const ratioY = canvas.height / canvas.clientHeight
    const time = m.candles.find(candle => m.coverage[candle.time]?.session_phase === 'after_hours').time
    const x = Math.round(scale.timeToCoordinate(time) * ratioX)
    const y = Math.round(prices.priceToCoordinate(m.latest.close) * ratioY)
    const ctx = canvas.getContext('2d')
    function positions(pixels, color) {
      const result = []
      for (let i = 0; i < pixels.length; i += 4) {
        if (color.every((value, index) => pixels[i + index] === value)) result.push(i / 4)
      }
      return result
    }
    const grid = positions(ctx.getImageData(x, 0, 1, canvas.height).data, [227, 226, 216, 255])
    const halfBar = Math.floor(scale.options().barSpacing * ratioX / 2)
    const priceLine = positions(ctx.getImageData(x - halfBar, y, halfBar * 2, 1).data, [8, 76, 61, 255])
    return { grid, priceLine }
  })
}
async function checkDaySeparators(snapshot, separatorTime = null) {
  const times = snapshot.candles.map(row => Date.parse(row.timestamp) / 1000)
  const boundary = separatorTime === null ? null : Date.parse(separatorTime) / 1000
  await page.mouse.move(0, 0)
  await until(() => page.locator('.chart').evaluate((el, { times, boundary }) => {
    const { scale, size } = el.closest('.market-column').__vueParentComponent.props.market.drawingAxes()
    const visible = times.map(time => ({ time, x: scale.timeToCoordinate(time) }))
      .filter(({ x }) => x !== null && x >= 0 && x < size.width - 1)
    if (!visible.length || (boundary !== null && !visible.some(({ time }) => time === boundary))) return false
    const panes = [...el.querySelectorAll('canvas')]
      .filter(canvas => Math.abs(canvas.clientWidth - size.width) <= 1 && canvas.clientHeight > 30)
      .filter((canvas, index, canvases) => canvases.findIndex(other => other.parentElement === canvas.parentElement) === index)
    return panes.length === 2 && panes.every(canvas => visible.every(({ time, x }) => {
      const yPixels = Math.round(24 * canvas.height / canvas.clientHeight)
      const pixels = canvas.getContext('2d').getImageData(Math.round(x * canvas.width / canvas.clientWidth), 0, 1, yPixels).data
      let dots = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 138 && pixels[i + 1] === 151 && pixels[i + 2] === 143 && pixels[i + 3] === 255) dots++
      }
      return time === boundary ? dots >= 3 && dots < yPixels / 2 : dots === 0
    }))
  }, { times, boundary }), boundary === null ? 'day separators hidden on higher timeframes' : 'dotted Eastern day boundary at the first candle on both panes')
}
const firstNewDay = '2026-11-10T14:28:00Z'
try {
  await page.goto(process.argv[4] || 'http://127.0.0.1:5173', { waitUntil: 'networkidle' })
  await checkTimeframes()
  assert.equal(await page.locator('#timeframe [aria-pressed=true]').getAttribute('data-frame'), '1d')
  await page.locator('[data-frame="1m"]').click()
  await fillsViewport()
  assert.equal(await page.locator('.market-column').locator('.history-navigation, .feed-strip, .feed-details').count(), 0)
  assert.equal(await page.getByRole('button', { name: /^(Previous day|Latest candles)$/ }).count(), 0)
  assert.equal(await page.getByText('Go to date', { exact: false }).count(), 0)
  await page.getByRole('tab', { name: 'Indicators', exact: true }).click()
  const feed = page.locator('.rail-pane:not([inert]) > .feed-details:last-child')
  await feed.locator('summary').click()
  await page.getByRole('button', { name: 'Check connection', exact: true }).click()
  await page.getByText('Backend connected:', { exact: false }).waitFor()
  await fillsViewport()
  checks.push('Removed chart controls and feed strip; Feed details is last in Indicators and Check connection works without resizing the chart')
  if (!live) {
    await page.getByText('Waiting for stored or live observations', { exact: false }).waitFor()
  } else {
    await until(async () => await candleCount(page) > 0, 'live candles received', 45000)
  }
  let snapshots = await request('seed')
  await compare(snapshots['1m'])
  if (!live) {
    assert(snapshots['1m'].coverage.some(status =>
      Date.parse(status.timestamp) === Date.parse('2026-11-06T21:01:00Z') && status.session_phase === 'after_hours'))
    assert(snapshots['1m'].coverage.some(status =>
      Date.parse(status.timestamp) === Date.parse('2026-11-10T14:29:00Z') && status.session_phase === 'premarket'))
    assert(snapshots['1d'].coverage.every(row => !row.session_phase))
    await page.getByRole('tab', { name: 'Indicators', exact: true }).click()
    await checkStructureToggle()
    await page.getByRole('tab', { name: 'Drawing Tools', exact: true }).click()
    const shading = page.getByRole('button', { name: 'Extended Hours Shading', exact: true })
    await checkShadingIcon(shading)
    assert.equal(await shading.getAttribute('aria-pressed'), 'false')
    await shadedPanes(snapshots['1m'], 0)
    await checkDaySeparators(snapshots['1m'], firstNewDay)
    const foreground = await foregroundPixels()
    assert(foreground.grid.length > 0 && foreground.priceLine.length > 0, 'The grid and latest price line cross the band')
    await shading.click()
    assert.equal(await shading.getAttribute('aria-pressed'), 'true')
    await shadedPanes(snapshots['1m'], 2)
    assert.deepEqual(await foregroundPixels(), foreground, 'The shading leaves grid and price-line pixels unchanged')
    await checkDaySeparators(snapshots['1m'], firstNewDay)
    await market(page).evaluate(el => el.__vueParentComponent.props.market.drawingAxes().scale
      .setVisibleLogicalRange({ from: -3, to: 11 }))
    await shadedPanes(snapshots['1m'], 2)
    await checkDaySeparators(snapshots['1m'], firstNewDay)
    const sessionLabels = await market(page).evaluate(async el => {
      const { scale } = el.__vueParentComponent.props.market.drawingAxes()
      const labels = new Map()
      const context = CanvasRenderingContext2D.prototype
      const original = context.fillText
      context.fillText = function (label, ...args) {
        if (this.fillStyle === '#796b4b') labels.set(label, this.font)
        return original.call(this, label, ...args)
      }
      try {
        scale.setVisibleLogicalRange({ from: 1, to: 6 })
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      } finally {
        context.fillText = original
      }
      return [...labels.entries()].sort()
    })
    assert.deepEqual(sessionLabels.map(([label]) => label), ['Post', 'Pre'])
    assert(sessionLabels.every(([, font]) => /^(?:400 )?10px system-ui$/.test(font)))
    const priorX = await market(page).evaluate(async (el, boundary) => {
      const m = el.__vueParentComponent.props.market
      const index = m.candles.findIndex(candle => candle.time === boundary)
      const { scale } = m.drawingAxes()
      scale.setVisibleLogicalRange({ from: index, to: index + 5 })
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      return scale.logicalToCoordinate(index - 1)
    }, Date.parse(firstNewDay) / 1000)
    assert(priorX < 0, 'The prior day is offscreen')
    await checkDaySeparators(snapshots['1m'], firstNewDay)
    await market(page).evaluate(el => el.__vueParentComponent.props.market.drawingAxes().scale.fitContent())
    const afterHours = await hoverCandle(page, '2026-11-06T21:01:00Z')
    assert.equal(await afterHours.getByText('After hours', { exact: true }).count(), 1)
    assert.equal((await hoverValues(afterHours)).Close, usd(150))
    await page.screenshot({ path: resolve(output, 'extended-hours-shading.png'), fullPage: true })
    await shading.click()
    await shadedPanes(snapshots['1m'], 0)
    await page.getByRole('tab', { name: 'Indicators', exact: true }).click()
    checks.push('Both panes show the lighter bands. Price and grid lines stay visible. Wide bands keep the same regular-weight Pre and Post labels.')
    checks.push('Desktop dots track the first Eastern candle on price and volume with shading on or off and the previous day offscreen. UTC midnight adds no separator.')
    const recovery = await context.newPage()
    const attempts = { voice: 0, replay: 0 }
    try {
      for (const [kind, path] of [['voice', '/api/voice/decisions'], ['replay', '/api/replay/selections']]) {
        await recovery.route('**' + path, async route => {
          if (++attempts[kind] === 1) await route.fulfill({ status: 503, json: { detail: 'Temporary test outage' } })
          else await route.continue()
        })
      }
      await recovery.goto(process.argv[4] || 'http://127.0.0.1:5173')
      await until(async () => attempts.voice === 1 && attempts.replay === 1, 'initial simulated outages')
      await recovery.selectOption('#mode', 'replay')
      await until(async () => attempts.voice >= 2 && attempts.replay >= 2, 'saved lists automatically retry', 15000)
      await until(async () => (await recovery.locator('#replay-start').inputValue()).length > 0, 'saved replay range recovers')
      const nextReceipt = recovery.getByRole('button', { name: 'Next observation', exact: true })
      await until(async () => await nextReceipt.isEnabled(), 'replay connects after saved range recovers')
      await nextReceipt.click()
      await until(async () => (await recovery.locator('#replay-status').textContent()).startsWith('1 /'), 'replay advances one stored receipt')
      await recovery.getByRole('tab', { name: 'AI', exact: true }).click()
      await until(async () => await recovery.getByText('Cannot load saved decisions', { exact: true }).count() === 0, 'voice outage error clears')
      await recovery.screenshot({ path: resolve(output, 'saved-list-recovery.png'), fullPage: true })
      checks.push('Initial voice/replay HTTP 503 retries without reload; voice error clears, replay range loads and Next advances a stored receipt')
    } finally {
      await recovery.close()
    }
  }
  await page.getByText(live ? 'Source: Yahoo Finance' : 'Source: CONSTRUCTED replay', { exact: false }).waitFor()
  checks.push(live ? 'Actual Yahoo stored quote/time/OHLCV equals visible hover card' : 'Labeled constructed input; exact OHLCV and Eastern hover timestamp')
  const initialCount = await candleCount(page)
  await page.screenshot({ path: resolve(output, 'initial.png'), fullPage: true })
  if (!live) {
    snapshots = await request('same')
    await compare(snapshots['1m'])
    assert.equal(await candleCount(page), initialCount)
    await page.screenshot({ path: resolve(output, 'same-minute.png'), fullPage: true })
    checks.push('Same-minute close and volume replaced without a duplicate candle')
    snapshots = await request('rollover')
    await compare(snapshots['1m'])
    assert.equal(await candleCount(page), initialCount + 1)
    await page.screenshot({ path: resolve(output, 'rollover-forming.png'), fullPage: true })
    await compare(snapshots['1m'], snapshots['1m'].candles.length - 2)
    await page.screenshot({ path: resolve(output, 'prior-minute-ended.png'), fullPage: true })
    checks.push('Next minute adds a candle; preceding minute remains available for hover')
  }
  for (const interval of [...frames.slice(1), frames[0]]) {
    await page.locator('[data-frame="' + interval + '"]').click()
    await compare(snapshots[interval])
    if (!live && (interval === '1d' || interval === '1w')) await checkDaySeparators(snapshots[interval])
    await page.screenshot({ path: resolve(output, `timeframe-${interval}.png`), fullPage: true })
  }
  checks.push('All timeframe selectors load matching backend history; daily included')
  const status = page.locator('#transport-status')
  await until(async () => /Source age: \d+ seconds/.test(await status.textContent()), 'source age shown')
  const firstAge = (await status.textContent()).match(/Source age: (\d+)/)[1]
  await until(async () => (await status.textContent()).match(/Source age: (\d+)/)?.[1] !== firstAge, 'source age advances')
  await request('disconnect')
  await until(async () => /Chart: Connected to FastAPI.*Feed: disconnected/.test(await status.textContent()), 'upstream loss shown with connected chart transport')
  await until(() => sockets.size === 1, 'one surviving chart WebSocket')
  checks.push('Source age advances; disconnected upstream displayed while chart WebSocket remains open')
  const canvas = page.locator('.chart canvas').first()
  await canvas.waitFor({ state: 'visible' })
  const box = await canvas.boundingBox()
  assert(box.width > 200 && box.height > 50, 'Rendered chart canvas has useful dimensions')
  await page.screenshot({ path: resolve(output, 'disconnected-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'Chart' }).click()
  await checkTimeframes()
  await page.getByRole('button', { name: 'W', exact: true }).click()
  await compare(snapshots['1w'])
  await page.getByRole('button', { name: '1m', exact: true }).click()
  checks.push('Desktop and mobile show exactly seven timeframe buttons, and mobile can select the final weekly option')
  await page.evaluate(() => window.scrollTo(0, 0))
  await until(() => page.evaluate(() => {
    const actions = document.querySelector('.mobile-chart-actions').getBoundingClientRect()
    const nav = document.querySelector('.mobile-nav').getBoundingClientRect()
    return actions.bottom <= nav.top && nav.bottom === innerHeight
  }), 'chart actions fit above mobile navigation')
  await compare(snapshots['1m'])
  if (!live) {
    await checkDaySeparators(snapshots['1m'], firstNewDay)
    await shadedPanes(snapshots['1m'], 0, mobileShades)
    await page.getByRole('button', { name: 'Indicators', exact: true }).click()
    await checkStructureToggle()
    await page.getByRole('button', { name: 'Close chart tools', exact: true }).click()
    await page.getByRole('button', { name: 'Draw', exact: true }).click()
    const shading = page.getByRole('button', { name: 'Extended Hours Shading', exact: true })
    await checkShadingIcon(shading, true)
    await shading.click()
    await page.getByRole('button', { name: 'Close chart tools', exact: true }).click()
    await shadedPanes(snapshots['1m'], 2, mobileShades)
    await checkDaySeparators(snapshots['1m'], firstNewDay)
    checks.push('The mobile Draw sheet enables stronger, distinct Pre and Post shades on price and volume, with a clear seam and regular hours')
    checks.push('Mobile price and volume show the same dotted Eastern day boundary with shading on or off')
    checks.push('Desktop and mobile show the black shading icon and center the Smart Money Concepts label in both toggle states')
  }
  const mobileChart = await page.locator('.chart').boundingBox()
  assert(mobileChart.x >= 0 && mobileChart.x + mobileChart.width <= 391)
  await page.screenshot({ path: resolve(output, 'mobile.png'), fullPage: true })
  assert.deepEqual(errors, [], 'No uncaught browser JavaScript errors')
  checks.push('Desktop chart fills the viewport and mobile actions fit above navigation; screenshots saved; no uncaught browser errors')
  process.stdout.write(JSON.stringify({ action: 'done', checks }) + '\n')
} catch (error) {
  if (live && checks.length > 0 && errors.length === 0 && await candleCount(page) === 0) {
    await page.screenshot({ path: resolve(output, 'pending-live.png'), fullPage: true })
    process.stdout.write(JSON.stringify({ action: 'pending', checks, reason: 'No in-session candle received within the live browser deadline' }) + '\n')
  } else {
    await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true }).catch(() => {})
    process.stdout.write(JSON.stringify({ action: 'failed', checks, reason: error.message }) + '\n')
    console.error(error.stack)
    process.exitCode = 1
  }
} finally {
  await context.close()
  await browser.close()
  process.stdin.destroy()
}
