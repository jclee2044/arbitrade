import { controlIcon } from './control-icon.js'
import { h } from 'vue'

export default {
  props: { paper: Object },
  setup(props) {
    const paper = props.paper, draft = paper.draft
    function input(id, label, key, shares = false) {
      return h('label', { for: id }, [label, h('input', { id, type: 'number', min: shares ? 1 : 0,
        step: shares ? 1 : 'any', value: draft[key], onInput: e => { draft[key] = e.target.value } })])
    }
    function select(id, label, key, options) {
      return h('label', { for: id }, [label, h('select', { id, value: draft[key],
        onChange: e => { draft[key] = e.target.value } }, options.map(([value, text]) => h('option', { value }, text)))])
    }
    const types = [['market', 'Market'], ['limit', 'Limit'], ['stop', 'Stop'], ['stop_limit', 'Stop-limit']]
    return () => {
      const locked = !paper.state || !paper.tradeable || paper.busy
      const protectedEntry = draft.stopLossMode !== 'none' || draft.takeProfitEnabled
      return h('div', { class: 'paper-order-entry' }, [
        h('div', { class: 'paper-fields' }, [
          paper.advanced ? select('paper-order-type', 'Order type', 'orderType', types) : null,
          input('paper-quantity', 'Shares', 'quantity', true),
          paper.advanced && paper.fields.stop ? input('paper-stop-price', 'Stop price ($)', 'stopPrice') : null,
          paper.advanced && paper.fields.limit ? input('paper-limit-price', 'Limit price ($)', 'limitPrice') : null,
        ]),
        paper.advanced ? h('details', { class: 'paper-protection' }, [
          h('summary', protectedEntry ? 'Protection on' : 'Protection'),
          h('div', { class: 'paper-fields' }, [
            select('paper-loss-mode', 'Stop-loss', 'stopLossMode', [['none', 'None'], ['fixed', 'Fixed price'], ['trailing', 'Trailing']]),
            h('label', { class: 'paper-check' }, [h('input', { id: 'paper-enable-target', type: 'checkbox',
              checked: draft.takeProfitEnabled, onChange: e => { draft.takeProfitEnabled = e.target.checked } }), 'Take-profit']),
            paper.fields.fixedStop ? input('paper-stop-loss', 'Stop-loss price ($)', 'stopLoss') : null,
            paper.fields.trailing ? select('paper-trailing-mode', 'Trail by', 'trailingMode',
              [['dollars', 'Dollars'], ['percent', 'Percentage']]) : null,
            paper.fields.trailing ? input('paper-trailing-distance',
              draft.trailingMode === 'percent' ? 'Distance (%)' : 'Distance ($)', 'trailingDistance') : null,
            paper.fields.takeProfit ? input('paper-take-profit', 'Take-profit price ($)', 'takeProfit') : null,
          ]),
        ]) : null,
        h('div', { class: 'paper-actions' }, [
          ...[['buy', 'Buy shares'], ['sell', 'Sell shares'], ['close', 'Close position']].map(([action, label]) =>
            h('button', { class: [action, 'control-icon'], 'aria-label': label, disabled: locked || (action === 'sell' && protectedEntry),
              title: action === 'sell' && protectedEntry ? 'Clear entry protection to submit a sell order' : label,
              onClick: () => paper.send(action) }, controlIcon(action))),
        ]),
        paper.message ? h('p', { id: 'paper-result', role: 'status' }, paper.message) : null,
      ])
    }
  },
}
