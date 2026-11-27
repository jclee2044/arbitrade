import { computed, h, ref, withDirectives } from 'vue'
import roster from './watchlist-roster.json' with { type: 'json' }

import { quoteText, changeColor, useWatchlistQuotes } from './watchlist-quotes.js'
import { formatEasternTimestamp } from './chart-data.js'

const fields = ['price', 'openChange', 'previousChange', 'volume', 'rvol']
const headers = ['ΔOpen', 'ΔPrev', 'Vol', 'RVOL']
const descriptions = ['Change since the regular-session open', 'Change since the previous close',
  'Shares traded this session', 'Volume relative to the same time over the prior 10 sessions']

// Use the preferred type size unless the rendered values need a tighter fit.
function fitTable(group) {
  if (group.closest('[inert]')) return
  // Both side borders are 1px. Keep fractional grid widths when measuring.
  const available = group.getBoundingClientRect().width - 2 * group.clientLeft
  if (available < 100) return
  const table = group.querySelector('table')
  table.style.removeProperty('font-size')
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

function section(title, headings, rows) {
  return withDirectives(h('section', { class: 'watch-group', 'aria-label': title }, [
    h('h3', title),
    h('table', { 'aria-label': title }, [
      h('thead', h('tr', [...headings, ...headers].map((name, i) =>
        h('th', { scope: 'col', title: descriptions[i - 2] }, name)))),
      h('tbody', rows),
    ]),
  ]), [[fitWatchGroup]])
}

export default {
  props: { selected: String, active: Boolean, mode: String },
  emits: ['open'],
  setup(props, { emit }) {
    const expanded = ref(new Set(['XLK']))
    const requested = computed(() => {
      if (!props.active || props.mode !== 'live') return ''
      return [...roster.market, ...roster.sectors.flatMap(group =>
        expanded.value.has(group.symbol) ? [group, ...group.stocks] : [group]), ...roster.benchmarks]
        .map(item => item.symbol).join(',')
    })
    const { quotes } = useWatchlistQuotes(requested)
    function toggle(symbol) {
      if (expanded.value.has(symbol)) expanded.value.delete(symbol)
      else expanded.value.add(symbol)
    }
    function row(item, child = false, last = false) {
      const label = item.label || item.symbol
      const quote = props.mode === 'live' ? quotes.value[item.symbol] : null
      const asOf = quote?.asOf ? formatEasternTimestamp(quote.asOf) : ''
      const open = () => emit('open', item)
      const button = h('button', { type: 'button', class: 'watch-name', title: item.name || item.symbol,
        'aria-label': 'Open ' + label + ' chart', onClick: event => { event.stopPropagation(); open() } }, label)
      let arrow
      if (item.stocks) {
        const isOpen = expanded.value.has(item.symbol)
        arrow = h('button', { type: 'button', class: 'watch-arrow', 'aria-expanded': isOpen,
          'aria-label': (isOpen ? 'Collapse ' : 'Expand ') + label, onClick: event => {
            event.stopPropagation()
            toggle(item.symbol)
          } }, isOpen ? '▾' : '▸')
      }
      return h('tr', { key: item.symbol, 'data-symbol': item.symbol, onClick: item.stocks ? () => toggle(item.symbol) : open, title: asOf || undefined,
        class: { 'watch-parent': item.stocks, 'watch-child': child, 'watch-last': last,
          'watch-selected': props.selected === item.symbol } }, [
        h('th', { scope: 'row' }, [arrow, button]),
        ...fields.map(key => h('td', {
          key,
          class: key === 'openChange' || key === 'previousChange' ? changeColor(quote?.[key]) : undefined,
          title: key === 'rvol' && quote?.rvolAsOf ? 'Volume comparison through ' + formatEasternTimestamp(quote.rvolAsOf) : undefined,
        }, quoteText(key, quote?.[key]))),
      ])
    }
    return () => [
      props.mode === 'replay' ? h('p', { class: 'watch-status' }, 'Session quotes are available in Live mode.') : null,
      section('Market', ['Index', 'Level'], roster.market.map(item => row(item))),
      section('Sector', ['Name', 'Price'], roster.sectors.flatMap(group => [
        row(group), ...(expanded.value.has(group.symbol) ? group.stocks.map((item, i) =>
          row(item, true, i === group.stocks.length - 1)) : []),
      ])),
      section('Benchmark ETFs', ['Ticker', 'Price'], roster.benchmarks.map(item => row(item))),
    ]
  },
}
