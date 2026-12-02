import { computed, h, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { aiDiamond } from './ai-diamond.js'

import { useSlidingSelector } from './useSlidingSelector.js'

const tabs = ['Watchlist', 'Chart', 'AI', 'Backtest']
const tabStorageKey = 'arbitrade.mobile.tab'
const isMobileTab = page => tabs.some(label => label.toLowerCase() === page)

export function useMobileTab() {
  let saved
  try { saved = sessionStorage.getItem(tabStorageKey) } catch {}
  const tab = ref(isMobileTab(saved) ? saved : 'chart')
  function remember(page) {
    if (!isMobileTab(page) || page === tab.value) return
    tab.value = page
    try { sessionStorage.setItem(tabStorageKey, page) } catch {}
  }
  return { tab, remember }
}

const icons = {
  Watchlist: 'M4 6h2m3 0h11M4 12h2m3 0h11M4 18h2m3 0h11',
  Chart: 'M5 3v4m0 8v5M3 7h4v8H3zM12 5v6m0 6v4m-2-10h4v6h-4zM19 2v3m0 7v5m-2-12h4v7h-4z',
  Backtest: 'M3 9a9 9 0 1 1 0 6M3 4v5h5M7 15l3-3 3 2 4-5',
  favorite: 'm12 2 3 6.5 7 1-5 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5-5 7-1z',
  bell: 'M4 17h16c-2-2-2-4-2-7a6 6 0 0 0-12 0c0 3 0 5-2 7zm6 3a2 2 0 0 0 4 0',
}
function icon(name, filled = false) {
  if (name === 'AI') return aiDiamond(24)
  return h('svg', { viewBox: '0 0 24 24', width: 23, height: 23, fill: filled ? 'currentColor' : 'none',
    stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true },
  [h('path', { d: icons[name] })])
}

export const MobileNavigation = {
  props: { active: String }, emits: ['select'],
  setup(props, { emit }) {
    const select = tab => { if (tab !== props.active) emit('select', tab) }
    const { preview, drag } = useSlidingSelector(select, { horizontalOnly: true })
    return () => h('nav', { ...drag, class: 'mobile-nav', 'aria-label': 'Mobile workspace' }, tabs.map(label => h('button', {
        value: label.toLowerCase(),
        'aria-current': props.active === label.toLowerCase() ? 'page' : undefined,
        'data-highlight': (preview.value ?? props.active) === label.toLowerCase() || undefined,
        onClick: event => { if (event.detail === 0) select(label.toLowerCase()) },
      }, [icon(label), label])))
  },
}

const storageKey = 'arbitrade.mobile.favorites.v1'
function readFavorites() {
  try {
    const entries = JSON.parse(localStorage.getItem(storageKey))
    return Object.fromEntries(Object.entries(entries).filter(([, value]) => typeof value === 'boolean'))
  } catch { return {} }
}

// Keep the existing storage key so mobile stars and candle alerts carry over.
export function useStarredCharts(market, mobile) {
  const favorites = ref(readFavorites())
  const message = ref('')
  const favorite = computed(() => Object.hasOwn(favorites.value, market.symbol))
  function save(next) {
    favorites.value = next
    message.value = ''
    try { localStorage.setItem(storageKey, JSON.stringify(next)) }
    catch { message.value = 'Starred charts are available for this session only.' }
  }
  function remove(symbol, label) {
    if (!Object.hasOwn(favorites.value, symbol) || !window.confirm('Remove ' + label + ' from Starred?')) return false
    const next = { ...favorites.value }
    delete next[symbol]
    save(next)
    return true
  }
  function toggle(label) {
    if (favorite.value) remove(market.symbol, label)
    else save({ ...favorites.value, [market.symbol]: false })
  }
  function sync(event) {
    if (event.key === storageKey || event.key === null) favorites.value = readFavorites()
  }
  window.addEventListener('storage', sync)
  onBeforeUnmount(() => window.removeEventListener('storage', sync))
  watch([() => market.symbol, () => market.timeframe, () => market.mode, mobile], () => { message.value = '' })
  watch(() => [market.symbol, market.timeframe, market.latest?.time, market.chartVerified, market.mode], (now, prev) => {
    const [symbol, interval, time, verified, mode] = now
    if (mobile.value && favorites.value[symbol] === true && mode === 'live' && prev[4] === mode &&
      verified && prev[3] && symbol === prev[0] && interval === prev[1] && time > prev[2]) {
      message.value = symbol + ' · New ' + interval + ' candle'
    }
  })
  function controls(label) {
    return h('div', { class: 'chart-star-actions' }, [
      h('button', { type: 'button', 'aria-label': 'Star ' + label, 'aria-pressed': favorite.value,
        title: (favorite.value ? 'Remove from' : 'Add to') + ' Starred',
        onClick: () => toggle(label) }, icon('favorite', favorite.value)),
      mobile.value ? h('button', { type: 'button', 'aria-label': 'New candle notifications for ' + market.symbol,
        title: 'Notify in this app when the open starred chart starts a new candle',
        disabled: !favorite.value, 'aria-pressed': favorites.value[market.symbol] === true,
        onClick: () => save({ ...favorites.value, [market.symbol]: !favorites.value[market.symbol] }),
      }, icon('bell')) : null,
    ])
  }
  return { favorites, controls, message, remove }
}

export function usePhoneTouch(workspace, refreshWorkspace) {
  const refreshing = ref(false)
  const pull = ref(0)
  const strip = ref(null)
  let origin, closing, fade, stopWaiting, timeout
  function reset() {
    if (refreshing.value) return
    origin = null
    pull.value = 0
  }
  function start(event) {
    if (refreshing.value) return
    reset()
    if (!workspace.value?.mobile || workspace.value?.sheetOpen || workspace.value.desk?.scrollTop > 0 || event.touches.length !== 1 ||
        !event.target.closest('.masthead')) return
    const { clientX: x, clientY: y } = event.touches[0]
    origin = { x, y }
  }
  function move(event) {
    if (!workspace.value?.mobile || refreshing.value) return
    if (event.touches.length > 1) {
      reset()
      event.preventDefault()
      return
    }
    if (!origin) return
    const { clientX, clientY } = event.touches[0]
    const dy = clientY - origin.y
    if (Math.abs(clientX - origin.x) > 18 && Math.abs(clientX - origin.x) > dy) return reset()
    if (dy <= 8) pull.value = 0
    else {
      event.preventDefault()
      pull.value = Math.min(90, dy)
    }
  }
  async function finish() {
    if (refreshing.value || !origin) return
    if (!workspace.value?.mobile || pull.value < 72) return reset()
    origin = null
    refreshing.value = true
    if (await refreshWorkspace()) return
    await nextTick()
    // Keep the original wheel at the release height until the new chart is ready.
    timeout = setTimeout(settle, 4000)
    stopWaiting = watch(() => workspace.value?.refreshReady, ready => { if (ready) settle() })
    if (workspace.value?.refreshReady) settle()
  }
  function settle() {
    stopWaiting?.()
    clearTimeout(timeout)
    if (!strip.value) { refreshing.value = false; pull.value = 0; return }
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 380
    const timing = { duration, easing: 'cubic-bezier(.32,0,.18,1)', fill: 'forwards' }
    closing = strip.value.animate([{ height: strip.value.getBoundingClientRect().height + 'px' }, { height: '0px' }], timing)
    fade = strip.value.querySelector('.pull-wheel-fade').animate([
      { opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.55)', offset: .8 },
      { opacity: 0, transform: 'scale(.55)' },
    ], timing)
    pull.value = 0
    closing.onfinish = () => {
      refreshing.value = false
      closing.cancel()
      fade.cancel()
    }
  }
  function preventSelection(event) { if (workspace.value?.mobile) event.preventDefault() }
  const listeners = { touchstart: start, touchmove: move, touchend: finish, touchcancel: reset, selectstart: preventSelection }
  for (const [type, fn] of Object.entries(listeners)) document.addEventListener(type, fn, { capture: true, passive: false })
  onBeforeUnmount(() => {
    stopWaiting?.()
    clearTimeout(timeout)
    fade?.cancel()
    closing?.cancel()
    for (const [type, fn] of Object.entries(listeners)) document.removeEventListener(type, fn, true)
  })
  return { pull, refreshing, strip }
}

// Drive all three phone sheets from their grab area. The contents keep native scrolling.
export function useSheetDismiss(onClose) {
  let drag, closing = false
  function sheet() { return document.querySelector('[data-tools-sheet] .study-rail, #paper-workspace:not([inert])') }
  async function close() {
    const panel = sheet()
    if (!panel || closing) return
    closing = true
    const end = panel.offsetHeight
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const motion = panel.animate([{ translate: '0 0px' }, { translate: '0 ' + end + 'px' }],
      { duration: reduced ? 0 : 210, easing: 'cubic-bezier(.22,.7,.22,1)', fill: 'forwards' })
    document.querySelector('.mobile-sheet-backdrop')?.animate([{opacity:1},{opacity:0}],
      { duration: reduced ? 0 : 210, fill:'forwards' })
    await motion.finished
    // The panel is already offscreen. Apply the parked state without a second exit.
    panel.style.transition = 'none'
    await onClose()
    panel.getBoundingClientRect()
    panel.style.removeProperty('transition')
    motion.cancel()
    panel.style.removeProperty('--sheet-height')
    closing = false
  }
  function handle(label, id) {
    return h('button', { class: 'sheet-grip', id, 'aria-label': label,
      onVnodeBeforeUnmount(vnode) {
        vnode.el.closest('aside')?.style.removeProperty('--sheet-height')
        drag = null
      },
      onPointerdown(event) {
        if (closing || !event.isPrimary) return
        const panel = event.currentTarget.closest('aside')
        drag = { panel, id: event.pointerId, y: event.clientY, start: event.timeStamp,
          height: panel.offsetHeight, previousHeight: panel.style.getPropertyValue('--sheet-height'), moved: false }
        event.currentTarget.setPointerCapture(event.pointerId)
      },
      onPointermove(event) {
        if (drag?.id !== event.pointerId) return
        const distance = event.clientY - drag.y
        if (!drag.moved && Math.abs(distance) < 4) return
        drag.moved = true
        drag.lastMove = event.timeStamp
        drag.panel.style.setProperty('--sheet-height', Math.max(110, drag.height - distance) + 'px')
      },
      onPointerup(event) {
        if (drag?.id !== event.pointerId) return
        const distance = event.clientY - drag.y
        const speed = distance / Math.max(1, event.timeStamp - drag.start)
        const flick = distance >= 9 && speed >= .55 && event.timeStamp - drag.lastMove < 100
        const tap = !drag.moved && Math.abs(distance) < 4
        drag = null
        if (tap || flick) close()
      },
      onPointercancel(event) {
        if (drag?.id !== event.pointerId) return
        drag.panel.style.setProperty('--sheet-height', drag.previousHeight)
        drag = null
      },
      onClick(event) { if (event.detail === 0) close() },
    })
  }
  return { handle, close }
}
