import test from 'node:test'
import assert from 'node:assert/strict'
import { createOrderDraft, orderFields, buildOrderRequest, buildCancelRequest } from '../frontend/src/paper-order-draft.js'

const context = { accountId: 'live', symbol: 'aapl', requestId: 'persist-this-uuid', protocolVersion: 2 }
const order = (edits = {}, overrides = {}) => buildOrderRequest({ ...createOrderDraft(), ...edits }, { ...context, ...overrides })

test('legacy market intent and whole-position or strategy actions keep their original wire format', () => {
  const base = { account_id: 'live', request_id: context.requestId, symbol: 'AAPL' }
  for (const action of ['buy', 'sell']) {
    assert.deepEqual(order({}, { action, protocolVersion: 1 }), { ...base, action, quantity: 1 })
  }
  for (const action of ['close', 'hold', 'wait']) {
    assert.deepEqual(order({ quantity: '', orderType: 'stop', stopLossMode: 'fixed' }, { action }),
      { ...base, action, quantity: null })
  }
})

test('only active order and protection fields contribute to the payload', () => {
  const draft = { ...createOrderDraft(), orderType: 'stop_limit', quantity: '7',
    stopPrice: '101.50', limitPrice: '+001.02E2', trailingDistance: 'wrong', takeProfit: 'wrong' }
  assert.deepEqual(orderFields(draft), { quantity: true, stop: true, limit: true, protection: true,
    fixedStop: false, trailing: false, takeProfit: false })
  assert.deepEqual(buildOrderRequest(draft, context), { ...order(), quantity: 7,
    order_type: 'stop_limit', stop_price: '101.5', limit_price: '102' })
  const sell = { ...draft, side: 'sell', orderType: 'limit', stopPrice: 'wrong' }
  assert.equal(orderFields(sell).stop, false)
  assert.equal(orderFields(sell).protection, false)
  assert.equal('stop_price' in buildOrderRequest(sell, context), false)
  assert.deepEqual(buildOrderRequest(sell, context), buildOrderRequest(sell, context))
})

test('price and quantity bounds do not round binary numbers at the decision boundary', () => {
  assert.equal(order({ orderType: 'stop', stopPrice: '999999999.99999999' }).stop_price, '999999999.99999999')
  assert.equal(order({ orderType: 'limit', limitPrice: '1e-8' }).limit_price, '0.00000001')
  for (const price of ['', '0', '-1', '1e-9', '1e100000', 'NaN', 'Infinity', '1.000000001', '1000000000']) {
    assert.throws(() => order({ orderType: 'stop', stopPrice: price }), /Stop price/)
  }
  for (const quantity of ['', '0', '1.2', '-1', '2147483648']) assert.throws(() => order({ quantity }), /whole number/)
  assert.equal(order({ quantity: '2147483647' }).quantity, 2147483647)
})

test('fixed or trailing loss can pair with profit; hidden fields cannot enable another loss mode', () => {
  const draft = { stopLossMode: 'fixed', stopLoss: '99.99999998', takeProfitEnabled: true, takeProfit: '99.99999999',
    trailingMode: 'percent', trailingDistance: '10' }
  assert.deepEqual(order(draft).protection, { stop_loss: '99.99999998', take_profit: '99.99999999' })
  assert.deepEqual(order({ ...draft, stopLossMode: 'trailing' }).protection,
    { trailing_mode: 'percent', trailing_distance: '10', take_profit: '99.99999999' })
  assert.throws(() => order({ ...draft, stopLoss: draft.takeProfit }), /below/)
  assert.throws(() => order({ ...draft, stopLossMode: 'trailing', trailingDistance: '100' }), /below 100/)
  assert.throws(() => order({ ...draft, stopLossMode: 'unknown' }), /Choose/)
  assert.throws(() => order(draft, { action: 'sell' }), /submitting a sell/)
})

test('existing-position protection and cancellation require an advanced backend', () => {
  const draft = { orderType: 'stop', stopPrice: '', quantity: '3', stopLossMode: 'trailing',
    trailingDistance: '.5', trailingMode: 'dollars' }
  assert.deepEqual(order(draft, { action: 'protect' }), { ...order(), action: 'protect', quantity: 3,
    protection: { trailing_distance: '0.5', trailing_mode: 'dollars' } })
  assert.throws(() => order({}, { action: 'protect' }), /Choose a stop-loss/)
  for (const form of [draft, { orderType: 'stop' }, { takeProfitEnabled: true }]) {
    assert.throws(() => order(form, { protocolVersion: 1 }), /backend needs an update/)
  }
  assert.deepEqual(buildCancelRequest({ ...context, orderId: 2 }), { account_id: 'live', request_id: context.requestId })
  assert.throws(() => buildCancelRequest({ ...context, orderId: 2, protocolVersion: 1 }), /backend needs an update/)
  assert.throws(() => buildCancelRequest({ ...context, orderId: 0 }), /pending order/)
})
