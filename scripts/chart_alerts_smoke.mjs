import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const url = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const api = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT
const output = resolve(process.argv[2])
const publicKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
const fixtureSubscription = {
  endpoint: 'https://web.push.apple.com/arbitrade-browser-fixture',
  keys: {
    p256dh: Buffer.concat([Buffer.of(4), Buffer.from(publicKey.x, 'base64url'), Buffer.from(publicKey.y, 'base64url')]).toString('base64url'),
    auth: Buffer.alloc(16).toString('base64url'),
  },
}
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
const page = await context.newPage()
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await seedOpeningChart(page)
  await context.grantPermissions(['notifications'], { origin: url })
  await context.addInitScript(subscription => {
    // The browser test never registers an endpoint with Apple or Google.
    PushManager.prototype.getSubscription = async () => localStorage.getItem('fixture-push') ? { toJSON: () => subscription } : null
    PushManager.prototype.subscribe = async function (options) {
      window.gestureSubscription = navigator.userActivation.isActive && options.userVisibleOnly &&
        options.applicationServerKey.length === 65
      localStorage.setItem('fixture-push', 'on')
      return { toJSON: () => subscription }
    }
  }, fixtureSubscription)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('release-alert-worker-on-reload')) return
    const register = navigator.serviceWorker.register.bind(navigator.serviceWorker)
    const delay = new Promise(resolve => { window.releaseAlertWorker = resolve })
    navigator.serviceWorker.register = async (...args) => {
      await delay
      return register(...args)
    }
  })
  await page.goto(url)
  const bell = page.getByRole('button', { name: 'Chart alerts for AAPL', exact: true })
  const panel = page.getByRole('dialog', { name: 'Chart alerts', exact: true })
  const save = panel.getByRole('button', { name: 'Save alerts', exact: true })
  const selector = panel.getByRole('group', { name: 'Alert timeframe', exact: true })
  const frame = label => selector.getByRole('button', { name: label, exact: true })
  const dot = label => selector.locator('button[data-armed]').filter({ hasText: new RegExp('^' + label + '$') })
  const abovePrice = panel.getByRole('textbox', { name: 'Closes above price' })
  const chartMinute = page.locator('#timeframe [data-frame="1m"]')
  await page.locator('[data-frame="1m"]').tap()
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await bell.tap()
    await save.waitFor()
    assert(await panel.getByRole('textbox', { name: 'Closes above price' }).isEnabled())
    await panel.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)))
    const [popup, anchor] = await Promise.all([panel.boundingBox(), bell.boundingBox()])
    assert.equal(popup.width, 270)
    assert(popup.height <= 270)
    assert.equal(await panel.locator('.custom-alerts').evaluate(el => el.open), false)
    assert(Math.abs(popup.y - anchor.y - anchor.height - 11) <= 1)
    assert(popup.x >= 0 && popup.x + popup.width <= width)
    assert.deepEqual(await panel.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(32, 33, 37)')
    assert.deepEqual(await selector.getByRole('button').allTextContents(), ['1m', '5m', '15m', '30m', '1hr', 'D', 'W'])
    assert.equal(await frame('1m').getAttribute('aria-pressed'), 'true')
    assert(await selector.evaluate(node => node.scrollWidth === node.clientWidth))
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    assert.equal(await bell.getAttribute('aria-expanded'), 'false')
  }
  await page.evaluate(async () => {
    window.releaseAlertWorker()
    sessionStorage.setItem('release-alert-worker-on-reload', '1')
    await navigator.serviceWorker.ready
  })
  await bell.tap()
  await save.waitFor()
  await panel.getByRole('textbox', { name: 'Closes above price' }).fill('245.00')
  await panel.getByRole('textbox', { name: 'Closes below price' }).fill('215.00')
  await panel.getByRole('combobox', { name: 'Moving average' }).selectOption('1m:sma:10')
  await panel.getByRole('combobox', { name: 'Cross direction' }).selectOption('above')
  await panel.getByRole('checkbox', { name: 'MA cross at close' }).check()
  await panel.focus()
  await page.screenshot({ path: resolve(output, 'mobile-popover.png') })
  await save.tap()
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.gestureSubscription), true)
  const device = await page.evaluate(() => localStorage.getItem('arbitrade.chart-alert-device'))
  const rulesUrl = api + '/api/chart-alerts/AAPL/1m'
  const stored = async () => (await page.request.get(rulesUrl, { headers: { 'X-Alert-Device': device } })).json()
  const { rules } = await stored()
  assert.equal(rules.length, 3)
  assert(rules.every(rule => !rule.fired))
  assert.deepEqual(rules.slice(0, 2).map(rule => rule.price), ['245.00', '215.00'])

  await bell.tap()
  await dot('1m').waitFor()
  assert.equal(await dot('1m').evaluate(node => getComputedStyle(node.firstElementChild, '::after').width), '5px')
  await frame('D').tap()
  assert.equal(await frame('D').getAttribute('aria-pressed'), 'true')
  assert.equal(await chartMinute.getAttribute('aria-pressed'), 'true')
  assert.equal(await abovePrice.inputValue(), '')
  await abovePrice.fill('900.00')
  await frame('1m').tap()
  assert.equal(await abovePrice.inputValue(), '245.00')
  await frame('D').tap()
  assert.equal(await abovePrice.inputValue(), '900.00')
  await panel.getByRole('textbox', { name: 'Closes below price' }).fill('100.00')
  await save.tap()
  await panel.waitFor({ state: 'hidden' })
  await bell.tap()
  await dot('1m').waitFor()
  await dot('D').waitFor()
  assert.equal(await dot('W').count(), 0)
  assert.equal(await frame('1m').getAttribute('aria-pressed'), 'true')
  await panel.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)))
  await page.screenshot({ path: resolve(output, 'timeframe-dots.png') })
  await page.keyboard.press('Escape')
  const release = Promise.withResolvers()
  const intercepted = Promise.withResolvers()
  await page.route('**/api/chart-alerts/AAPL/1m', async route => {
    if (route.request().method() === 'GET') {
      intercepted.resolve()
      await release.promise
    }
    await route.continue()
  })
  await page.reload()
  await page.locator('[data-frame="1m"]').tap()
  await bell.tap()
  await intercepted.promise
  const belowPrice = panel.getByRole('textbox', { name: 'Closes below price' })
  assert(await save.isVisible(), 'The popover should show its regular Save action while the rules request is pending')
  assert(await belowPrice.isEnabled(), 'A pending request should still allow editing the popover')
  await belowPrice.fill('216.00')
  release.resolve()
  await page.waitForFunction(() => document.querySelector('input[aria-label="Closes above price"]').value === '245.00')
  assert.equal(await panel.getByRole('textbox', { name: 'Closes above price' }).inputValue(), '245.00')
  assert.equal(await belowPrice.inputValue(), '216.00', 'Saved rules must not overwrite an edit made while opening')
  assert(await belowPrice.evaluate(element => element === document.activeElement), 'Reading the saved rules must not steal focus')
  assert(await panel.getByRole('checkbox', { name: 'Closes above', exact: true }).isChecked())
  await save.tap()
  await panel.waitFor({ state: 'hidden' })
  assert.equal((await stored()).rules.find(rule => rule.kind === 'below').price, '216.00')

  const push = await page.request.post(api + '/fixture/chart-alerts')
  assert(push.ok())
  const notices = await push.json()
  assert.deepEqual(notices.map(({ title, body }) => [title, body]).sort(), [
    ['AAPL', 'Closed above $245.00'],
    ['AAPL', 'Closed below $216.00'],
    ['AAPL', 'Crossed above SMA 10 (1m) at close.'],
  ])
  assert((await stored()).rules.every(rule => rule.fired))
  assert.deepEqual(await (await page.request.post(api + '/fixture/chart-alerts')).json(), [])
  await bell.tap()
  await dot('1m').waitFor({ state: 'hidden' })
  await dot('D').waitFor()
  await page.keyboard.press('Escape')

  const session = await context.newCDPSession(page)
  const registration = new Promise(resolve => session.on('ServiceWorker.workerRegistrationUpdated', event => {
    const worker = event.registrations.find(item => item.scopeURL === url + '/')
    if (worker) resolve(worker.registrationId)
  }))
  await session.send('ServiceWorker.enable')
  const registrationId = await Promise.race([registration, new Promise((_, reject) => {
    setTimeout(() => reject(Error('Service worker was not registered')), 5000).unref()
  })])
  const priceNotice = notices.find(notice => notice.body === 'Closed above $245.00')
  await session.send('ServiceWorker.deliverPushMessage', { origin: url, registrationId, data: JSON.stringify(priceNotice) })
  await page.waitForFunction(async () => {
    const worker = await navigator.serviceWorker.ready
    const notifications = await worker.getNotifications()
    return notifications.some(notification => notification.title === 'AAPL' && notification.body === 'Closed above $245.00' &&
      notification.data.url === '/?chart-alert=AAPL&interval=1m')
  })
  await page.goto(url + '/?chart-alert=MSFT&interval=5m')
  assert.equal(await page.getByRole('textbox', { name: 'Ticker' }).inputValue(), 'MSFT')
  assert.equal(await page.locator('[data-frame="5m"]').getAttribute('aria-pressed'), 'true')
  assert(!(new URL(page.url()).searchParams.has('chart-alert')))

  const nextScheduled = async index => {
    const response = await page.request.post(api + '/fixture/market-alerts?index=' + index)
    assert(response.ok(), await response.text())
    return response.json()
  }
  await page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true }).tap()
  await page.getByRole('button', { name: 'Market analysis', exact: true }).tap()
  const gear = page.getByRole('button', { name: 'Market analysis settings', exact: true })
  const alerts = page.getByRole('button', { name: 'Strong setup alerts', exact: true })
  await gear.tap()
  await alerts.tap()
  const enable = page.getByRole('button', { name: 'Enable on this device', exact: true })
  const disable = page.getByRole('button', { name: 'Turn off on this device', exact: true })
  await enable.tap()
  await page.getByText('Enabled on this device.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Back to settings', exact: true }).tap()
  const summarySwitch = page.getByRole('switch', { name: 'Push notifications', exact: true })
  await summarySwitch.tap()
  await page.waitForFunction(() => document.getElementById('analysis-push-switch')?.getAttribute('aria-checked') === 'true')
  assert.deepEqual(await nextScheduled(0), [], 'Existing scheduled report is quiet')
  const [strong, summary, ...others] = await nextScheduled(1)
  assert.equal(others.length, 0, 'One summary and one qualifying Long are sent')
  assert.equal(strong.title, 'MSFT · Strong long setup')
  assert.equal(strong.body, 'Stage 2 continuation · Pivot $100.00 · Invalidation $96.00.')
  assert.equal(summary.title, 'Market Analysis')
  assert.equal(summary.body, 'SPY rose 1.00%. 4 rose and 0 fell on the watchlist.')
  assert.deepEqual(await nextScheduled(1), [], 'Replaying the same slot stays quiet')
  assert.deepEqual((await nextScheduled(2)).map(notice => notice.title), ['Market Analysis'],
    'A repeating breakout stays quiet and the new report sends its summary')
  const manualResponse = await page.request.post(api + '/fixture/market-alerts/manual')
  assert(manualResponse.ok())
  const [manualSummary, ...otherManualNotices] = await manualResponse.json()
  assert.equal(otherManualNotices.length, 0)
  assert.equal(manualSummary.body, summary.body)
  const manualLink = new URL(url + manualSummary.url)
  const manualReport = await (await page.request.get(url + '/api/market-analysis' + manualLink.search)).json()
  assert.equal(manualReport.report.trigger, 'manual')
  await session.send('ServiceWorker.deliverPushMessage', { origin: url, registrationId, data: JSON.stringify(summary) })
  await page.waitForFunction(async ({ title, body, url }) => {
    const worker = await navigator.serviceWorker.ready
    return (await worker.getNotifications()).some(notice => notice.title === title && notice.body === body && notice.data.url === url)
  }, summary)
  await page.goto(url + summary.url)
  const summaryLink = new URL(url + summary.url)
  const linkedReport = await (await page.request.get(url + '/api/market-analysis' + summaryLink.search)).json()
  await page.locator('#market-analysis-panel header time').waitFor()
  assert.equal(await page.locator('#market-analysis-panel header time').getAttribute('datetime'), linkedReport.report.generated_at)
  await session.send('ServiceWorker.deliverPushMessage', { origin: url, registrationId, data: JSON.stringify(strong) })
  await page.waitForFunction(async ({ title, url }) => {
    const worker = await navigator.serviceWorker.ready
    return (await worker.getNotifications()).some(notice => notice.title === title && notice.data.url === url)
  }, strong)
  await page.goto(url + strong.url)
  await page.locator('[data-analysis-ticker="MSFT"] details[open]').waitFor()
  const linked = new URL(url + strong.url)
  const fromAlert = await (await page.request.get(url + '/api/market-analysis' + linked.search)).json()
  const latest = await (await page.request.get(url + '/api/market-analysis')).json()
  assert.equal(fromAlert.report.slot, linked.searchParams.get('slot'))
  assert.notEqual(fromAlert.report.slot, latest.report.slot)
  assert.equal(await page.locator('#market-analysis-panel header time').getAttribute('datetime'), fromAlert.report.generated_at)
  await gear.tap()
  await page.waitForFunction(() => document.getElementById('analysis-push-switch')?.getAttribute('aria-checked') === 'true')
  await summarySwitch.tap()
  await page.waitForFunction(() => document.getElementById('analysis-push-switch')?.getAttribute('aria-checked') === 'false')
  await alerts.tap()
  await disable.tap()
  await enable.waitFor()
  assert.deepEqual(await nextScheduled(3), [], 'Opting out silences the next breakout')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ viewports: [320, 390], rules: rules.length, notifications: notices.map(({ title, body }) => ({ title, body })),
    stored: true, editableWhileLoading: true, timeframeSelector: true, enabledDots: true, oneShot: true, workerDisplayed: true, deepLink: true,
    marketSummary: { body: summary.body, linkedSavedReport: true, manual: true, optOut: true },
    marketAlert: { title: strong.title, scheduled: true, historicalQuiet: true, duplicatesQuiet: true, linkedSavedReport: true, optOut: true } }))
} catch (error) {
  await page.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await browser.close()
}
