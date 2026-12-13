import { h, nextTick, ref, watch } from 'vue'
import CandleChart from './CandleChart.js'
import { timeframes } from './chart-studies.js'
import { useSlidingSelector } from './useSlidingSelector.js'
import { requestInstrumentName } from './instrument-name.js'
import { useMarketChart } from './useMarketChart.js'

const ComparisonChart = {
  props: {
    timeframe: String, symbol: String, nameFor: Function, labelFor: Function,
    starControls: Function,
  },
  emits: ['select'],
  setup(props, { emit, expose }) {
    const host = ref(null)
    const ticker = ref(null)
    const empty = ref(null)
    const chart = useMarketChart(host, empty, empty, empty, { symbol: props.symbol, frame: props.timeframe })
    const draft = ref('')
    const providerName = ref(null)
    expose({ ticker })
    watch(() => chart.symbol, (symbol, _, onCleanup) => {
      draft.value = props.labelFor(symbol)
      providerName.value = null
      if (!props.nameFor(symbol)) requestInstrumentName(symbol, name => { providerName.value = name }, onCleanup)
    }, { immediate: true })
    watch(() => props.timeframe, frame => {
      chart.timeframe = frame
      chart.connect()
    })
    function submit() {
      const text = draft.value.trim().toUpperCase()
      draft.value = props.labelFor(chart.symbol)
      if (!/^[A-Z]{1,16}$/.test(text)) return
      emit('select', text)
    }
    watch(() => props.symbol, symbol => chart.selectInstrument(symbol))
    return () => h('div', { class: 'chart-pane comparison-pane' }, [
      h('div', { class: 'instrument' }, [
        h('form', { class: 'ticker-form', onSubmit: event => { event.preventDefault(); submit() } }, [
          h('input', { ref: ticker, type: 'text', size: 5, value: draft.value, 'aria-label': 'Comparison ticker',
            'aria-keyshortcuts': '/',
            autocomplete: 'off', autocapitalize: 'characters', spellcheck: false,
            onClick: event => event.currentTarget.select(),
            onInput: event => { draft.value = event.currentTarget.value },
            onBlur: submit }),
        ]),
        h('h2', props.nameFor(chart.symbol) ?? providerName.value ?? chart.symbol),
        props.starControls(props.labelFor(chart.symbol), chart.symbol),
      ]),
      h(CandleChart, { market: chart, chartHost: el => { host.value = el }, comparison: true }),
    ])
  },
}

export default {
  props: {
    market: Object, mobile: Boolean, symbolFor: Function, nameFor: Function, labelFor: Function,
    starControls: Function,
  },
  setup(props, { expose, slots }) {
    const open = ref(false)
    const comparison = ref(null)
    const comparisonSymbol = ref('')
    let comparisonActive = false
    const splitPercent = ref(50)
    const panes = ref(null)
    const toggle = ref(null)
    const canSplit = () => !props.mobile && props.market.mode === 'live'
    const comparisonTicker = () => canSplit() && open.value ? comparison.value?.ticker : undefined
    expose({ comparisonTicker, activeTicker: () => comparisonActive ? comparisonTicker() : undefined })

    function selectFrame(frame) {
      if (props.market.timeframe === frame) return
      props.market.timeframe = frame
      props.market.connect()
    }
    const { preview, drag } = useSlidingSelector(selectFrame)
    watch(canSplit, enabled => { if (!enabled) open.value = false })

    async function toggleSplit() {
      if (!canSplit()) return
      open.value = !open.value
      if (!open.value) return
      if (!comparisonSymbol.value || comparisonSymbol.value === props.market.symbol) {
        comparisonSymbol.value = props.market.symbol === 'AAPL' ? 'NVDA' : 'AAPL'
      }
      await nextTick()
      const field = comparisonTicker()
      field?.focus()
      field?.select()
    }

    function resize(value) {
      splitPercent.value = Math.min(70, Math.max(30, Math.round(value)))
    }
    function dragDivider(event) {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
      const box = panes.value.getBoundingClientRect()
      resize((event.clientX - box.left) * 100 / box.width)
    }
    function dividerKey(event) {
      const values = { ArrowLeft: splitPercent.value - 5, ArrowRight: splitPercent.value + 5, Home: 30, End: 70 }
      if (!Object.hasOwn(values, event.key)) return
      event.preventDefault()
      resize(values[event.key])
    }
    function selectComparison(text) {
      const symbol = props.symbolFor(text)
      if (symbol === comparisonSymbol.value) return
      comparisonSymbol.value = symbol
    }
    function rememberPane(event) {
      const pane = event.target.closest('.chart-pane')
      if (pane) comparisonActive = pane.classList.contains('comparison-pane')
    }
    function closeWithEscape(event) {
      if (event.key !== 'Escape' || !open.value || event.defaultPrevented) return
      open.value = false
      toggle.value?.focus()
    }
    function renderToolbar() {
      return h('div', { class: 'chart-toolbar' }, [
        h('div', { id: 'timeframe', ...(props.mobile ? { ...drag, style: {
          '--frames': Object.keys(timeframes).length,
          '--frame-index': Object.keys(timeframes).indexOf(preview.value ?? props.market.timeframe),
        } } : {}), role: 'group', 'aria-label': 'Candle timeframe' }, [
          h('span', 'Timeframe'), ...Object.entries(timeframes).map(([value, label]) => h('button', {
            value, 'data-frame': value, 'aria-pressed': props.market.timeframe === value,
            'data-preview': props.mobile && preview.value === value || undefined, onClick: () => selectFrame(value),
          }, label)),
        ]),
        canSplit() ? h('button', { ref: toggle, type: 'button', class: 'chart-split-toggle',
          'aria-pressed': open.value, onClick: toggleSplit }, [
          h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            'stroke-width': 1.65, 'aria-hidden': 'true' }, [
            h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
            h('path', { d: 'M12 4v16' }),
          ]),
          open.value ? 'Exit split view' : 'Split view',
        ]) : null,
      ])
    }
    return () => h('div', { class: 'chart-workspace', onKeydown: closeWithEscape }, [
      props.mobile ? null : renderToolbar(),
      h('div', { ref: panes, class: ['chart-panes', open.value && 'split-chart-panes'],
        style: open.value ? { '--split-left': splitPercent.value + '%' } : null,
        onPointerdownCapture: rememberPane, onPointermoveCapture: rememberPane,
        onWheelCapture: rememberPane, onFocusin: rememberPane }, [
        h('div', { class: 'chart-pane' }, slots.default()),
        canSplit() && open.value ? [
          h('div', { class: 'chart-split-divider', role: 'separator', 'aria-label': 'Resize chart panes', tabindex: 0,
            'aria-orientation': 'vertical', 'aria-valuemin': 30, 'aria-valuemax': 70, 'aria-valuenow': splitPercent.value,
            onPointerdown: event => {
              if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId)
            },
            onPointermove: dragDivider, onKeydown: dividerKey,
            onDblclick: () => resize(50),
          }, [h('span')]),
          h(ComparisonChart, { ref: comparison, timeframe: props.market.timeframe, symbol: comparisonSymbol.value,
            nameFor: props.nameFor, labelFor: props.labelFor,
            starControls: props.starControls, onSelect: selectComparison }),
        ] : null,
      ]),
      props.mobile ? renderToolbar() : null,
    ])
  },
}
