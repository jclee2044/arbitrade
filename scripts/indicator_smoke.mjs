import { candleCount, market, pinCandle } from './chart-browser.mjs'
import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { resolve } from 'node:path'
const output = process.argv[2]
const fixture = JSON.parse(process.argv[3])
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1400, height: 1200 } })
const errors = [], checks = []
const palettes = {
  SMA: ['#647ccc', '#5875d6', '#4c6edc', '#3a60d0', '#365bc8', '#2846a8'],
  EMA: ['#b47d26', '#af7419', '#ab6d0e', '#a56400', '#985a00', '#8a4f00'],
}
await page.addInitScript(colors => {
  const palette = new Set(colors)
  const stroke = CanvasRenderingContext2D.prototype.stroke
  window.averageStrokes = {}
  CanvasRenderingContext2D.prototype.stroke = function (...args) {
    if (palette.has(this.strokeStyle)) {
      window.averageStrokes[this.strokeStyle] = { width: this.lineWidth, dashed: this.getLineDash().length > 0 }
    }
    return stroke.apply(this, args)
  }
}, Object.values(palettes).flat())
let latest
page.on('pageerror', (error) => errors.push(error.message))
page.on('websocket', (socket) => {
  if (new URL(socket.url()).pathname !== '/api/replay') return
  socket.on('framereceived', ({ payload }) => {
    const message = JSON.parse(payload.toString())
    if (message.type === 'snapshot') latest = message
  })
})
async function until(test) {
  for (let i = 0; i < 100; i++) {
    if (await test()) return
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error('Timed out waiting for named indicator UI')
}
const legend = page.locator('.overlay-legend')
async function expectSwatch(name, color, width, dashed) {
  const key = legend.getByText(name, { exact: true })
  await key.waitFor()
  const swatch = await key.evaluate(el => {
    const line = getComputedStyle(el, '::before')
    const angle = new DOMMatrixReadOnly(line.transform === 'none' ? undefined : line.transform)
    return { color: el.style.getPropertyValue('--line'), width: parseFloat(line.height),
      dashed: line.backgroundImage.startsWith('repeating-linear-gradient'), rising: angle.a > 0 && angle.b < 0 }
  })
  assert.deepEqual(swatch, { color, width, dashed, rising: true })
}
async function expectValue(name, value) {
  await legend.getByText(name, { exact: true }).waitFor()
  await until(() => market(page).evaluate((el, { name, value }) => {
    const item = el.__vueParentComponent.props.market.chartStudies.find(study => study.name === name)
    return item && (value === null ? item.value == null : Math.abs(item.value - value) < 1e-6)
  }, { name, value }))
}
async function add(type, name, window) {
  const response = await page.request.post('http://127.0.0.1:15173/api/indicators', { data: { type, name, settings: { window } } })
  assert(response.ok(), await response.text())
}
try {
  await page.goto('http://127.0.0.1:15173', { waitUntil: 'networkidle' })
  await page.locator('[data-frame="1m"]').click()
  await page.getByRole('tab', {name:'Indicators', exact:true}).click()
  await page.setViewportSize({ width: 1280, height: 640 })
  const rail = page.locator('.study-rail')
  const heading = rail.locator('.rail-heading')
  const controls = rail.locator('#rail-content')
  await controls.evaluate(el => { el.scrollTop = 0 })
  const headingY = (await heading.boundingBox()).y
  const pageY = await page.evaluate(() => window.scrollY)
  await heading.hover()
  await page.mouse.wheel(0, 300)
  await until(() => controls.evaluate(el => el.scrollTop > 0))
  assert.equal((await heading.boundingBox()).y, headingY)
  await controls.evaluate(el => { el.scrollTop = el.scrollHeight })
  await rail.hover()
  await page.mouse.wheel(0, 500)
  await page.waitForTimeout(200)
  assert.equal(await page.evaluate(() => window.scrollY), pageY)
  assert.equal((await heading.boundingBox()).y, headingY)
  checks.push('Wheel over the menu scrolls its content, keeps tabs stationary and contains scrolling at the bottom')
  await page.setViewportSize({ width: 1400, height: 1200 })
  const squares = page.locator('.periods')
  assert.equal(await squares.count(), 12)
  for (const group of await squares.all()) assert.deepEqual(await group.locator('button').allTextContents(), ['10','20','30','50','100','200'])
  const buttonColors = await squares.locator('button').evaluateAll(buttons => [...new Set(buttons.map(button => {
    const style = getComputedStyle(button)
    return style.color + ' on ' + style.backgroundColor
  }))])
  assert.deepEqual(buttonColors, ['rgb(8, 76, 61) on rgb(220, 247, 235)'])
  const ema10 = page.getByRole('button',{name:'EMA 10 · 1m',exact:true})
  await ema10.click()
  await until(async () => await ema10.getAttribute('aria-pressed') === 'true' && await page.locator('.overlay-legend .dashed').filter({hasText:'EMA 10'}).count() === 1)
  await page.locator('.feed-details summary').click()
  await page.getByText('Feed: disabled', { exact: false }).waitFor()
  const catalog = await (await page.request.get('http://127.0.0.1:15173/api/indicators/types')).json()
  assert.deepEqual(catalog.map((type) => type.type), ['sma', 'price_range', 'ema'])
  assert.equal(catalog[1].settings.window.minimum, 1)
  assert.equal(catalog[1].units, 'price difference')
  await add('price_range', 'Range 2', 2)
  await add('price_range', 'Range 3', 3)
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('[data-frame="1m"]').click()
  await page.getByRole('tab', {name:'Indicators', exact:true}).click()
  await until(async () => await ema10.getAttribute('aria-pressed') === 'true')
  checks.push('All twelve six-period rows render and the dashed EMA 10 overlay persists after reload')
  await pinCandle(page, '2026-11-10T15:02:00Z')
  await expectValue('Range 2', 5)
  await expectValue('Range 3', 6)
  checks.push('After reload the chart plots API-created Range 2 and Range 3 with values 5 and 6 on the third candle')
  const before = await (await page.request.get('http://127.0.0.1:15173/api/indicators')).json()
  const invalid = await page.request.post('http://127.0.0.1:15173/api/indicators', {
    data: { name: 'Server zero', type: 'price_range', settings: { window: 0 } },
  })
  assert.equal(invalid.status(), 422)
  assert.match((await invalid.json()).detail, /positive whole number/)
  assert.deepEqual(await (await page.request.get('http://127.0.0.1:15173/api/indicators')).json(), before)
  checks.push('HTTP rejects a zero window with the expected error and preserves existing settings')
  await add('sma', 'SMA 2', 2)
  await add('ema', 'EMA 2', 2)
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('[data-frame="1m"]').click()
  await pinCandle(page, '2026-11-10T15:02:00Z')
  await expectValue('SMA 2', 14)
  await expectValue('EMA 2', 13.166667)
  assert.equal(await page.getByRole('alert').count(), 0)
  await expectSwatch('SMA 2', palettes.SMA[0], 0.5, false)
  await expectSwatch('EMA 2', palettes.EMA[0], 0.5, true)
  for (const [kind, palette] of Object.entries(palettes)) {
    for (const group of await page.locator('.periods[aria-label^="' + kind + ' "]').all()) {
      const colors = await group.locator('button').evaluateAll(buttons =>
        buttons.map(button => button.style.getPropertyValue('--line')))
      assert.deepEqual(colors, palette)
    }
  }
  await until(() => page.evaluate(colors => colors.every(color => averageStrokes[color]?.width === 0.5),
    [palettes.EMA[0], palettes.SMA[0]]))
  checks.push('Custom SMA and EMA use the thin royal blue and amber canvas strokes, and all preset rows use the matching shades')
  checks.push('API-created SMA 2 equals 14 on the third candle')
  // HTTP aligns warm-up gaps and values independently for each configuration.
  const params = new URLSearchParams({ source: 'observations', include_status: 'true', as_of: fixture.end })
  const history = await (await page.request.get(`http://127.0.0.1:15173/api/history?${params}`)).json()
  const values = Object.fromEntries(history.indicators.map((item) => [item.name, item.rows.map((row) => row.value)]))
  assert.deepEqual(values, { 'Range 2': [null, 6, 5], 'Range 3': [null, null, 6], 'SMA 2': [null, 13.5, 14], 'EMA 2': [null, 13.5, 13.5 + (13-13.5)*2/3] })
  await pinCandle(page, '2026-11-10T15:00:00Z')
  await expectValue('Range 2', null)
  await expectValue('Range 3', null)
  await pinCandle(page, '2026-11-10T15:02:00Z')
  await expectValue('Range 2', 5)
  await page.locator('.chart').screenshot({ path: resolve(output, 'range-lines.png') })
  await page.screenshot({ path: resolve(output, 'saved-indicators-desktop.png'), fullPage: true })
  // Replay must use exactly the visible observation prefix for all named types.
  await page.locator('#mode').selectOption('replay')
  await until(() => latest?.replay.position === 0)
  await page.locator('#replay-start').fill(fixture.start)
  await page.locator('#replay-end').fill(fixture.end)
  latest = null
  await page.getByRole('button', { name: 'Load / restart replay', exact: true }).click()
  await until(() => latest?.replay.position === 0)
  for (let position = 1; position <= 6; position++) {
    await page.getByRole('button', { name: 'Next observation', exact: true }).click()
    await until(() => latest?.replay.position === position)
    if (position % 2 === 1) {
      assert(latest.indicators.every((item) => item.rows.at(-1).value === null), 'Forming candle must have a gap')
    }
  }
  await expectValue('Range 2', 5)
  await expectValue('Range 3', 6)
  assert.deepEqual(Object.fromEntries(latest.indicators.map((item) => [item.name, item.rows.map((row) => row.value)])), values)
  checks.push('All named indicators use replay-visible completed candles; forming gaps and final batch/replay values agree')
  const position = latest.replay.position
  await page.locator('[data-frame="5m"]').click()
  await until(() => latest?.interval === '5m' && latest.indicators.length === 0)
  await until(async () => await legend.getByText('Range 2', { exact: true }).count() === 0)
  const empty = await (await page.request.get('http://127.0.0.1:15173/api/indicators?symbol=AAPL&timeframe=5m')).json()
  assert.deepEqual(empty, [])
  await page.locator('[data-frame="1m"]').click()
  await until(() => latest?.interval === '1m' && latest?.replay.position === 0)
  assert.equal(latest.indicators.length, 4)
  assert(latest.presets.some(item => item.id === '1m-ema-10'))
  await page.getByRole('button', { name: 'Play replay', exact: true }).click()
  await until(() => latest?.replay.done)
  await expectValue('Range 3', 6)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: resolve(output, 'saved-indicators-mobile.png'), fullPage: true })
  const box = await page.locator('.chart').boundingBox()
  assert(box.x >= 0 && box.x+box.width <= 391)
  await page.getByRole('button', { name: 'Indicators', exact: true }).click()
  const feed = page.locator('.feed-details')
  if (await feed.getAttribute('open') === null) await feed.locator('summary').click()
  await feed.getByText('Source: Replay · CONSTRUCTED test_data=true', { exact: false }).waitFor()
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.locator('#replay-symbol').selectOption('MSFT')
  latest = null
  await page.getByRole('button', { name: 'Load / restart replay', exact: true }).click()
  await until(() => latest?.symbol === 'MSFT' && latest.replay.position === 0)
  await page.getByRole('tab', { name: 'Indicators', exact: true }).click()
  const section = page.locator('.market-structure')
  const smc = section.getByRole('button', { name: 'Smart Money Concepts', exact: true })
  assert.equal(await smc.getAttribute('aria-pressed'), 'false')
  await smc.click()
  assert.equal(await smc.getAttribute('aria-pressed'), 'true')
  await section.locator('summary').click()
  const bos = section.getByRole('button', { name: 'Break of Structure (BOS)', exact: true })
  const choch = section.getByRole('button', { name: 'Change of Character (CHoCH)', exact: true })
  const swings = section.getByRole('button', { name: 'Swing points', exact: true })
  assert.equal(await bos.getAttribute('aria-pressed'), 'true')
  assert.equal(await choch.getAttribute('aria-pressed'), 'true')
  assert.equal(await swings.getAttribute('aria-pressed'), 'true')
  const signals = section.locator('.structure-events li strong')
  const marks = page.locator('.market-structure-layer [data-structure]')
  const points = page.locator('.market-structure-layer [data-swing]')
  const expectedSwings = [
    { receipt: 15, minute: 2, label: 'H', side: 'high', price: 14 },
    { receipt: 21, minute: 4, label: 'L', side: 'low', price: 7 },
    { receipt: 33, minute: 8, label: 'HH', side: 'high', price: 18 },
    { receipt: 39, minute: 10, label: 'HL', side: 'low', price: 8 },
    { receipt: 45, minute: 12, label: 'HH', side: 'high', price: 20 },
  ]
  const advance = page.getByRole('button', { name: 'Next observation', exact: true })
  for (let receipt = 1; receipt <= 48; receipt++) {
    await advance.click()
    await until(() => latest?.replay.position === receipt)
    const expected = receipt < 24 ? [] : receipt < 39 ? ['Bullish BOS']
      : receipt < 45 ? ['Bullish BOS', 'Bullish BOS'] : ['Bearish CHoCH', 'Bullish BOS', 'Bullish BOS']
    await until(async () => JSON.stringify(await signals.allTextContents()) === JSON.stringify(expected))
    const labels = expectedSwings.filter(point => point.receipt <= receipt).map(point => point.label)
    await until(async () => JSON.stringify(await points.allTextContents()) === JSON.stringify(labels))
  }
  assert.deepEqual(await marks.locator('text').allTextContents(), ['BOS', 'BOS', 'CHoCH'])
  assert.equal(await marks.last().locator('line').getAttribute('stroke-dasharray'), '4 3')
  const centered = await marks.evaluateAll(groups => groups.every(group => {
    const line = group.querySelector('line')
    const label = group.querySelector('text')
    const midpoint = (Number(line.getAttribute('x1')) + Number(line.getAttribute('x2'))) / 2
    return label.getAttribute('text-anchor') === 'middle' && Math.abs(Number(label.getAttribute('x')) - midpoint) < 0.01
  }))
  assert.equal(centered, true)
  const anchored = await points.evaluateAll((labels, expected) => {
    const { scale, prices } = document.querySelector('.market-column').__vueParentComponent.props.market.drawingAxes()
    return labels.every((node, index) => {
      const { minute, side, price } = expected[index]
      const time = Date.parse('2026-11-10T15:00:00Z') / 1000 + minute * 60
      const y = Number(node.getAttribute('y'))
      return Number(node.dataset.time) === time && node.dataset.swing === side &&
        Number(node.getAttribute('x')) === scale.timeToCoordinate(time) &&
        (side === 'high' ? prices.priceToCoordinate(price) - y >= 12 : y > prices.priceToCoordinate(price))
    })
  }, expectedSwings)
  assert.equal(anchored, true)
  const reversal = section.getByRole('button', { name: /Bearish CHoCH.*\$8\.00/ })
  await reversal.click()
  assert.equal(await reversal.getAttribute('aria-pressed'), 'true')
  assert.equal(await reversal.locator('time').getAttribute('datetime'), '2026-11-10T15:14:00.000Z')
  const capturedColors = await market(page).evaluate(async el => {
    const { image } = await el.__vueParentComponent.props.market.captureVisibleChart()
    const bitmap = new Image()
    bitmap.src = image
    await bitmap.decode()
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.naturalWidth
    canvas.height = bitmap.naturalHeight
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    const found = { bullish: false, bearish: false }
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 8 && pixels[i + 1] === 116 && pixels[i + 2] === 81) found.bullish = true
      if (pixels[i] === 163 && pixels[i + 1] === 41 && pixels[i + 2] === 74) found.bearish = true
    }
    return found
  })
  assert.deepEqual(capturedColors, { bullish: true, bearish: true })
  await page.locator('#rail-content').evaluate(el => { el.scrollTop = 0 })
  await page.screenshot({ path: resolve(output, 'market-structure.png') })
  await swings.click()
  assert.equal(await points.count(), 0)
  assert.equal(await marks.count(), 3)
  await swings.click()
  assert.equal(await points.count(), 5)
  await bos.click()
  assert.deepEqual(await marks.locator('text').allTextContents(), ['CHoCH'])
  await choch.click()
  assert.equal(await marks.count(), 0)
  await choch.click()
  assert.deepEqual(await marks.locator('text').allTextContents(), ['CHoCH'])
  await smc.click()
  assert.equal(await marks.count(), 0)
  assert.equal(await points.count(), 0)
  assert.equal(await bos.isVisible(), false)
  await smc.click()
  assert.equal(await bos.getAttribute('aria-pressed'), 'false')
  assert.deepEqual(await marks.locator('text').allTextContents(), ['CHoCH'])
  await page.locator('[data-frame="5m"]').click()
  await until(() => latest?.interval === '5m' && latest.replay.position === 0)
  assert.equal(await marks.count(), 0)
  assert.equal(await points.count(), 0)
  checks.push('Smart Money Concepts annotates five pivots only after confirmation, centers two BOS and one CHoCH labels on their lines, and keeps all three overlays individually selectable. Chart capture and timeframe reset work.')
  await page.locator('#mode').selectOption('live')
  const ticker = page.getByRole('textbox', { name: 'Ticker', exact: true })
  await ticker.fill('TSLA')
  await ticker.press('Enter')
  await page.locator('[data-frame="1m"]').click()
  await until(async () => await candleCount(page) >= 245)
  if (await smc.getAttribute('aria-pressed') === 'true') await smc.click()
  const daily = page.getByRole('button', { name: 'SMA 200 · 1D', exact: true })
  await daily.click()
  await until(async () => await daily.getAttribute('aria-pressed') === 'false')
  const overlaySamples = [
    ['SMA 200', palettes.SMA[5], 2, false], ['EMA 200', palettes.EMA[5], 2, true],
    ['SMA 50', palettes.SMA[3], 1, false], ['EMA 50', palettes.EMA[3], 1.5, true],
    ['SMA 10', palettes.SMA[0], 0.5, false],
  ]
  await page.evaluate(() => { window.averageStrokes = {} })
  for (const [name, color, width, dashed] of overlaySamples) {
    const label = name + ' · 1m'
    const preset = page.getByRole('button', { name: label, exact: true })
    await preset.click()
    await until(async () => await preset.getAttribute('aria-pressed') === 'true')
    await expectSwatch(label, color, width, dashed)
  }
  await market(page).evaluate(el => {
    const m = el.__vueParentComponent.props.market
    m.drawingAxes().scale.setVisibleLogicalRange({ from: m.candles.length - 49, to: m.candles.length + 1 })
  })
  await until(() => page.evaluate(samples => samples.every(([, color, width, dashed]) =>
    averageStrokes[color]?.width === width && averageStrokes[color]?.dashed === dashed), overlaySamples))
  assert.deepEqual(await legend.locator('.study-key').allTextContents(),
    ['SMA 10 · 1m', 'SMA 50 · 1m', 'SMA 200 · 1m', 'EMA 50 · 1m', 'EMA 200 · 1m'])
  await page.mouse.move(0, 0)
  await market(page).screenshot({ path: resolve(output, 'moving-averages-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await legend.getByText('SMA 200 · 1D', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Indicators', exact: true }).click()
  const daily50 = page.getByRole('button', { name: 'SMA 50 · 1D', exact: true })
  await daily50.click()
  const backdrop = page.getByRole('button', { name: 'Dismiss panel', exact: true })
  await backdrop.click({ position: { x: 12, y: 75 } })
  await backdrop.waitFor({ state: 'hidden' })
  await expectSwatch('SMA 50 · 1D', palettes.SMA[3], 1, false)
  await expectSwatch('SMA 200 · 1D', palettes.SMA[5], 2, false)
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const [short, long] = await legend.locator('.study-key').evaluateAll(keys => keys.map(key => {
      const label = document.createRange()
      label.selectNodeContents(key)
      const { left, right } = label.getBoundingClientRect()
      const box = key.getBoundingClientRect()
      return { left, right, swatchStart: box.left, row: box.top }
    }))
    assert.equal(short.row, long.row)
    assert(short.left - short.swatchStart >= 20 && long.left - long.swatchStart >= 20)
    assert(long.swatchStart - short.right >= 12, 'The SMA 200 swatch clears the SMA 50 label')
  }
  await legend.screenshot({ path: resolve(output, 'daily-sma-legend.png') })
  checks.push('Daily SMA 50 and SMA 200 have rising diagonal swatches and clear label spacing at 320 and 390 px')
  await page.getByRole('button', { name: 'Indicators', exact: true }).click()
  await daily50.click()
  await until(async () => await daily50.getAttribute('aria-pressed') === 'false')
  await daily.click()
  await until(async () => await daily.getAttribute('aria-pressed') === 'false')
  for (const [name, color, width, dashed] of overlaySamples.filter(([name]) => /(?:10|200)$/.test(name))) {
    const label = name + ' · 1m'
    await page.getByRole('button', { name: label, exact: true }).click()
    await expectSwatch(label, color, width, dashed)
  }
  await backdrop.click({ position: { x: 12, y: 75 } })
  await backdrop.waitFor({ state: 'hidden' })
  await market(page).evaluate(el => {
    const m = el.__vueParentComponent.props.market
    m.drawingAxes().scale.setVisibleLogicalRange({ from: m.candles.length - 33, to: m.candles.length + 1 })
  })
  await page.mouse.move(0, 0)
  await market(page).screenshot({ path: resolve(output, 'moving-averages-mobile.png') })
  checks.push('Plotted strokes and desktop and mobile swatches match, including the thinner SMA 50 and thicker SMA 200')
  assert.deepEqual(errors, [])
  checks.push('Settings scoped to symbol/timeframe, return on reopening 1m; desktop/mobile render without page errors')
  console.log(JSON.stringify({ checks, values, saved: before, replay_position: position }))
} catch (error) {
  await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true }).catch(() => {})
  throw error
} finally {
  await browser.close()
}
