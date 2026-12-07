import { h, nextTick, ref, watch } from 'vue'
import { aiDiamond } from './ai-diamond.js'
import { movingAverageStyle, periods, timeframes } from './chart-studies.js'
import { average, formatEastern, price } from './chart-data.js'
import { structureTypes, swingStrength } from './market-structure.js'
import WatchlistPanel from './WatchlistPanel.js'
import FeedDetails from './FeedDetails.js'

function strategy(m) {
  return [
    h('h3', 'SMA crossover strategy'),
    h('form', { class: 'sma-controls', onSubmit: e => { e.preventDefault(); m.applyWindows() } }, [
      ...['short', 'long'].map(key => h('label', { for: 'sma-' + key }, [
        (key === 'short' ? 'Short' : 'Long') + ' window',
        h('input', { id: 'sma-' + key, type: 'number', min: 1, step: 1, required: true,
          value: m[key + 'Window'], onInput: e => { m[key + 'Window'] = e.target.value } }),
      ])),
      h('button', { type: 'submit' }, 'Apply SMA windows'),
    ]),
    m.settingsError ? h('p', { role: 'alert' }, m.settingsError) : null,
  ]
}

const presetFrames = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1hr', '1d': '1D', '1w': '1W' }

function presets(m, kind) {
  const title = kind.toUpperCase()
  return h('section', { class: 'study-group' }, [
    h('h3', title),
    ...Object.entries(presetFrames).map(([frame, label]) =>
      h('div', { class: 'periods', role: 'group', 'aria-label': title + ' ' + label }, [
        h('span', label),
        ...periods.map(period => h('button', {
          type: 'button', 'aria-label': title + ' ' + period + ' · ' + label,
          'aria-pressed': m.presets.some(item => item.timeframe === frame && item.type === kind && item.settings.window === period),
          disabled: m.presetSaving, style: { '--line': movingAverageStyle(kind, period).color },
          onClick: () => m.togglePreset(kind, period, frame),
        }, String(period))),
      ])),
  ])
}

function crossoverHistory(m) {
  return h('details', { class: 'confirmed-crossovers', onToggle: event => m.showCrossovers(event.currentTarget.open) }, [
    h('summary', 'Confirmed crossovers'),
    h('section', { class: 'sma-crossovers', 'aria-label': 'Confirmed SMA crossovers' }, [
      h('p', { class: 'pair-caption' }, 'SMA ' + m.appliedShort + ' and SMA ' + m.appliedLong + ' · ' + timeframes[m.timeframe]),
      m.signals.length ? h('ol', m.signals.map(row => {
        const time = Date.parse(row.timestamp) / 1000
        const upward = row.signal === 'up'
        return h('li', { key: row.timestamp }, h('button', { class: 'signal-link',
          'aria-pressed': m.pinned && m.selectedTime === time, onClick: () => m.pin(time) }, [
          h('span', { class: 'signal-heading' }, [h('strong', [h('i', { 'aria-hidden': true, class: upward ? 'up' : 'down' }, upward ? '↗' : '↘'), upward ? 'Upward' : 'Downward']),
            h('time', { datetime: row.timestamp, title: formatEastern(time) }, formatEastern(time))]),
          h('span', { class: 'signal-levels' }, ['Short ' + average(row.short), 'Long ' + average(row.long)].map(text => h('span', text))),
        ]))
      })) : h('p', { class: 'empty-signals' }, 'No confirmed crossovers in this history.'),
    ]),
    h('details', { class: 'rail-details' }, [h('summary', 'Crossover windows'), ...strategy(m)]),
    h('details', { class: 'rail-details' }, [h('summary', 'Selected candle values'),
      h('dl', { class: 'sma-values facts' }, [
        ['Short SMA', average(m.selectedAverage?.short)], ['Long SMA', average(m.selectedAverage?.long)],
        ['Confirmed crossover', m.selectedAverage?.signal || 'None'],
      ].flatMap(([label, value]) => [h('dt', label), h('dd', value)])),
    ]),
  ])
}

function structurePanel(m) {
  return h('section', { class: 'rail-details market-structure', 'aria-label': 'Smart Money Concepts indicator' }, [
    h('button', { class: 'structure-master', type: 'button', 'aria-pressed': m.structureEnabled,
      onClick: () => { m.structureEnabled = !m.structureEnabled } }, 'Smart Money Concepts'),
    h('div', { class: 'structure-toggles relative-strength-toggle' }, [
      h('button', { type: 'button', 'aria-pressed': m.relativeStrengthEnabled,
        onClick: () => { m.relativeStrengthEnabled = !m.relativeStrengthEnabled } }, 'Relative Strength'),
    ]),
    h('details', { class: 'structure-settings', hidden: !m.structureEnabled }, [
      h('summary', 'Overlays and recent signals'),
      h('div', { class: 'structure-toggles', role: 'group', 'aria-label': 'Market structure overlays' },
        [...Object.entries(structureTypes).map(([type, label]) => [type, type, label + ' (' + type + ')']),
          ['swings', 'Swings', 'Swing points']].map(([type, text, label]) => h('button', {
          type: 'button', 'aria-label': label,
          'aria-pressed': m.structureOverlays[type],
          onClick: () => { m.structureOverlays[type] = !m.structureOverlays[type] },
        }, text))),
      h('p', { class: 'pair-caption' }, `Swings use ${swingStrength} closed candles on each side. A close through the swing confirms a break.`),
      m.structureEvents.length ? h('ol', { class: 'structure-events', 'aria-label': 'Recent market structure signals' },
        m.structureEvents.slice(-20).reverse().map(event => h('li', { key: event.time },
          h('button', { class: 'signal-link', type: 'button',
            'aria-pressed': m.pinned && m.selectedTime === event.time, onClick: () => m.pin(event.time) }, [
            h('span', { class: 'signal-heading' }, [
              h('strong', (event.direction === 'bullish' ? 'Bullish ' : 'Bearish ') + event.type),
              h('span', price(event.price)),
            ]),
            h('time', { class: 'signal-levels', datetime: new Date(event.time * 1000).toISOString() }, formatEastern(event.time)),
          ])))) : h('p', { class: 'empty-signals' }, m.structureOverlays.BOS || m.structureOverlays.CHoCH
        ? 'No matching signals in the loaded candles.' : 'Turn on BOS or CHoCH to see break signals.'),
    ]),
  ])
}

const drawingIcons = {
  line: 'M6 18L18 6 M2 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0 M18 4a2 2 0 1 0 4 0a2 2 0 1 0 -4 0',
  zigzag: 'M3 18L9 6L15 16L21 5',
  freehand: 'M2 17C5 17 7 4 11 4C16 4 5 20 11 20C15 20 16 10 19 11C21 12 19 16 22 15',
  fibonacci: 'M3 4h18 M3 9h18 M3 13h18 M3 17h18 M3 20h18',
  eraser: 'M3 14l11-11a1 1 0 0 1 2 0l5 5a1 1 0 0 1 0 2L11 20H8l-5-5z M8 9l8 8 M11 20h10',
  extendedHours: 'M4 5h16v14H4z M12 5v14 M13 9l4-4 M12 14l8-8 M12 19l8-8 M17 19l3-3',
}

function drawingIcon(name) {
  return h('svg', { viewBox: '0 0 24 24', width: 21, height: 21, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  [h('path', { d: drawingIcons[name] })])
}

function drawingPanel(m) {
  function tool(name, value) {
    return h('button', {
      'aria-pressed': m.drawingTool === value, disabled: !m.latest,
      onClick: () => { m.drawingTool = m.drawingTool === value ? null : value },
    }, drawingIcons[value] ? [drawingIcon(value), name] : name)
  }
  return [
    h('div', { class: 'drawing-buttons drawing-tool-list' }, [
      tool('Trend Line', 'line'), tool('Zigzag', 'zigzag'), tool('Freehand', 'freehand'), tool('Eraser', 'eraser'),
    ]),
    h('section', { class: 'drawing-overlays', 'aria-labelledby': 'drawing-overlays-title' }, [
      h('h3', { id: 'drawing-overlays-title' }, 'Overlays'),
      h('div', { class: 'drawing-buttons drawing-tool-list' }, [
        tool('Fibonacci Retracement', 'fibonacci'),
        h('button', { class: 'extended-hours-toggle', 'aria-pressed': m.showExtendedHours,
          onClick: () => { m.showExtendedHours = !m.showExtendedHours } }, [
          drawingIcon('extendedHours'),
          'Extended Hours Shading',
        ]),
      ]),
      h('div', { role: 'group', 'aria-labelledby': 'drawing-risk-title' }, [
        h('h4', { id: 'drawing-risk-title' }, 'Risk/Reward'),
        h('div', { class: 'drawing-buttons risk-presets' }, [2, 3, 4].map(r => tool('1:' + r, r))),
      ]),
    ]),
    !m.latest ? h('p', { class: 'pair-caption' }, 'Waiting for candles.') : null,
  ]
}

const labels = { watchlist: 'Watchlist', indicators: 'Indicators', drawing: 'Drawing Tools', ai: 'AI' }

const railIcons = {
  watchlist: 'M-11 0Q0 -15 11 0Q0 15 -11 0Z M3.5 0a3.5 3.5 0 1 1 -7 0a3.5 3.5 0 1 1 7 0',
  indicators: 'M-10 -4H10 M-10 4H10 M-5 -8V0 M5 0V8',
  drawing: 'M-9 9l1-6L5-10l5 5L-3 8z M2-7l5 5',
}

function railIcon(tab) {
  if (tab === 'ai') return aiDiamond(25)
  return h('svg', { viewBox: '-13 -13 26 26', width: 25, height: 25, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [h('path', { d: railIcons[tab] })])
}

export default {
  props: { showMarketAnalysis: Boolean, market: Object, collapsed: Boolean, menu: String, parked: Boolean,
    mobile: Boolean, starred: Array, onRemoveStar: Function },
  emits: ['collapse', 'select', 'openInstrument'],
  setup(props, { emit, slots }) {
    const content = ref(null)
    watch(() => props.menu, () => { content.value.scrollTop = 0 }, { flush: 'post' })
    const tabs = Object.keys(labels)
    function select(tab) {
      emit('select', tab)
      emit('collapse', false)
    }
    function scrollFromHeader(event) {
      const pane = content.value
      if (props.collapsed || event.ctrlKey || !event.deltaY || pane.scrollHeight <= pane.clientHeight) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pane.clientHeight : 1
      pane.scrollTop += event.deltaY * unit
    }
    function tabKey(event) {
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
      event.preventDefault()
      const direction = event.key === 'ArrowRight' ? 1 : -1
      const tab = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[(tabs.indexOf(props.menu) + direction + tabs.length) % tabs.length]
      select(tab)
      nextTick(() => document.getElementById('tab-' + tab).focus())
    }
    return () => {
      const m = props.market
      return h('aside', { class: 'study-rail', 'aria-label': 'Chart tools' }, [
        slots.sheetClose?.(),
        h('div', { class: 'rail-heading', onWheel: scrollFromHeader }, [
          h('div', { class: 'rail-tabs', role: 'tablist', 'aria-label': 'Chart tools', onKeydown: tabKey }, tabs.map(tab =>
            h('button', { id: 'tab-' + tab, role: 'tab', 'aria-selected': props.menu === tab, tabindex: props.menu === tab ? 0 : -1,
              title: labels[tab], 'aria-label': labels[tab], 'aria-controls': 'rail-content', onClick: () => select(tab) }, railIcon(tab)))),
        ]),
        h('button', { class: 'collapse-rail', title: props.collapsed ? 'Expand sidebar' : 'Collapse sidebar',
          'aria-label': props.collapsed ? 'Expand sidebar' : 'Collapse sidebar', 'aria-controls': 'rail-content',
          'aria-expanded': !props.collapsed, onClick: () => emit('collapse', !props.collapsed) }, [
          h('svg', { width: 14, height: 18, viewBox: '0 0 14 18', fill: 'none', 'aria-hidden': 'true' }, [
            h('path', { d: 'M9 4L4 9l5 5', stroke: 'currentColor', 'stroke-width': 2.5,
              'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
          ]),
        ]),
        h('div', { class: 'rail-reveal', inert: props.collapsed }, [
          h('div', { ref: content, id: 'rail-content', role: 'tabpanel', 'aria-labelledby': 'tab-' + props.menu },
            h('div', { class: 'rail-viewport' }, h('div', {
              class: 'rail-track', style: { '--slide': (-100 * tabs.indexOf(props.menu)) + '%' },
            },
              tabs.map(tab => h('div', { key: tab, class: ['rail-pane', 'pane-' + tab], inert: tab !== props.menu }, tab === 'ai' ? slots.default?.() : [
                tab === 'watchlist' && props.showMarketAnalysis ? null : h('h2', labels[tab]),
                ...(tab === 'watchlist' ? [slots.watchlist?.(), props.showMarketAnalysis ? null : h(WatchlistPanel, { selected: m.symbol, mode: m.mode, active: props.menu === tab && !props.parked && !props.collapsed,
                  mobile: props.mobile, starred: props.starred, onRemoveStar: props.onRemoveStar,
                  onOpen: item => emit('openInstrument', item) })] : tab === 'drawing' ? drawingPanel(m) : [
                  structurePanel(m),
                  h('details', { class: 'moving-averages rail-details', open: true }, [
                    h('summary', 'Moving Averages'), presets(m, 'sma'), presets(m, 'ema'),
                  ]),
                  crossoverHistory(m),
                  m.indicatorError ? h('p', { role: 'alert' }, m.indicatorError) : null,
                  h(FeedDetails, { market: m }),
                ]),
              ]))))),
        ]),
      ])
    }
  },
}
