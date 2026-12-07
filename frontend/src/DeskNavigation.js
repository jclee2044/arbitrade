import { controlIcon } from './control-icon.js'
import { h } from 'vue'

function icon(path) {
  return h('svg', { viewBox: '0 0 24 24', width: 22, height: 22, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [h('path', { d: path })])
}

export default {
  props: { mobile: Boolean, tool: String, mode: String, automationOn: Boolean, voiceOn: Boolean },
  emits: ['navigate', 'mode', 'stop', 'voice'],
  setup(props, { emit }) {
    return () => [
      h('a', { class: 'skip-link', href: '#desk' }, 'Skip to workspace'),
      h('header', { class: 'masthead' }, [
        h('h1', { class: 'app-brand' }, [
          h('a', { href: '/', 'aria-label': 'Arbitrade home', onClick: event => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            emit('navigate', 'chart')
          } }, [
            h('img', { src: props.mobile ? '/brand/arbitrade-wordmark-on-emerald.svg' : '/brand/arbitrade-wordmark.svg', alt: 'Arbitrade', width: 165, height: 36 }),
          ]),
        ]),
        h('div', { class: 'header-actions' }, [
          props.voiceOn ? h('button', { class: 'session-action control-icon active-voice', title: 'Return to voice session', 'aria-label': 'Voice active', onClick: () => emit('voice') }, controlIcon('voice')) : null,
          props.automationOn ? h('button', { class: 'session-action control-icon stop-control', title: 'Stop automation', 'aria-label': 'Stop automation', onClick: () => emit('stop') }, controlIcon('stop')) : null,
          h('label', { class: 'sr-only', for: 'mode' }, 'Market mode'),
          h('select', { id: 'mode', class: 'mode-select', value: props.mode, onChange: e => emit('mode', e.target.value) },
            [h('option', { value: 'live' }, 'Live'), h('option', { value: 'replay' }, 'Replay')]),
          h('button', { 'aria-pressed': props.tool === 'backtest',
            onClick: () => emit('navigate', props.tool === 'backtest' ? 'chart' : 'backtest') }, 'Backtest'),
          h('button', { class: 'paper-entry primary', 'aria-expanded': props.tool === 'paper', 'aria-controls': 'paper-workspace',
            onClick: () => emit('navigate', props.tool === 'paper' ? 'chart' : 'paper') },
          [icon('M3 7h18v12H3z M4 7V5l13-2v4 M16 12h5'), 'Trade']),
        ]),
      ]),
    ]
  },
}
