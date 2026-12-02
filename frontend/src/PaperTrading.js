import { formatEasternTimestamp } from './chart-data.js'
import { computed, h, ref, toRef } from 'vue'
import PaperOrderEntry from './PaperOrderEntry.js'

import MobilePnlHistory from './MobilePnlHistory.js'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const usd = value => currency.format(Number(value))
const pnlUsd = value => value == null ? 'Unavailable' : usd(value)

const orderTypes = { market: 'Market', limit: 'Limit', stop: 'Stop', stop_limit: 'Stop-limit' }
const roles = { stop_loss: 'Stop-loss', take_profit: 'Take-profit', trailing_stop: 'Trailing stop' }

function orderStatus(order) {
  if (order.status !== 'pending') return order.status
  if (order.triggered_at) return 'Triggered · pending limit'
  if (order.trailing_mode && order.high_water_mark == null) return 'Pending reference price'
  if (order.order_type === 'stop_limit' || order.order_type === 'stop') return 'Awaiting trigger'
  return order.order_type === 'limit' ? 'Pending limit' : 'pending'
}

function orderTerms(order) {
  const parts = []
  if (order.limit_price != null) parts.push(`Limit $${order.limit_price}`)
  if (order.stop_price != null) parts.push(`Trigger $${order.stop_price}`)
  if (order.trailing_mode) parts.push(order.trailing_mode === 'percent'
    ? `Trail ${order.trailing_distance}%` : `Trail $${order.trailing_distance}`)
  if (order.high_water_mark != null) parts.push(`High-water $${order.high_water_mark}`)
  if (order.protection_group_id != null) parts.push(`Group #${order.protection_group_id}`)
  if (order.parent_order_id != null) parts.push(`Entry #${order.parent_order_id}`)
  return parts.join(' · ')
}

function historyTable(rows) {
  return [
    h('div', { class: 'pnl-history', role: 'region', 'aria-label': 'Profit and loss history', tabindex: 0 }, [h('table', { id: 'pnl-history' }, [
      h('thead', [h('tr', ['Event / time (ET)', 'Price / source / price time (ET)', 'Cash', 'Shares', 'Average cost', 'Realized', 'Unrealized', 'Total P&L'].map((label) => h('th', label)))]),
      h('tbody', rows.map((row) => h('tr', { key: row.id, 'data-pnl-event': row.event_key }, [
        `${row.symbol} · ${row.event_type === 'fill' ? `Fill ${row.fill_id}` : 'Completed 1m candle'} · ${formatEasternTimestamp(row.event_time)}`,
        `${pnlUsd(row.price)} · ${row.price_source} · ${row.price_time ? formatEasternTimestamp(row.price_time) : 'Unknown time'}`,
        usd(row.cash), String(row.shares), row.average_cost == null ? '—' : usd(row.average_cost),
        pnlUsd(row.realized), pnlUsd(row.unrealized), pnlUsd(row.total),
      ].map((value) => h('td', value))))),
    ])]),
    !rows.length ? h('p', 'No P&L events yet. A fill starts the history; completed candle marks update open positions.') : null,
  ]
}

export default {
  props: { mobile: Boolean, visible: Boolean, paper: Object, accountId: String, symbol: { type: String, default: 'AAPL' } },
  setup(props) {
    const paper = props.paper, state = toRef(paper, 'state')
    const pending = computed(() => (state.value?.orders || []).filter(order => order.status === 'pending'))
    const fillsByOrder = computed(() => new Map((state.value?.fills || []).map(fill => [fill.order_id, fill])))
    const pnlSummary = computed(() => state.value?.pnl_summary?.find((item) => item.symbol === props.symbol))
    const pnlRows = computed(() => (state.value?.pnl_history || []).filter((item) => item.symbol === props.symbol))
    const openPositions = computed(() => (state.value?.pnl_summary || []).filter((position) => position.shares > 0))
    const historyOpen = ref(false)
    const holding = () => state.value?.positions.find((item) => item.symbol === props.symbol)?.shares || 0
    return () => h('div', { class: 'paper-trading', 'aria-labelledby': 'paper-title', 'data-account-id': props.accountId }, [
      h('h3', { id: 'paper-title' }, props.accountId?.startsWith('replay-') ? 'Replay paper account' : 'Live paper account'),
      h('details', [h('summary', 'Simulation rules'),
        h('p', 'Long-only · $1,000 starting cash · Zero fees. Market orders use the next eligible receipt. Stops activate on reaching their trigger. Limits can fill at the limit or better.'),
        h('p', props.accountId?.startsWith('replay-') ? 'Only newly revealed observations can fill orders. Restarting replay creates a separate account.' : 'Orders remain pending while the feed is disabled or no eligible price arrives.'),
      ]),
      paper.connectionError ? h('p', { role: 'alert' }, paper.connectionError) : null,
      !props.accountId ? h('p', 'Waiting for a replay account.') : null,
      state.value ? h('dl', { class: 'paper-balances' }, [
        h('dt', 'Cash'), h('dd', { id: 'paper-cash' }, usd(state.value.account.cash)),
        h('dt', `${props.symbol} shares`), h('dd', { id: 'paper-shares' }, String(holding())),
      ]) : null,
      openPositions.value.length ? h('details', { open: true }, [
        h('summary', 'Open positions'),
        h('div', { class: 'open-positions', role: 'region', 'aria-label': 'Open positions', tabindex: 0 }, [
          h('table', [
            h('thead', [h('tr', ['Ticker', 'Shares', 'Price', 'Unrealized P&L'].map(label => h('th', label)))]),
            h('tbody', openPositions.value.map(position => h('tr', { key: position.symbol }, [
              position.symbol, position.shares, pnlUsd(position.price), pnlUsd(position.unrealized),
            ].map(value => h('td', String(value)))))),
          ]),
        ]),
      ]) : null,
      !paper.tradeable ? h('p', 'Manual orders use U.S. stock tickers in Yahoo format, such as MSFT or BRK-B.') : null,
      h(PaperOrderEntry, { paper, symbol: props.symbol, shares: holding() }),
      pending.value.length ? h('section', { class: 'paper-pending', 'aria-label': 'Pending orders' }, [
        h('h4', 'Pending orders'),
        ...pending.value.map(order => h('article', { key: order.id, 'data-pending-order-id': order.id }, [
          h('strong', `#${order.id} · ${order.symbol} · ${roles[order.protection_role] || orderTypes[order.order_type] || 'Market'}`),
          h('div', `${order.side} ${order.quantity} · ${orderStatus(order)}`),
          h('div', orderTerms(order)),
          paper.advanced ? h('button', { disabled: paper.busy, onClick: () => paper.cancel(order),
            'aria-label': `Cancel order ${order.id}` }, order.protection_group_id ? 'Cancel protection' : 'Cancel') : null,
        ])),
      ]) : null,
      h('details', [h('summary', 'Paper order history'),
      h('div', { class: 'paper-history', role: 'region', 'aria-label': 'Paper order history', tabindex: 0 }, [h('table', [
        h('thead', [h('tr', ['ID', 'Symbol', 'Side', 'Type / terms', 'Quantity', 'Submitted (ET)', 'Status / reason', 'Fill'].map((text) => h('th', text)))]),
        h('tbody', (state.value?.orders || []).map((order) => {
          const fill = fillsByOrder.value.get(order.id)
          return h('tr', { key: order.id, 'data-order-id': order.id }, [
            order.id, order.symbol, order.side,
            [roles[order.protection_role] || orderTypes[order.order_type] || 'Market', orderTerms(order)].filter(Boolean).join(' · '),
            order.quantity ?? 'Invalid', formatEasternTimestamp(order.submitted_at),
            [orderStatus(order), order.cancellation_reason || order.rejection_reason].filter(Boolean).join(' · '),
            fill ? `${fill.quantity} @ $${fill.price} (${fill.price_source || 'last'}) · Observation ${fill.observation_id} / receipt ${fill.receipt_id} · ${formatEasternTimestamp(fill.executed_at)}` : '—',
          ].map((text) => h('td', String(text))))
        })),
      ])]),
      !state.value?.orders.length ? h('p', 'No paper orders. Hold and wait do not create orders.') : null]),
      h('div', { class: 'pnl-panel', 'aria-labelledby': 'pnl-title' }, [
        h('h4', { id: 'pnl-title' }, `${props.symbol} profit and loss · USD`),
        h('p', 'Based on weighted average purchase cost.'),
        h('dl', { class: 'paper-balances pnl-summary' }, [
          h('dt', 'Average cost / share'), h('dd', { id: 'pnl-average' }, holding() ? pnlUsd(pnlSummary.value?.average_cost) : '—'),
          h('dt', 'Realized P&L'), h('dd', { id: 'pnl-realized' }, pnlUsd(pnlSummary.value?.realized ?? '0')),
          h('dt', 'Unrealized P&L'), h('dd', { id: 'pnl-unrealized' }, pnlUsd(pnlSummary.value?.unrealized ?? (holding() ? null : '0'))),
          h('dt', 'Total P&L'), h('dd', { id: 'pnl-total' }, pnlUsd(pnlSummary.value?.total ?? (holding() ? null : '0'))),
        ]),
        h('p', { id: 'pnl-price' }, pnlSummary.value?.price != null
          ? `Valuation price: ${usd(pnlSummary.value.price)} · ${pnlSummary.value.price_source} · Price time (ET): ${formatEasternTimestamp(pnlSummary.value.price_time)}`
          : holding() ? 'Valuation unavailable: no usable price for this open position.' : 'No open position to value.'),
        h('details', { onToggle: e => { historyOpen.value = e.currentTarget.open } }, [h('summary', 'P&L history'),
        props.mobile ? props.visible && historyOpen.value && props.accountId && h(MobilePnlHistory, {
          key: JSON.stringify([props.accountId, props.symbol]), accountId: props.accountId, symbol: props.symbol,
          latestId: pnlSummary.value?.id,
        }, { default: ({ rows }) => historyTable(rows) }) : historyTable(pnlRows.value)]),
      ]),
    ])
  },
}
