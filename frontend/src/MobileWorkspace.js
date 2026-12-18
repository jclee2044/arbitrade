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

export function mobileSlideDirection(from, to) {
  return Math.sign(tabValues.indexOf(from) - tabValues.indexOf(to))
}

const swipeEdge = 24
const edgeDestinations = {
  watchlist: { right: 'chart' },
  chart: { left: 'watchlist', right: 'ai' },
  ai: { left: 'chart', right: 'backtest' },
  analysis: { left: 'ai' },
  backtest: { left: 'ai' },
}

export function useMobileEdgeSwipe(activePage, navigate) {
  let origin = null
  function reset() { origin = null }
  function selectingText() {
    return (origin.page === 'ai' || origin.page === 'analysis') && window.getSelection()?.type === 'Range'
  }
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
      if (page === 'analysis' && event.target.closest('.chat-composer, .analysis-height-grip, .analysis-chart-swipe')) return
      origin = { x, y, page, destination, direction: side === 'left' ? 1 : -1 }
      // Reserve single touches on the canvas edge before the plot starts a pan or a candle hold.
      if (page === 'chart' && event.target.closest('.chart')) event.stopPropagation()
    },
    onTouchmoveCapture(event) {
      if (!origin) return
      if (!event.cancelable || event.touches.length !== 1 || origin.page !== activePage() || selectingText()) return reset()
      const { inward, vertical } = travel(event.touches[0])
      if (Math.max(Math.abs(inward), vertical) < 8) return
      if (inward <= vertical * 1.5) return reset()
      event.preventDefault()
    },
    onTouchendCapture(event) {
      if (!origin || event.touches.length || origin.page !== activePage() || selectingText()) return reset()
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
const starredPath = '/api/starred-charts'
function legacyStarred() {
  try {
    const saved = localStorage.getItem(storageKey)
    const entries = Object.entries(JSON.parse(saved) ?? {}).filter(([, value]) => typeof value === 'boolean')
    return { saved, entries }
  } catch { return { saved: null, entries: [] } }
}

export function useStarredCharts(market, mobile) {
  const favorites = ref(Object.fromEntries(legacyStarred().entries))
  const message = ref('')
  const saving = ref(false)
  const ready = ref(false)
  let refreshing = false
  let revision = 0
  const chartAlerts = useChartAlerts(market, mobile)

  async function request(path = '', method = 'GET', body) {
    const response = await fetch(starredPath + path, {
      method, cache: 'no-store', signal: AbortSignal.timeout(5000),
      headers: body && { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error('Starred charts request failed')
    const symbols = await response.json()
    return Object.fromEntries(symbols.map(symbol => [symbol, false]))
  }

  async function sync() {
    if (refreshing || saving.value) return
    refreshing = true
    const startedAt = revision
    try {
      const { saved, entries } = legacyStarred()
      const synced = entries.length ? await request('/import', 'POST', entries.map(([symbol]) => symbol)) : await request()
      // A successful import can consume this copy. Keep a newer legacy write for the next refresh.
      try { if (saved !== null && localStorage.getItem(storageKey) === saved) localStorage.removeItem(storageKey) } catch {}
      if (startedAt !== revision) return
      favorites.value = synced
      ready.value = true
      message.value = ''
    } catch {
      if (!ready.value) message.value = 'Could not sync Starred. Retrying…'
    } finally {
      refreshing = false
    }
  }

  async function setStarred(symbol, starred) {
    saving.value = true
    revision++
    try {
      favorites.value = await request('/' + encodeURIComponent(symbol), 'PUT', { starred })
      message.value = ''
    } catch {
      message.value = 'Could not update Starred. Try again.'
    } finally {
      saving.value = false
    }
  }

  function remove(symbol, label) {
    if (saving.value || !ready.value || !Object.hasOwn(favorites.value, symbol)) return false
    if (!window.confirm('Remove ' + label + ' from Starred?')) return false
    void setStarred(symbol, false)
    return true
  }

  function toggle(label, symbol) {
    if (saving.value || !ready.value) return
    if (Object.hasOwn(favorites.value, symbol)) remove(symbol, label)
    else void setStarred(symbol, true)
  }

  void sync()
  const timer = window.setInterval(() => { if (!document.hidden) void sync() }, 5000)
  document.addEventListener('visibilitychange', sync)
  window.addEventListener('focus', sync)
  onBeforeUnmount(() => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', sync)
    window.removeEventListener('focus', sync)
  })
  watch([() => market.symbol, () => market.timeframe, () => market.mode, mobile], () => { message.value = '' })
  function controls(label, symbol = market.symbol) {
    const favorite = Object.hasOwn(favorites.value, symbol)
    return h('div', { class: 'chart-star-actions' }, [
      h('button', { type: 'button', 'aria-label': 'Star ' + label, 'aria-pressed': favorite,
        disabled: !ready.value || saving.value,
        title: (favorite ? 'Remove from' : 'Add to') + ' Starred',
        onClick: () => toggle(label, symbol) }, icon('favorite', favorite)),
      mobile.value && market.mode === 'live' ? chartAlerts(icon('bell')) : null,
    ])
  }
  return { favorites, controls, message, ready }
}

export function usePhoneTouch(workspace, refreshWorkspace) {
  const refreshing = ref(false)
  const pull = ref(0)
  const style = document.getElementById('app').style
  let distance = 0
  let origin, frame, stopWaiting, timeout
  function paint(position, opacity = 1) {
    distance = position
    const offset = Math.round(position * .74)
    style.setProperty('--refresh-offset', offset + 'px')
    style.setProperty('--refresh-opacity', opacity)
  }
  function reset() {
    origin = null
    if (!refreshing.value && pull.value && !frame) settle()
  }
  function start(event) {
    if (event.touches.length !== 1) return reset()
    if (refreshing.value || !workspace.value?.mobile || workspace.value?.sheetOpen ||
        !event.target.closest('.masthead, .pull-reveal')) return
    const { clientX: x, clientY: y } = event.touches[0]
    origin = { x, y, moved: false, distance: 0 }
  }
  function move(event) {
    if (!origin) return
    if (!workspace.value?.mobile || workspace.value?.sheetOpen || event.touches.length !== 1 ||
        !event.cancelable) return reset()
    const { clientX, clientY } = event.touches[0]
    const dy = clientY - origin.y
    if (!origin.moved) {
      const dx = Math.abs(clientX - origin.x)
      if (dx > 18 && dx > dy) return reset()
      if (dy <= 8) return
      if (frame) {
        cancelAnimationFrame(frame)
        frame = null
      }
      origin.moved = true
      origin.distance = distance
    }
    event.preventDefault()
    pull.value = Math.max(0, Math.min(90, origin.distance + dy))
    paint(pull.value)
  }
  async function finish() {
    if (!origin) return
    if (!origin.moved || !workspace.value?.mobile || workspace.value?.sheetOpen || pull.value < 72) return reset()
    origin = null
    refreshing.value = true
    let reloading
    try {
      reloading = await refreshWorkspace()
    } catch {
      settle()
      return
    }
    await nextTick()
    // Give the replacement chart or page time to load, then release the tray.
    timeout = setTimeout(settle, 4000)
    if (reloading) return
    stopWaiting = watch(() => workspace.value?.refreshReady, ready => { if (ready) settle() })
    if (workspace.value?.refreshReady) settle()
  }
  function settle() {
    stopWaiting?.()
    clearTimeout(timeout)
    if (frame) cancelAnimationFrame(frame)
    const from = distance
    function complete() {
      frame = null
      paint(0)
      pull.value = 0
      refreshing.value = false
    }
    if (!from || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return complete()
    // Paint the tray, workspace and wheel from one position on each frame.
    const started = performance.now()
    function step(now) {
      const progress = Math.max(0, (now - started) / 380)
      if (progress >= 1) return complete()
      paint(from * (1 - progress) ** 3, Math.max(0, 1 - progress / .8))
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }
  function cancelHiddenPull() {
    if (document.hidden) reset()
  }
  const listeners = { touchstart: start, touchmove: move, touchend: finish, touchcancel: reset }
  for (const [type, fn] of Object.entries(listeners)) document.addEventListener(type, fn, { capture: true, passive: false })
  document.addEventListener('visibilitychange', cancelHiddenPull)
  onBeforeUnmount(() => {
    stopWaiting?.()
    clearTimeout(timeout)
    if (frame) cancelAnimationFrame(frame)
    style.removeProperty('--refresh-offset')
    style.removeProperty('--refresh-opacity')
    for (const [type, fn] of Object.entries(listeners)) document.removeEventListener(type, fn, true)
    document.removeEventListener('visibilitychange', cancelHiddenPull)
  })
  return { pull, refreshing }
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
