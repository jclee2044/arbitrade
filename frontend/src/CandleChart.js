import DrawingLayer from './DrawingLayer.js'
import MarketStructureLayer from './MarketStructureLayer.js'
import RelativeStrengthLayer from './RelativeStrengthLayer.js'
import { h, ref } from 'vue'
import { inlineDate } from './display-time.js'
import { formatEastern, formatEasternTimestamp, price } from './chart-data.js'
import { studySwatch } from './chart-studies.js'

const ReceiptTimeInput = {
  props: { value: String },
  emits: ['edit'],
  setup(props, { emit }) {
    const editing = ref(false)
    return () => {
      const label = /(?:Z|[+-]\d{2}:\d{2})$/.test(props.value) ? formatEasternTimestamp(props.value) : '—'
      return h('input', {
        value: editing.value || label === '—' ? props.value : label,
        placeholder: 'YYYY-MM-DDTHH:mm:ss±HH:mm', 'aria-describedby': 'replay-offset',
        onFocus: event => {
          // Select the full receipt so typing or pasting can replace it in one operation.
          event.currentTarget.value = props.value ?? ''
          event.currentTarget.select()
          editing.value = true
        },
        onBlur: () => { editing.value = false },
        onInput: event => emit('edit', event.target.value),
      })
    }
  },
}

function receiptTime(stamp) {
  return h('time', { datetime: stamp }, formatEasternTimestamp(stamp))
}

function replayControls(m) {
  return h('section', { class: 'replay-controls', 'aria-label': 'Recorded observations' }, [
    h('div', { class: 'replay-fields' }, [
      h('label', { for: 'replay-symbol' }, ['Saved symbol', h('select', { id: 'replay-symbol', value: m.replaySymbol,
        onChange: e => m.chooseSymbol(e.target.value) }, [
          ...(!m.saved.some(item => item.symbol === m.replaySymbol) ? [h('option', { value: m.replaySymbol }, m.replaySymbol)] : []),
          ...m.saved.map(item => h('option', { value: item.symbol }, item.symbol)),
        ])]),
      ...[['start', 'From'], ['end', 'Through']].map(([key, label]) => h('label', { for: 'replay-' + key }, [
        label + ' · receipt time (ET)', h(ReceiptTimeInput, { id: 'replay-' + key, value: m[key],
          onEdit: value => { m[key] = value } }),
      ])),
    ]),
    h('p', { id: 'replay-offset', class: 'fine-print' }, 'Use -04:00 for daylight time or -05:00 for standard time.'),
    h('div', { class: 'actions' }, [
      h('button', { onClick: m.connect }, 'Load / restart replay'),
      h('button', { disabled: m.waiting || !m.replay || m.replay.done, onClick: m.next }, 'Next observation'),
      h('button', { class: 'primary', disabled: !m.replay || m.replay.done, onClick: m.togglePlayback }, m.playing ? 'Pause replay' : 'Play replay'),
    ]),
    m.replay ? h('p', { id: 'replay-status' }, m.replay.message || `${m.replay.position} / ${m.replay.total} receipts${m.replay.done ? ' · Finished' : ''}`) : null,
    m.replay?.current ? h('p', { id: 'replay-time', class: 'fine-print' }, [
      'Replaying observation: ', m.replay.current.source_time_utc ? receiptTime(m.replay.current.source_time_utc) : 'Unknown source time',
      ' · Received: ', receiptTime(m.replay.current.received_at_utc),
    ]) : null,
  ])
}

function hoverCard(m, mobile) {
  const bar = m.hoveredCandle
  if (!bar) return null
  if (mobile && m.hover.clientY == null) return null
  const phase = m.coverage[bar.time]?.session_phase
  const rows = [['Open', price(bar.open)], ['High', price(bar.high)], ['Low', price(bar.low)], ['Close', price(bar.close)],
    ...(bar.volume == null ? [] : [[m.coverage[bar.time]?.volume_provenance === 'yahoo_quote_counter'
      ? 'Observed volume' : 'Volume', bar.volume.toLocaleString('en-US')]])]
  const style = mobile
    ? { '--contact-x': `${m.hover.clientX}px`, '--contact-y': `${m.hover.clientY}px` }
    : { left: `clamp(4px, ${m.hover.x + 14}px, calc(100% - 178px))`,
      top: `clamp(4px, ${m.hover.y + 14}px, calc(100% - 166px))` }
  return h('div', { class: ['hover-card', mobile && 'hover-card-mobile'], 'aria-hidden': 'true', style }, [
    h('strong', formatEastern(bar.time)),
    phase ? h('div', phase === 'premarket' ? 'Premarket' : 'After hours') : null,
    h('dl', { class: 'facts' }, rows.flatMap(([key, value]) => [h('dt', key), h('dd', value)])),
  ])
}

// Keep an accessible equivalent of the canvas marks without rebuilding its
// rows when a crosshair or the live clock changes.
const ExecutionDescriptions = {
  props: { groups: Array, clipped: Array },
  setup(props) {
    return () => [
      props.groups.length ? h('table', { id: 'paper-executions', class: 'sr-only' }, [
        h('caption', 'Paper executions by candle'),
        h('thead', [h('tr', ['Candle (ET)', 'Buy executions', 'Sell executions'].map(text => h('th', text)))]),
        h('tbody', props.groups.map(group => h('tr', { key: group.time, 'data-execution-time': group.time }, [
          h('th', { scope: 'row' }, formatEastern(group.time)), h('td', group.buy), h('td', group.sell),
        ]))),
      ]) : null,
      props.clipped.length ? h('details', { id: 'paper-execution-clipping', class: 'fine-print' }, [
        h('summary', props.clipped.length === 1
          ? `Stack extends beyond pane · ${props.clipped[0].count} ${props.clipped[0].side} executions`
          : `${props.clipped.length} stacks extend beyond pane · execution counts`),
        h('ul', props.clipped.map(stack => h('li', { key: `${stack.time}-${stack.side}` },
          `${formatEastern(stack.time)} · ${stack.count} ${stack.side} executions`))),
      ]) : null,
    ]
  },
}

export default {
  props: { market: Object, chartHost: Function, drawingOpen: Boolean, mobile: Boolean, comparison: Boolean },
  setup(props) {
    return () => {
      const m = props.market
      const last = m.latest
      const title = props.comparison ? 'comparison-chart-title' : 'chart-title'
      const dates = m.viewedDates
      const rangeId = title + '-range'
      const description = [dates && rangeId, m.executionGroups?.length && 'paper-executions'].filter(Boolean).join(' ')
      return h('section', { class: 'market-column', 'aria-labelledby': title }, [
        h('h2', { id: title, class: 'sr-only' }, `${m.mode === 'replay' ? 'Replay · ' : ''}${m.symbol} · ${m.timeframe} candles`),
        dates ? h('p', { id: rangeId, class: 'sr-only chart-visible-range' }, ['Visible from ',
          h('time', { datetime: new Date(dates.from * 1000).toISOString() }, inlineDate(formatEastern(dates.from))), ' through ',
          h('time', { datetime: new Date(dates.to * 1000).toISOString() }, inlineDate(formatEastern(dates.to))),
        ]) : null,
        m.mode === 'replay' ? replayControls(m) : null,
        h('div', { class: 'overlay-legend', role: 'group', 'aria-label': 'Plotted indicators' }, m.chartStudies.map(item =>
          h('span', studySwatch(item), item.name))),
        h('div', { class: 'plot-wrap' }, [
          h('div', { ref: props.chartHost, class: 'chart', role: 'img',
            'aria-describedby': description || undefined,
            'aria-label': `${m.symbol} candlesticks with ${m.relativeStrengthEnabled ? 'relative strength and ' : ''}aligned volume below. ${props.mobile
              ? 'Drag to pan. Hold for half a second to see a candle’s open, high, low and close. ' +
                (m.mode === 'live' ? 'Double-tap the candlesticks to select the ticker for replacement. ' : '') +
                'For exact crosshair time and price, double-tap and keep your finger down on the second tap.'
              : 'Hover for values or click a candle to select it.'}` }),
          h(RelativeStrengthLayer, { market: m }),
          h(MarketStructureLayer, { market: m }),
          h(DrawingLayer, { market: m, active: props.drawingOpen, mobile: props.mobile }),
          m.chartPreviewAt ? h('p', { class: 'chart-preview', role: 'status' },
            'Cached chart as of ' + inlineDate(formatEasternTimestamp(m.chartPreviewAt)) + ' · Awaiting verification') : null,
          m.failure ? h('p', { class: 'chart-empty chart-error', role: 'alert' }, m.failure)
            : !last ? h('p', { class: 'chart-empty' }, m.mode === 'replay' ? 'No candles at this replay step.' :
              m.chartVerified ? 'No stored or live observations available.' : m.transport.startsWith('Disconnected') ? m.transport :
                'Waiting for stored or live observations.') : null,
          props.mobile ? null : hoverCard(m, false),
        ]),
        props.mobile ? hoverCard(m, true) : null,
        h(ExecutionDescriptions, { groups: m.executionGroups, clipped: m.clippedExecutions }),
      ])
    }
  },
}
