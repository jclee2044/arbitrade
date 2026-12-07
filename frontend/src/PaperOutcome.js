import { controlIcon } from './control-icon.js'
import { h, ref } from 'vue'
import { formatEastern, price } from './chart-data.js'

const signalLabels = { up: '↑ Up', down: '↓ Down', none: 'None' }
const rejectionLabels = {
  decision_expired: 'The signal expired before a paper order could be submitted or filled.',
  startup_review_only: 'Opening review. Paper orders are eligible from the next candle close.',
  provider_timeout: 'Chart analysis timed out. No paper order was sent.',
  reviewer_timeout: 'The independent review timed out. No paper order was sent.',
  backend_key_not_configured: 'The chart analysis service is unavailable.',
  reject_unsupported_signal: 'Reviewer rejected the signal.',
  reject_insufficient_cash: 'Reviewer found insufficient cash.',
  reject_position: 'Reviewer rejected the position size.',
  reject_insufficient_evidence: 'Reviewer found insufficient evidence.',
  trade_support_missing: 'Reviewer did not affirm the proposed trade.',
  review_action_mismatch: 'Reviewer supported a different action.',
  ambiguous_analyst_support: 'The analyst’s trade support was ambiguous.',
  ambiguous_reviewer_support: 'The reviewer’s trade support was ambiguous.',
  recapture_or_review_insufficient: 'The chart showed too little evidence to support a trade.',
  recapture_or_review_conflict: 'The chart signal and frozen SMA calculation disagreed.',
  recapture_or_review_unreadable: 'The chart signal was unreadable.',
}

export function readable(value) {
  if (!value) return '—'
  const words = value.replaceAll('_', ' ')
  return words[0].toUpperCase() + words.slice(1)
}

function rationale(decision) {
  const check = decision?.review?.final_check
  if (check?.passed) {
    if (check.abstention_reason) return check.abstention_reason
    return {
      buy: 'Up crossover and enough cash.',
      sell: 'Down crossover and shares available.',
      close: 'Down crossover with an open position.',
      hold: 'Keep the current position.',
      wait: 'Stay flat.',
    }[decision.proposal]
  }
}

function actionNote(attempt, fill) {
  if (fill) return `${fill.quantity} ${fill.quantity === 1 ? 'share' : 'shares'} at ${price(fill.price)}`
  if (attempt.status === 'pending') return 'Awaiting an eligible quote.'
  const reason = attempt.reason === 'decision_not_approved'
    ? attempt.decision?.error_code || attempt.reason : attempt.reason
  if (attempt.decision?.review?.reviewer?.status === 'timeout') return rejectionLabels.reviewer_timeout
  if (attempt.missing?.includes('short_sma_unavailable') || attempt.missing?.includes('long_sma_unavailable')) {
    return 'Too few recorded candles for the configured SMA windows.'
  }
  if (attempt.missing?.includes('indicator_candle_coverage_incomplete')) return 'Recorded candles have gaps in the SMA window.'
  return rejectionLabels[reason] || (reason ? readable(reason) : '')
}

export default {
  props: { attempt: { type: Object, required: true }, ledger: { type: Object, required: true } },
  emits: ['pin'],
  setup(props, { emit }) {
    const expanded = ref(false)
    return () => {
      const { attempt, ledger } = props
      const decision = attempt.decision
      const fill = ledger.fills.find(row => row.id === attempt.fill_id)
      const filled = attempt.status === 'filled'
      const current = ledger.pnl_summary.find(row => row.symbol === attempt.symbol)
      const balances = filled ? ledger.pnl_history.find(row => row.fill_id === attempt.fill_id) : {
        cash: ledger.account.cash,
        shares: ledger.positions.find(row => row.symbol === attempt.symbol)?.shares ?? 0,
        total: current ? current.total : '0',
      }
      const image = decision?.image_analysis
      const frozen = decision?.review?.supporting_facts
      const time = formatEastern(Date.parse(attempt.candle_timestamp) / 1000)
      const windows = attempt.strategy.split(':').slice(-2).join(' / ')
      const rows = [
        ['SMA', signalLabels[attempt.signal] || 'Pending', 'Cash', price(balances?.cash)],
        ['AI', decision?.proposal ? readable(decision.proposal) : decision ? 'Unavailable' : 'Pending', 'Shares', balances?.shares ?? '—'],
        ['Action', attempt.status === 'no_order' ? 'No order' : readable(attempt.status), 'P&L', price(balances?.total)],
      ]
      return h('section', { id: 'paper-outcome', 'aria-label': 'Paper outcome', 'data-attempt-id': attempt.id }, [
        h('div', { class: 'outcome-strip' }, [
          h('table', { class: 'outcome-table', 'aria-label': filled ? 'Decision and balances after fill' : 'Decision and current balances' },
            h('tbody', rows.map(([label, value, balance, amount]) => h('tr', [
              h('th', { id: 'outcome-' + label }, label), h('td', { headers: 'outcome-' + label }, value),
              h('th', { id: 'outcome-' + balance }, balance), h('td', { headers: 'outcome-' + balance }, amount),
            ])))),
          h('button', { type: 'button', class: 'control-icon outcome-toggle', 'aria-label': 'Paper outcome details',
            title: 'Details', 'aria-expanded': expanded.value, 'aria-controls': 'paper-outcome-details',
            onClick: () => { expanded.value = !expanded.value; if (expanded.value) emit('pin') },
          }, controlIcon('chevron')),
        ]),
        attempt.status === 'skipped' && h('p', actionNote(attempt, fill)),
        h('div', { id: 'paper-outcome-details', hidden: !expanded.value }, expanded.value && [
          h('p', [`SMA ${windows}`, attempt.status !== 'skipped' && rationale(decision), actionNote(attempt, fill)].filter(Boolean).join(' · ')),
          h('p', filled ? 'Balances after fill' : 'Current balances'),
          h('p', `${attempt.symbol} · ${attempt.interval} · ${time} · Account ${attempt.account_id}`),
          h('p', `Snapshot ${attempt.snapshot_id || 'unavailable'} · Decision ${attempt.decision_id || 'unavailable'}`),
          frozen && h('p', `At decision: ${price(frozen.cash)} cash · ${frozen.shares} shares`),
          decision && h('p', `Reviewer: ${readable(decision.review?.reviewer?.verdict || decision.review?.reviewer?.status)} · Validation: ${readable(decision.validation_status)}`),
          attempt.status !== 'no_order' && decision?.explanation && h('p', decision.explanation),
          attempt.order_id != null && h('p', `Order ${attempt.order_id}${fill ? ' · Fill ' + fill.id : ''}`),
          image?.image_url && h('img', { id: 'automation-preview', src: image.image_url, alt: 'Saved chart for this paper decision' }),
        ]),
      ])
    }
  },
}
