import { computed, h, nextTick, ref, Teleport, watch, withDirectives } from 'vue'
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
  if (!table || group.closest('[inert]')) return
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

function section(title, headings, rows, action) {
  const heading = h('h3', title)
  return withDirectives(h('section', { class: 'watch-group', 'aria-label': title }, [
    action ? h('div', { class: 'watch-group-header' }, [heading, action]) : heading,
    rows.length ? h('table', { 'aria-label': title }, [
      h('thead', h('tr', [...headings, ...headers].map((name, i) =>
        h('th', { scope: 'col', title: descriptions[i - 2] }, name)))),
      h('tbody', rows),
    ]) : h('p', { class: 'watch-empty' }, 'Star a chart to add it here.'),
  ]), [[fitWatchGroup]])
}

export default {
  props: { selected: String, active: Boolean, mode: String, mobile: Boolean, starred: Array, onRemoveStar: Function },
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
    const revealed = ref(null)
    const menu = ref(null)
    const menuButton = ref(null)
    let gesture, skipClick
    watch([() => props.active, () => props.mobile], () => {
      menu.value = revealed.value = null
      gesture = skipClick = null
    })
    function closeMenu() {
      const trigger = menu.value?.trigger
      menu.value = null
      trigger?.focus({ preventScroll: true })
    }
    function showMenu(event, item, label, atPointer) {
      event.preventDefault()
      const trigger = event.currentTarget.querySelector('.watch-name') ?? event.currentTarget
      const bounds = trigger.getBoundingClientRect()
      const x = atPointer ? event.clientX : bounds.left
      const y = atPointer ? event.clientY : bounds.bottom
      menu.value = { item, label, trigger, x, y }
      nextTick(() => menuButton.value?.focus())
    }
    function startSwipe(event, symbol) {
      if (event.pointerType !== 'touch' || !event.isPrimary || event.target.closest('.watch-remove')) return
      skipClick = null
      gesture = { id: event.pointerId, symbol, x: event.clientX, y: event.clientY }
    }
    function finishSwipe(event, symbol) {
      if (gesture?.id !== event.pointerId || gesture.symbol !== symbol) return
      const dx = event.clientX - gesture.x
      const dy = event.clientY - gesture.y
      gesture = null
      if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.4) return
      skipClick = symbol
      revealed.value = dx < 0 ? symbol : null
    }
    function cancelSwipe(event) {
      if (gesture?.id === event.pointerId) gesture = null
    }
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
      const swiped = starred && revealed.value === item.symbol
      const quote = props.mode === 'live' ? quotes.value[item.symbol] : null
      const asOf = quote?.asOf ? timeLabel(quote.asOf) : ''
      const state = props.mode === 'live' && instruments.has(item.symbol) ? freshness(quote, transport.value, status.value) : null
      const details = [state?.[1], asOf && 'Price as of ' + asOf].filter(Boolean).join(' · ')
      const badge = state && h('span', { class: 'watch-freshness', role: 'img',
        'data-label': state[0], 'aria-label': details, title: details })
      function open(event) {
        if (starred && event.detail && (skipClick === item.symbol || revealed.value)) {
          if (skipClick !== item.symbol) revealed.value = null
          skipClick = null
          return
        }
        emit('open', item)
      }
      const button = h('button', { type: 'button', class: 'watch-name', title: item.name || item.symbol,
        'aria-label': 'Open ' + label + ' chart',
        onKeydown: starred && !props.mobile ? event => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) showMenu(event, item, label, false)
        } : undefined,
        onClick: event => { event.stopPropagation(); open(event) } }, label)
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
        onContextmenu: starred && !props.mobile ? event => showMenu(event, item, label, true) : undefined,
        onPointerdown: starred && props.mobile ? event => startSwipe(event, item.symbol) : undefined,
        onPointerup: starred && props.mobile ? event => finishSwipe(event, item.symbol) : undefined,
        onPointercancel: starred && props.mobile ? cancelSwipe : undefined,
        class: { 'watch-parent': parent, 'watch-child': child, 'watch-last': last, 'watch-starred': starred,
          'watch-selected': props.selected === item.symbol } }, [
        h('th', { scope: 'row' }, [arrow, button, badge]),
        ...fields.map(key => h('td', {
          key,
          class: [key === 'openChange' || key === 'previousChange' ? changeColor(quote?.[key]) : null,
            swiped && key === 'rvol' && 'watch-swiped'],
          title: key === 'volume' && quote?.volumeAsOf ? 'Volume through ' + timeLabel(quote.volumeAsOf)
            : key === 'rvol' && quote?.rvolAsOf ? 'Volume comparison through ' + timeLabel(quote.rvolAsOf)
            : key === 'price' ? details || undefined : undefined,
        }, [quoteText(key, quote?.[key]), swiped && key === 'rvol' ? h('button', {
          type: 'button', class: 'watch-remove', onClick: event => {
            event.stopPropagation()
            if (props.onRemoveStar(item.symbol, label)) revealed.value = null
          },
        }, 'Remove') : null])),
      ])
    }
    return () => [
      props.mode === 'replay' ? h('p', { class: 'watch-status' }, 'Session quotes are available in Live mode.') : null,
      section('Market', ['Index', 'Level'], roster.market.map(item => row(item))),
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
      menu.value ? h(Teleport, { to: 'body' }, h('div', {
        class: 'watch-context-layer', onPointerdown: event => {
          if (event.target === event.currentTarget) closeMenu()
        },
        onContextmenu: event => { event.preventDefault(); closeMenu() },
        onKeydown: event => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          closeMenu()
        },
      }, [h('div', { class: 'watch-context-menu', role: 'group', 'aria-label': 'Starred actions',
        style: { '--menu-x': menu.value.x + 'px', '--menu-y': menu.value.y + 'px' },
        onFocusout: event => { if (!event.currentTarget.contains(event.relatedTarget)) menu.value = null },
      }, [h('button', { ref: menuButton, type: 'button', onClick: () => {
        const { item, label } = menu.value
        props.onRemoveStar(item.symbol, label)
        closeMenu()
      } }, 'Delete')])])) : null,
    ]
  },
}
