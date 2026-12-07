import { computed, h, ref, withDirectives } from 'vue'
import roster from './watchlist-roster.json' with { type: 'json' }

import { quoteText, changeColor, useWatchlistQuotes } from './watchlist-quotes.js'
import { formatEasternTimestamp } from './chart-data.js'

const fields = ['price', 'openChange', 'previousChange', 'volume', 'rvol']
const headers = ['ΔOpen', 'ΔPrev', 'Vol', 'RVOL']
const descriptions = ['Change since the regular-session open', 'Change since the previous close',
  'Shares traded this session', 'Volume relative to the same time over the prior 10 sessions']
const instruments = new Map([...roster.market, ...roster.benchmarks, ...roster.chartOnly,
  ...roster.sectors.flatMap(group => [group, ...group.stocks])].map(item => [item.symbol, item]))

const priceState = {
  'prior-close': ['Prior close', 'Previous session close'],
  delayed: ['Delayed', 'Delayed source price'],
  disconnected: ['Offline', 'Source feed disconnected'],
  unknown: ['?', 'Price freshness unknown'],
}

const currentSources = {'daily-close': ['Close', 'Regular-session closing price'], bar: ['Bar', 'Completed five-minute bar']}

function freshness(quote, transport, status) {
  const available = Number.isFinite(quote?.price)
  if (transport === 'waiting') return
  if (transport !== 'offline' && (quote?.awaitingRefresh || (!available && status === 'loading'))) return
  const source = available ? quote.freshness : 'unknown'
  const state = source === 'current' ? currentSources[quote.source] : priceState[source] || priceState.unknown
  if (transport === 'offline') return ['Offline', 'Quote connection lost' + (state ? ' · ' + state[1] : '')]
  if (transport === 'poll') return [state?.[0] || 'Polling', (state?.[1] || 'Quote available') + ' · Using HTTP while the quote stream reconnects']
  return state
}

// Use the preferred type size unless the rendered values need a tighter fit.
function fitTable(group) {
  const table = group.querySelector('table')
  if (!table || group.closest('[inert]:not(#app)')) return
  if (window.matchMedia('(max-width: 700px)').matches) {
    // Phone tables scroll horizontally and never need a measured font size.
    if (table.style.fontSize) table.style.removeProperty('font-size')
    return
  }
  // Both side borders are 1px. Keep fractional grid widths when measuring.
  const available = group.getBoundingClientRect().width - 2 * group.clientLeft
  if (available < 100) return
  table.style.removeProperty('font-size')
  if (getComputedStyle(group).overflowX === 'auto') return
  let width = table.getBoundingClientRect().width
  if (width <= available) return
  let size = parseFloat(getComputedStyle(table).fontSize)
  while (width > available && size > 1) {
    size = Math.max(1, size * available / width - 0.2)
    table.style.fontSize = size + 'px'
    width = table.getBoundingClientRect().width
  }
}

const fitWatchGroup = {
  mounted(group) {
    let lastWidth
    group.widthObserver = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === lastWidth) return
      lastWidth = entry.contentRect.width
      fitTable(group)
    })
    group.widthObserver.observe(group)
    fitTable(group)
  },
  updated: fitTable,
  unmounted(group) { group.widthObserver.disconnect() },
}

function section(title, headings, rows, action, openingPending) {
  const heading = h('h3', title)
  return withDirectives(h('section', { class: 'watch-group', 'aria-label': title,
    'data-opening-pending': openingPending || undefined }, [
    action ? h('div', { class: 'watch-group-header' }, [heading, action]) : heading,
    rows.length ? h('table', { 'aria-label': title }, [
      h('thead', h('tr', [...headings, ...headers].map((name, i) =>
        h('th', { scope: 'col', title: descriptions[i - 2] }, name)))),
      h('tbody', rows),
    ]) : h('p', { class: 'watch-empty' }, 'Star a chart to add it here.'),
  ]), [[fitWatchGroup]])
}

export default {
  props: { selected: String, active: Boolean, mode: String, starred: Array },
  emits: ['open'],
  setup(props, { emit }) {
    const timeLabels = new Map()
    function timeLabel(stamp) {
      if (!timeLabels.has(stamp)) {
        if (timeLabels.size >= 192) timeLabels.clear()
        timeLabels.set(stamp, formatEasternTimestamp(stamp))
      }
      return timeLabels.get(stamp)
    }
    const expanded = ref(new Set(['XLK']))
    const allExpanded = computed(() => roster.sectors.every(group => expanded.value.has(group.symbol)))
    const sectorAction = computed(() => allExpanded.value ? 'Collapse all sectors' : 'Expand all sectors')
    const requested = computed(() => {
      if (!props.active || props.mode !== 'live') return ''
      const symbols = new Set([...roster.market, ...roster.sectors.flatMap(group =>
        expanded.value.has(group.symbol) ? [group, ...group.stocks] : [group]), ...roster.benchmarks]
        .map(item => item.symbol))
      for (const symbol of props.starred) {
        if (instruments.has(symbol)) symbols.add(symbol)
      }
      return [...symbols].join(',')
    })
    const { quotes, transport, status } = useWatchlistQuotes(requested)
    function toggle(symbol) {
      if (expanded.value.has(symbol)) expanded.value.delete(symbol)
      else expanded.value.add(symbol)
    }
    function toggleAll() {
      expanded.value = new Set(allExpanded.value ? [] : roster.sectors.map(group => group.symbol))
    }
    function row(item, child = false, last = false, starred = false) {
      const label = (starred && item.stocks ? item.symbol : item.label) || item.symbol
      const parent = !starred && item.stocks
      const quote = props.mode === 'live' ? quotes.value[item.symbol] : null
      const asOf = quote?.asOf ? timeLabel(quote.asOf) : ''
      const state = props.mode === 'live' && instruments.has(item.symbol) ? freshness(quote, transport.value, status.value) : null
      const details = [state?.[1], asOf && 'Price as of ' + asOf].filter(Boolean).join(' · ')
      const badge = state && h('span', { class: 'watch-freshness', role: 'img',
        'data-label': state[0], 'aria-label': details, title: details })
      const open = () => emit('open', item)
      const button = h('button', { type: 'button', class: 'watch-name', title: item.name || item.symbol,
        'aria-label': 'Open ' + label + ' chart',
        onClick: event => { event.stopPropagation(); open() } }, label)
      let arrow
      if (parent) {
        const isOpen = expanded.value.has(item.symbol)
        arrow = h('button', { type: 'button', class: 'watch-arrow', 'aria-expanded': isOpen,
          'aria-label': (isOpen ? 'Collapse ' : 'Expand ') + label, onClick: event => {
            event.stopPropagation()
            toggle(item.symbol)
          } }, isOpen ? '▾' : '▸')
      }
      return h('tr', { key: item.symbol, 'data-symbol': item.symbol, onClick: parent ? () => toggle(item.symbol) : open, title: details || undefined,
        class: { 'watch-parent': parent, 'watch-child': child, 'watch-last': last,
          'watch-selected': props.selected === item.symbol } }, [
        h('th', { scope: 'row' }, [arrow, button, badge]),
        ...fields.map(key => h('td', {
          key,
          class: key === 'openChange' || key === 'previousChange' ? changeColor(quote?.[key]) : null,
          title: key === 'volume' && quote?.volumeAsOf ? 'Volume through ' + timeLabel(quote.volumeAsOf)
            : key === 'rvol' && quote?.rvolAsOf ? 'Volume comparison through ' + timeLabel(quote.rvolAsOf)
            : key === 'price' ? details || undefined : undefined,
        }, quoteText(key, quote?.[key]))),
      ])
    }
    return () => [
      props.mode === 'replay' ? h('p', { class: 'watch-status' }, 'Session quotes are available in Live mode.') : null,
      section('Market', ['Index', 'Level'], roster.market.map(item => row(item)), undefined,
        requested.value && (!status.value || status.value === 'loading')),
      section('Starred', ['Ticker', 'Price'], props.starred.map(symbol =>
        row(instruments.get(symbol) ?? { symbol }, false, false, true))),
      section('Sector', ['Name', 'Price'], roster.sectors.flatMap(group => [
        row(group), ...(expanded.value.has(group.symbol) ? group.stocks.map((item, i) =>
          row(item, true, i === group.stocks.length - 1)) : []),
      ]), h('button', { type: 'button', class: 'watch-sector-toggle', 'aria-label': sectorAction.value,
        title: sectorAction.value, onClick: toggleAll }, h('svg', {
        viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor',
        'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
      }, [h('path', { d: allExpanded.value ? 'm7 4 5 5 5-5m-10 16 5-5 5 5' : 'm7 10 5-5 5 5m-10 4 5 5 5-5' })]))),
      section('Benchmark ETFs', ['Ticker', 'Price'], roster.benchmarks.map(item => row(item))),
    ]
  },
}
