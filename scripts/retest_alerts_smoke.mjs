import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const origin = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const api = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT
const out = resolve(process.argv[2])
const key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
const subscription = { endpoint: 'https://web.push.apple.com/arbitrade-retest-fixture', keys: {
  p256dh: Buffer.concat([Buffer.of(4), ...[key.x, key.y].map(value => Buffer.from(value, 'base64url'))]).toString('base64url'),
  auth: Buffer.alloc(16).toString('base64url'),
} }
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' })
page.setDefaultTimeout(8500)
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.addInitScript(sub => {
    PushManager.prototype.getSubscription = async () => null
    PushManager.prototype.subscribe = async options => {
      if (!navigator.userActivation.isActive || !options.userVisibleOnly) throw Error('Expected an explicit activation tap')
      return { toJSON: () => sub }
    }
  }, subscription)
  await page.route('**/api/instrument-name?symbol=LAES', route => route.fulfill({ json: { name: 'SEALSQ Corp' } }))
  await page.routeWebSocket('**/api/watchlist/stream?*', socket => socket.send(JSON.stringify({
    type: 'snapshot', epoch: 'retest', version: 0, status: 'ready', quotes: {},
  })))
  await page.routeWebSocket('**/api/live?*', socket => {
    const query = new URL(socket.url()).searchParams
    const candles = []
    for (let i = 0; i < 68; i++) {
      const date = new Date(Date.UTC(2026, 9, 7 + i, 14, 30))
      if ([0, 6].includes(date.getUTCDay())) continue
      const close = 2.22 + i * .016 + Math.sin(i * .68) * .12
      candles.push({ timestamp: date.toISOString(), open: close - .05 * Math.cos(i), high: close + .08,
        low: close - .09, close, volume: 850000 + Math.round(100000 * Math.sin(i)) })
    }
    candles.push({ timestamp: '2026-12-14T14:30:00Z', open: 3.22, high: 3.24, low: 3.04, close: 3.12, volume: 650000 })
    socket.send(JSON.stringify({ type: 'snapshot', symbol: query.get('symbol'), interval: '1d', candles,
      coverage: [], indicators: [], presets: [], source: 'Constructed retest example', feed: { status: 'disabled' }, has_older: false }))
  })
  await page.goto(origin + '/?chart-alert=LAES&interval=1d')
  await page.locator('.mobile-nav button[value="ai"]').tap()
  const chat = page.getByRole('region', { name: 'Desk Assistant' })
  async function ask(question) {
    await chat.getByRole('textbox').fill(question)
    const result = page.waitForResponse(r => r.url().endsWith('/api/desk-agent'))
    await chat.getByRole('button', { name: 'Send', exact: true }).tap()
    assert.equal((await result).status(), 200)
  }
  await ask('What would a LAES daily retest look like?')
  await ask('Notify me when that happens.')
  await chat.getByRole('button', { name: 'Enable retest alert' }).tap()
  await chat.getByText('Watching · LAES 1D', { exact: true }).waitFor()
  await ask('Also watch a separate LAES daily retest at $2.70–$2.80 with a $2.65 invalidation.')
  await chat.getByRole('button', { name: 'Enable retest alert' }).tap()
  await chat.getByText('Watching · LAES 1D', { exact: true }).nth(1).waitFor()
  await ask('What kinds of alerts can you do for me?')
  const help = chat.locator('.desk-chat-answer').filter({ hasText: 'Market Analysis settings' })
  await help.waitFor()
  const capabilities = await help.innerText()
  for (const part of ['device notification', 'Enable retest alert', 'chart bell', 'SMA or EMA', 'Market Analysis']) assert(capabilities.includes(part))
  await ask('What would count as the zone holding?')
  await ask('A notification')
  await chat.getByRole('button', { name: 'Enable retest alert' }).tap()
  await chat.getByText('Watching · LAES 1D', { exact: true }).nth(2).waitFor()
  const device = await page.evaluate(() => localStorage.getItem('arbitrade.chart-alert-device'))
  const stored = async () => (await page.request.get(api + '/api/chart-alerts/LAES/1d', { headers: { 'X-Alert-Device': device } })).json()
  assert.deepEqual((await stored()).custom_rules[0].rule, { lower: '3.00', upper: '3.10', floor: '3.00' })
  assert.equal((await stored()).custom_rules.length, 3)
  await chat.getByRole('link', { name: 'View chart alerts' }).first().tap()
  const panel = page.getByRole('dialog', { name: 'Chart alerts' })
  const custom = panel.locator('details.custom-alerts')
  const heading = custom.locator(':scope > summary')
  const rows = custom.locator('.custom-alert')
  const first = rows.filter({ hasText: 'Retest $3.00–$3.10' })
  const hold = rows.filter({ hasText: 'Zone hold $3.00–$3.10' })
  const toggleRow = first.locator('summary')
  await heading.getByText('3', { exact: true }).waitFor()
  assert.equal(await custom.evaluate(el => el.open), false)
  await heading.tap({ trial: true })
  await page.screenshot({ path: resolve(out, 'custom-collapsed.png') })
  await heading.tap()
  assert.equal(await rows.count(), 3)
  assert.equal(await rows.locator('dl:visible').count(), 0)
  const tick = async index => (await page.request.post(api + '/fixture/retest/' + index)).json()
  const [notice] = await tick(1)
  assert.equal(notice.title, 'LAES · Retest zone held')
  assert.match(notice.body, /close \$3\.00 held.*breakout volume: lighter/)
  assert.deepEqual(await tick(1), [])
  const refresh = async () => {
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Chart alerts for LAES' }).tap()
    await heading.tap()
  }
  await refresh()
  await hold.getByText('Confirmed', { exact: true }).waitFor()
  await hold.locator('summary').tap()
  assert.match(await hold.locator('dl').innerText(), /Same close ≥ \$3\.00/)
  assert.match(await hold.locator('dl').innerText(), /Vs. breakout: lighter/)
  await page.screenshot({ path: resolve(out, 'zone-hold.png') })
  await hold.locator('summary').tap()
  await first.getByText('Awaiting reclaim', { exact: true }).waitFor()
  await page.screenshot({ path: resolve(out, 'custom-rows.png') })
  assert(await toggleRow.evaluate(el => getComputedStyle(el).color === 'rgb(243, 244, 246)' &&
    el.clientWidth >= el.parentElement.clientWidth - 14))
  await toggleRow.tap()
  assert.equal(await rows.locator('dl:visible').count(), 1)
  assert.match(await first.locator('dl').innerText(), /Later close > \$3\.24/)
  await page.screenshot({ path: resolve(out, 'mobile-retest.png') })
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    assert(await first.evaluate(el => el.scrollWidth <= el.clientWidth))
    const bounds = await panel.boundingBox()
    assert(bounds.x >= 0 && bounds.x + bounds.width <= width)
  }
  const notices = await tick(2)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].title, 'LAES · Retest confirmed')
  assert.deepEqual(await tick(2), [])
  await refresh()
  await first.getByText('Confirmed', { exact: true }).waitFor()
  await toggleRow.tap()
  await first.getByRole('button', { name: 'Remove alert' }).tap()
  await first.waitFor({ state: 'detached' })
  assert.equal((await stored()).custom_rules.length, 2)
  await hold.locator('summary').tap()
  await hold.getByRole('button', { name: 'Remove alert' }).tap()
  await hold.waitFor({ state: 'detached' })
  assert.equal((await stored()).custom_rules.length, 1)
  await rows.locator('summary').tap()
  await rows.getByRole('button', { name: 'Remove alert' }).tap()
  await custom.getByText('Ask the Orchestrator to create an alert.').waitFor()
  assert.deepEqual((await stored()).custom_rules, [])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ chatFollowup: true, widths: [320, 390], phases: ['watching', 'reclaim', 'confirmed'],
    controlledPushCount: notices.length + 1, independentlyRemoved: 3 }))
} catch (error) {
  await page.screenshot({ path: resolve(out, 'failure.png') })
  throw error
} finally {
  await browser.close()
}
