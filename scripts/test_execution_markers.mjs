import assert from 'node:assert/strict'
import test from 'node:test'
import { indexAtTime } from '../frontend/src/chart-time-index.js'
import { groupExecutions, executionMarkers } from '../frontend/src/execution-markers.js'

const start = Date.UTC(2026, 10, 10, 15) / 1000
const stamp = seconds => new Date((start + seconds) * 1000).toISOString()
function bars(seconds, duration) {
  const candles = seconds.map(s => ({ time: start + s, high: 105, low: 94 }))
  const coverage = Object.fromEntries(seconds.map(s => [start + s, { interval_end: stamp(s + duration) }]))
  return [candles, coverage]
}
function ledger(account, orders, fills) {
  return { account: { id: account, mode: account === 'live' ? 'live' : 'replay' },
    orders: orders.map(([id, side, origin = 'manual', symbol = 'AAPL', status = 'filled', account_id = account]) =>
      ({ id, account_id, side, origin, symbol, status })),
    fills: fills.map(([id, order_id, seconds, quantity = 1, receipt_id = id]) =>
      ({ id, order_id, quantity, executed_at: stamp(seconds), source_time_utc: stamp(0), receipt_id })) }
}
const counts = groups => groups.map(g => [g.time - start, g.buy, g.sell])

test('exact chart lookup keeps missing timestamps unselected across gaps and page updates', () => {
  const rows = []
  assert.equal(indexAtTime(rows, undefined), -1)
  rows.push({ time: 120 }, { time: 240 })
  rows.unshift({ time: 60 })
  rows.push({ time: 300 })
  for (const time of [0, 60, 120, 180, 240, 300, 360, null, undefined]) {
    assert.equal(indexAtTime(rows, time), rows.findIndex(row => row.time === time))
  }
})

test('groups each completed fill once across all origins; close counts as sell', () => {
  const state = ledger('live', [[1, 'buy'], [2, 'buy', 'automated'], [3, 'sell', 'protective'], [4, 'close'],
    [5, 'buy', 'manual', 'MSFT'], [6, 'buy', 'manual', 'AAPL', 'rejected'],
    [7, 'buy', 'manual', 'AAPL', 'pending'], [8, 'buy', 'manual', 'AAPL', 'filled', 'replay-x']],
  [[11, 1, 2, 10], [12, 2, 3], [12, 2, 3], [13, 3, 4], [14, 4, 5], [15, 5, 9],
    [16, 6, 9], [17, 7, 10], [18, 8, 11], [19, 999, 5]])
  assert.deepEqual(counts(groupExecutions(state, 'live', 'AAPL', ...bars([0], 60))), [[0, 2, 2]])
  assert.deepEqual(counts(groupExecutions(state, 'live', 'MSFT', ...bars([0], 60))), [[0, 1, 0]])
  assert.deepEqual(groupExecutions(state, 'replay-x', 'AAPL', ...bars([0], 60)), [])
})

test('half-open execution-time mapping and regrouping respect gaps and source/receipt distinction', () => {
  const state = ledger('live', [[1, 'buy'], [2, 'sell'], [3, 'buy'], [4, 'sell'], [5, 'buy'], [6, 'sell']],
    [[1, 1, -0.001], [2, 2, 59.999], [3, 3, 60], [4, 4, 120], [5, 5, 180], [6, 6, 300]])
  assert.deepEqual(counts(groupExecutions(state, 'live', 'AAPL', ...bars([0, 60, 180], 60))),
    [[0, 0, 1], [60, 1, 0], [180, 1, 0]])
  assert.deepEqual(counts(groupExecutions(state, 'live', 'AAPL', ...bars([0], 300))), [[0, 2, 2]])
})

test('replay cannot reveal fills past the delivered receipt even at tied times', () => {
  const state = ledger('replay-x', [[1, 'buy'], [2, 'sell']], [[1, 1, 10, 1, 20], [2, 2, 10, 1, 21]])
  const render = cutoff => counts(groupExecutions(state, 'replay-x', 'AAPL', ...bars([0], 60), cutoff))
  assert.deepEqual(render(null), [])
  assert.deepEqual(render(19), [])
  assert.deepEqual(render(20), [[0, 1, 0]])
  assert.deepEqual(render(21), [[0, 1, 1]])
})

function canvasFixture() {
  const calls = [], notes = []
  const ctx = Object.fromEntries(['save', 'restore', 'translate', 'scale', 'beginPath', 'moveTo', 'lineTo', 'stroke']
    .map(method => [method, (...args) => calls.push([method, ...args])]))
  const scale = { options: () => ({ barSpacing: 20 }), getVisibleRange: () => ({ from: start, to: start }),
    timeToCoordinate: () => 50 }
  const series = { priceToCoordinate: price => 200 - price, getPane: () => ({ paneIndex: () => 0 }),
    priceScale: () => ({ options: () => ({ scaleMargins: { top: 0.15, bottom: 0.15 } }) }) }
  const primitive = executionMarkers(note => notes.push(note))
  primitive.attached({ chart: { timeScale: () => scale, paneSize: () => ({ height: 200 }) }, series, requestUpdate() {} })
  const draw = () => primitive.paneViews()[0].renderer().draw({
    useMediaCoordinateSpace: f => f({ context: ctx, mediaSize: { width: 100, height: 200 } }),
  })
  return { calls, notes, primitive, scale, draw }
}

test('mixed-side stacks reflect vertically at opposite wicks with one stroke per chevron and one terminal shaft', () => {
  const { primitive, calls, draw } = canvasFixture()
  primitive.setGroups([{ time: start, low: 94, high: 105, buy: 3, sell: 2 }])
  draw()
  assert.deepEqual(calls.filter(([key]) => key === 'translate'), [['translate', 50, 112], ['translate', 50, 89]])
  assert.deepEqual(calls.filter(([key]) => key === 'scale'), [['scale', 1, 1], ['scale', 1, -1]])
  const moves = calls.filter(([key]) => key === 'moveTo')
  assert.equal(moves.filter(([, x]) => x < 0).length, 5)
  assert.deepEqual(moves.filter(([, x]) => x === 0), [['moveTo', 0, 9.2], ['moveTo', 0, 4.6]])
})

test('enormous stacks perform bounded on-screen work, disclose true count and clear clipping when panned away', async () => {
  const { primitive, calls, notes, scale, draw } = canvasFixture()
  primitive.setGroups([{ time: start, low: 90, high: 100, buy: 2_000_000, sell: 0 }])
  draw()
  await Promise.resolve()
  assert.deepEqual(notes.at(-1), [{ time: start, side: 'buy', count: 2_000_000 }])
  assert(calls.filter(([key]) => key === 'moveTo').length < 200 / 4)
  assert(!calls.some(([key, x]) => key === 'moveTo' && x === 0), 'No false outer shaft at clipping boundary')
  assert(primitive.autoscaleInfo().margins.below <= 24)
  scale.getVisibleRange = () => ({ from: start + 60, to: start + 120 })
  draw()
  await Promise.resolve()
  assert.deepEqual(notes.at(-1), [])
})
