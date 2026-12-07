import { computed, h, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { aiDiamond } from './ai-diamond.js'
import { readAlertLink, useChartAlerts } from './chart-alerts.js'

import { useSlidingSelector } from './useSlidingSelector.js'

const tabs = ['Watchlist', 'Chart', 'AI', 'Backtest']
const tabValues = tabs.map(label => label.toLowerCase())
const tabStorageKey = 'arbitrade.mobile.tab'
const isMobileTab = page => tabValues.includes(page)

export function useMobileTab() {
  let saved
  try { saved = sessionStorage.getItem(tabStorageKey) } catch {}
  const tab = ref(!readAlertLink() && isMobileTab(saved) ? saved : 'chart')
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
  props: { active: String, reportOpen: Boolean }, emits: ['select'],
  setup(props, { emit }) {
    const select = tab => { if (tab !== props.active || props.reportOpen) emit('select', tab) }
    const { preview, drag } = useSlidingSelector(select, { horizontalOnly: true })
    return () => {
      const highlighted = preview.value ?? props.active
      return h('nav', { ...drag, class: 'mobile-nav', 'aria-label': 'Mobile workspace',
        style: { '--mobile-tab-index': tabValues.indexOf(highlighted) },
      }, tabs.map((label, index) => {
        const value = tabValues[index]
        return h('button', { value,
          'aria-current': props.active === value ? 'page' : undefined,
          'data-highlight': highlighted === value || undefined,
          onClick: event => { if (event.detail === 0) select(value) },
        }, [icon(label), label])
      }))
    }
  },
}

const mobileScreens = {
  watchlist: '.pane-watchlist',
  chart: '.market-desk',
  ai: '.pane-ai',
  report: '.market-analysis-page',
  backtest: '#backtest-workspace',
}
const screenOrder = Object.keys(mobileScreens)

export function useMobileScreenMotion(desk, activeScreen, navigate) {
  const root = document.documentElement
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let slide = null
  function clearSlide() {
    slide = null
    delete root.dataset.mobileEdgeSlide
  }
  function cancelSlide() {
    slide?.transition.skipTransition()
    clearSlide()
  }
  onBeforeUnmount(cancelSlide)
  watch(activeScreen, (screen, previous, onCleanup) => {
    if (slide?.destination === screen) return
    if (slide) cancelSlide()
    if (!screen || !previous || reducedMotion.matches) return
    const pane = desk.value?.querySelector(mobileScreens[screen])
    if (!pane) return
    const from = screenOrder.indexOf(screen) > screenOrder.indexOf(previous) ? 18 : -18
    const motion = pane.animate([{ translate: `${from}px`, opacity: .55 }, { translate: '0px', opacity: 1 }],
      { duration: 240, easing: 'cubic-bezier(.22,.68,.2,1)' })
    onCleanup(() => motion.cancel())
  }, { flush: 'post' })

  return (destination, direction) => {
    if (!document.startViewTransition || reducedMotion.matches) return navigate(destination)
    if (slide) cancelSlide()
    const previous = activeScreen.value
    root.dataset.mobileEdgeSlide = direction > 0 ? 'right' : 'left'
    const transition = document.startViewTransition(() => {
      if (slide?.transition === transition && activeScreen.value === previous) return navigate(destination)
    })
    slide = { destination, transition }
    const finish = () => { if (slide?.transition === transition) clearSlide() }
    transition.finished.then(finish, finish)
  }
}

const swipeEdge = 24
const edgeDestinations = {
  watchlist: { right: 'chart' },
  chart: { left: 'watchlist', right: 'ai' },
  ai: { left: 'chart', right: 'backtest' },
  backtest: { left: 'ai' },
}

export function useMobileEdgeSwipe(activePage, navigate) {
  let origin = null
  function reset() { origin = null }
  function travel(touch) {
    const inward = (touch.clientX - origin.x) * origin.direction
    return { inward, vertical: Math.abs(touch.clientY - origin.y) }
  }
  return {
    onTouchstartCapture(event) {
      reset()
      if (event.touches.length !== 1) return
      const page = activePage()
      const { clientX: x, clientY: y } = event.touches[0]
      const side = x <= swipeEdge ? 'left' : x >= window.innerWidth - swipeEdge ? 'right' : null
      const destination = edgeDestinations[page]?.[side]
      if (!destination) return
      if (page === 'chart' && event.target.closest('#timeframe, .drawing-layer, input, textarea, select')) return
      origin = { x, y, page, destination, direction: side === 'left' ? 1 : -1 }
      // Reserve single touches on the canvas edge before the plot starts a pan or a candle hold.
      if (page === 'chart' && event.target.closest('.chart')) event.stopPropagation()
    },
    onTouchmoveCapture(event) {
      if (!origin) return
      if (!event.cancelable || event.touches.length !== 1 || origin.page !== activePage()) return reset()
      const { inward, vertical } = travel(event.touches[0])
      if (Math.max(Math.abs(inward), vertical) < 8) return
      if (inward <= vertical * 1.5) return reset()
      event.preventDefault()
    },
    onTouchendCapture(event) {
      if (!origin || event.touches.length || origin.page !== activePage()) return reset()
      const { inward, vertical } = travel(event.changedTouches[0])
      const { destination, direction } = origin
      reset()
      if (inward < 64 || inward <= vertical * 1.5) return
      event.preventDefault()
      navigate(destination, direction)
    },
    onTouchcancelCapture: reset,
  }
}

const storageKey = 'arbitrade.mobile.favorites.v1'
function readFavorites() {
  try {
    const entries = JSON.parse(localStorage.getItem(storageKey))
    return Object.fromEntries(Object.entries(entries).filter(([, value]) => typeof value === 'boolean'))
  } catch { return {} }
}

// Keep the existing storage key so mobile stars carry over.
export function useStarredCharts(market, mobile) {
  const favorites = ref(readFavorites())
  const message = ref('')
  const favorite = computed(() => Object.hasOwn(favorites.value, market.symbol))
  const chartAlerts = useChartAlerts(market, mobile)
  function save(next) {
    favorites.value = next
    message.value = ''
    try { localStorage.setItem(storageKey, JSON.stringify(next)) }
    catch { message.value = 'Starred charts are available for this session only.' }
  }
  function toggle(label) {
    const symbol = market.symbol
    if (!favorite.value) {
      save({ ...favorites.value, [symbol]: false })
      return
    }
    if (!window.confirm('Remove ' + label + ' from Starred?')) return
    const next = { ...favorites.value }
    delete next[symbol]
    save(next)
  }
  function sync(event) {
    if (event.key === storageKey || event.key === null) favorites.value = readFavorites()
  }
  window.addEventListener('storage', sync)
  onBeforeUnmount(() => window.removeEventListener('storage', sync))
  watch([() => market.symbol, () => market.timeframe, () => market.mode, mobile], () => { message.value = '' })
  function controls(label) {
    return h('div', { class: 'chart-star-actions' }, [
      h('button', { type: 'button', 'aria-label': 'Star ' + label, 'aria-pressed': favorite.value,
        title: (favorite.value ? 'Remove from' : 'Add to') + ' Starred',
        onClick: () => toggle(label) }, icon('favorite', favorite.value)),
      mobile.value && market.mode === 'live' ? chartAlerts(icon('bell')) : null,
    ])
  }
  return { favorites, controls, message }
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

export function useSheetDismiss(onClose) {
  let drag, touchDrag, closing = false
  function sheet() { return document.querySelector('[data-tools-sheet] .study-rail, #paper-workspace:not([inert])') }
  async function close() {
    const panel = sheet()
    if (!panel || closing) return
    closing = true
    touchDrag = null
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
  function startDrag(panel, y, time) {
    return { panel, y, start: time, height: panel.offsetHeight,
      previousHeight: panel.style.getPropertyValue('--sheet-height'), moved: false }
  }
  function resizeSheet(gesture, distance, time) {
    gesture.moved = true
    gesture.lastMove = time
    gesture.panel.style.setProperty('--sheet-height', Math.max(110, gesture.height - distance) + 'px')
  }
  function isFlick(gesture, distance, time) {
    const speed = distance / Math.max(1, time - gesture.start)
    return distance >= 9 && speed >= .55 && time - gesture.lastMove < 100
  }
  function cancelDrag(gesture) {
    if (gesture?.moved) gesture.panel.style.setProperty('--sheet-height', gesture.previousHeight)
  }
  function cancelTouch() {
    cancelDrag(touchDrag)
    touchDrag = null
  }
  const touch = {
    onTouchstart(event) {
      cancelTouch()
      if (closing || event.touches.length !== 1 || event.target.closest('.sheet-grip')) return
      const { clientX, clientY } = event.touches[0]
      const backdrop = Boolean(event.target.closest('.mobile-sheet-backdrop'))
      const upperHalf = clientY < window.innerHeight / 2
      const panel = sheet()
      if (panel && (backdrop || (upperHalf && panel.contains(event.target)))) {
        touchDrag = { ...startDrag(panel, clientY, event.timeStamp), x: clientX, backdrop, upperHalf }
      }
    },
    onTouchmove(event) {
      if (!touchDrag) return
      const gesture = touchDrag
      const { clientX, clientY } = event.touches[0]
      const distance = clientY - gesture.y
      const sideways = Math.abs(clientX - gesture.x)
      if (!gesture.moved) {
        if (Math.max(Math.abs(distance), sideways) < 4) return
        // Hand upward and horizontal gestures in the sheet to native scrolling.
        if (!gesture.upperHalf || distance <= sideways) {
          if (gesture.backdrop) event.preventDefault()
          return cancelTouch()
        }
      }
      if (!event.cancelable) return cancelTouch()
      event.preventDefault()
      resizeSheet(gesture, distance, event.timeStamp)
    },
    onTouchend(event) {
      if (!touchDrag) return
      const gesture = touchDrag
      touchDrag = null
      const { clientX, clientY } = event.changedTouches[0]
      const distance = clientY - gesture.y
      if (gesture.moved || gesture.backdrop) event.preventDefault()
      const backdropTap = gesture.backdrop && !gesture.moved &&
        Math.max(Math.abs(distance), Math.abs(clientX - gesture.x)) < 4
      if (backdropTap || isFlick(gesture, distance, event.timeStamp)) close()
    },
    onTouchcancel: cancelTouch,
  }
  function handle(label, id) {
    return h('button', { class: 'sheet-grip', id, 'aria-label': label,
      onVnodeBeforeUnmount(vnode) {
        vnode.el.closest('aside')?.style.removeProperty('--sheet-height')
        drag = null
        touchDrag = null
      },
      onPointerdown(event) {
        if (closing || !event.isPrimary) return
        const panel = event.currentTarget.closest('aside')
        drag = { ...startDrag(panel, event.clientY, event.timeStamp), id: event.pointerId }
        event.currentTarget.setPointerCapture(event.pointerId)
      },
      onPointermove(event) {
        if (drag?.id !== event.pointerId) return
        const distance = event.clientY - drag.y
        if (!drag.moved && Math.abs(distance) < 4) return
        resizeSheet(drag, distance, event.timeStamp)
      },
      onPointerup(event) {
        if (drag?.id !== event.pointerId) return
        const distance = event.clientY - drag.y
        const flick = isFlick(drag, distance, event.timeStamp)
        const tap = !drag.moved && Math.abs(distance) < 4
        drag = null
        if (tap || flick) close()
      },
      onPointercancel(event) {
        if (drag?.id !== event.pointerId) return
        cancelDrag(drag)
        drag = null
      },
      onClick(event) { if (event.detail === 0) close() },
    })
  }
  return { handle, close, touch }
}
