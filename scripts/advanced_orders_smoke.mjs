import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const output = process.argv[2]
const api = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT
const front = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const db = new DatabaseSync(process.env.ARBITRADE_CONFIG_DATABASE, { readOnly: true })
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } })
page.setDefaultTimeout(10000)
const errors = []
const checks = []
page.on('pageerror', error => errors.push(error.message))
const field = name => page.locator('#paper-' + name)
const button = name => page.getByRole('button', { name, exact: true })
const pending = id => page.locator(`[data-pending-order-id="${id}"]`)
const order = id => db.prepare('SELECT * FROM paper_orders WHERE id=?').get(id)
const children = id => db.prepare('SELECT * FROM paper_orders WHERE parent_order_id=? ORDER BY id').all(id)

async function quote(second, price) {
  const params = new URLSearchParams({ timestamp: `2026-11-10T15:00:${String(second).padStart(2, '0')}Z`, symbol: 'AAPL', price })
  const response = await fetch(api + '/fixture/market?' + params, { method: 'POST' })
  assert.equal(response.status, 200)
}

async function clickRequest(name, path = '/api/paper/actions') {
  const response = page.waitForResponse(r => r.url() === front + path && r.request().method() === 'POST')
  await button(name).click()
  const result = await response
  assert.equal(result.status(), 200, await result.text())
  return (await result.json()).result
}

async function showHistory() {
  const details = page.locator('details').filter({ has: page.locator('.paper-history') })
  if (!await details.evaluate(el => el.open)) await details.locator('summary').first().click()
}

try {
  await page.goto(front)
  await button('Trade').click()
  await field('cash').waitFor()
  for (const [type, stop, limit] of [
    ['market', false, false], ['limit', false, true], ['stop', true, false], ['stop_limit', true, true],
  ]) {
    await field('order-type').selectOption(type)
    assert.equal(await field('stop-price').isVisible(), stop, type)
    assert.equal(await field('limit-price').isVisible(), limit, type)
    assert(await button('Buy shares').isVisible())
    assert(await button('Sell shares').isVisible())
  }
  await field('quantity').fill('2')
  await field('stop-price').fill('100')
  await field('limit-price').fill('101')
  await page.locator('.paper-order-entry').screenshot({ path: resolve(output, 'advanced-stop-limit-controls.png') })
  const stopLimit = await clickRequest('Buy shares', '/api/paper/v2/actions')
  assert.equal(stopLimit.order_type, 'stop_limit')
  await pending(stopLimit.id).filter({ hasText: /awaiting trigger/i }).waitFor()
  await quote(2, 99)
  await quote(4, 105)
  await pending(stopLimit.id).filter({ hasText: /triggered/i }).waitFor()
  assert(order(stopLimit.id).trigger_receipt_id > 0)
  assert.equal(order(stopLimit.id).status, 'pending')
  const cancellation = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/api/paper/') && r.url().includes('cancel'))
  await button('Cancel order ' + stopLimit.id).click()
  assert.equal((await cancellation).status(), 200)
  await pending(stopLimit.id).waitFor({ state: 'hidden' })
  assert.equal(order(stopLimit.id).status, 'cancelled')
  checks.push('All four order types show their applicable prices. A breakout above the limit activated the stop-limit without filling. Cancel removed the triggered order.')

  await field('order-type').selectOption('stop')
  await field('quantity').fill('2')
  await field('stop-price').fill('110')
  await page.locator('.paper-protection summary').click()
  await field('loss-mode').selectOption('fixed')
  assert(await field('stop-loss').isVisible())
  assert(!await field('trailing-distance').isVisible())
  await field('loss-mode').selectOption('trailing')
  assert(!await field('stop-loss').isVisible())
  await field('trailing-mode').selectOption('dollars')
  await field('trailing-distance').fill('5')
  await field('enable-target').check()
  await field('take-profit').fill('140')
  await page.locator('.paper-order-entry').screenshot({ path: resolve(output, 'entry-trailing-bracket-controls.png') })
  const parent = await clickRequest('Buy shares', '/api/paper/v2/actions')
  assert.equal(children(parent.id).length, 0)
  await quote(8, 111)
  await field('shares').filter({ hasText: /^2$/ }).waitFor()
  const bracket = children(parent.id)
  assert.equal(bracket.length, 2)
  const trail = bracket.find(o => o.protection_role === 'trailing_stop')
  const target = bracket.find(o => o.protection_role === 'take_profit')
  await pending(target.id).waitFor()
  await pending(trail.id).filter({ hasText: /106/ }).waitFor()
  await quote(12, 120)
  await pending(trail.id).filter({ hasText: /115/ }).waitFor()
  assert.equal(order(trail.id).high_water_mark, '120')
  await pending(trail.id).scrollIntoViewIfNeeded()
  await page.screenshot({ path: resolve(output, 'active-trailing-stop-orders.png') })
  await quote(16, 113)
  await field('shares').filter({ hasText: /^0$/ }).waitFor()
  assert.equal(order(trail.id).status, 'filled')
  assert.equal(order(target.id).status, 'cancelled')
  await showHistory()
  await page.locator(`.paper-history [data-order-id="${target.id}"]`).filter({ hasText: /OCO/i }).waitFor()
  await page.locator(`.paper-history [data-order-id="${trail.id}"]`).filter({ hasText: /113/ }).waitFor()
  checks.push('A stop-entry bracket activated at $111, advanced its $5 trail from $106 to $115, sold at $113 and canceled its take-profit sibling. The UI and ledger agreed.')

  await field('order-type').selectOption('market')
  await field('loss-mode').selectOption('none')
  await field('enable-target').uncheck()
  await field('quantity').fill('1')
  const entry = await clickRequest('Buy shares')
  await quote(20, 100)
  await field('shares').filter({ hasText: /^1$/ }).waitFor()
  assert.equal(order(entry.id).status, 'filled')
  await field('loss-mode').selectOption('trailing')
  await field('trailing-mode').selectOption('percent')
  await field('trailing-distance').fill('10')
  assert.equal(await button('Attach to position').count(), 0)
  const attachment = await page.request.post(front + '/api/paper/v2/actions', { data: {
    account_id: 'live', request_id: crypto.randomUUID(), action: 'protect', symbol: 'AAPL', quantity: 1,
    protection: { trailing_mode: 'percent', trailing_distance: '10' },
  } })
  assert.equal(attachment.status(), 200, await attachment.text())
  const { result: attached } = await attachment.json()
  assert.equal(attached.parent_order_id, null)
  assert.equal(attached.stop_price, null)
  await pending(attached.id).waitFor()
  await quote(24, 110)
  await pending(attached.id).filter({ hasText: /99/ }).waitFor()
  assert.equal(order(attached.id).high_water_mark, '110')

  await field('loss-mode').selectOption('none')
  await field('quantity').fill('3')
  const rejected = await clickRequest('Sell shares')
  assert.equal(rejected.status, 'rejected')
  await page.getByRole('dialog').getByText(rejected.rejection_reason, { exact: false }).waitFor()
  await button('Dismiss').click()
  const fills = db.prepare(`SELECT f.quantity,f.price,o.origin FROM paper_fills f
    JOIN paper_orders o ON f.order_id=o.id WHERE o.account_id='live' ORDER BY f.id`).all()
  assert.deepEqual(fills.map(f => [f.quantity, f.price, f.origin]), [[2, '111', 'manual'], [2, '113', 'protective'], [1, '100', 'manual']])
  checks.push('The ticket omits Attach. A direct API attachment initialized its 10% trailing stop at $99 on the next $110 receipt. The oversell dialog showed the backend reason and fills stayed unchanged.')

  // A preview frontend may point at a backend that predates conditional orders.
  // Re-create that account response without changing the isolated service.
  let legacyReads = 0
  await page.route('**/api/paper/account?*', async route => {
    const server = await route.fetch()
    const account = await server.json()
    delete account.order_protocol_version
    await route.fulfill({ response: server, json: account })
    legacyReads++
  })
  await page.reload()
  await button('Trade').click()
  await field('cash').waitFor()
  assert(legacyReads > 0)
  const type = field('order-type')
  const stopOption = type.locator('option[value="stop"]')
  assert(!await type.isVisible() || await type.isDisabled() || await stopOption.count() === 0 || await stopOption.isDisabled(),
    'A backend without an advanced-order protocol version must not accept a conditional draft')
  checks.push('A legacy backend account response kept conditional order entry unavailable.')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ checks, fills, screenshots: ['advanced-stop-limit-controls.png',
    'entry-trailing-bracket-controls.png', 'active-trailing-stop-orders.png'] }))
} catch (error) {
  await page.screenshot({ path: resolve(output, 'advanced-controls-failure.png'), fullPage: true }).catch(() => {})
  throw error
} finally {
  db.close()
  await browser.close()
}
