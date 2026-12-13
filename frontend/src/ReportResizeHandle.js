import { h, onBeforeUnmount, onMounted, ref } from 'vue'

export function readReportSize(key) {
  try {
    const size = Number(localStorage.getItem(key))
    return Number.isFinite(size) && size > 0 ? size : null
  } catch { return null }
}

export function saveReportSize(key, size) {
  try { localStorage.setItem(key, String(size)) } catch { /* The current view still retains its size. */ }
}

// The dividers share pointer capture and keyboard controls. Each panel supplies its bounds.
export const ReportResizeHandle = {
  props: {
    axis: String, label: String, controls: String, target: Function,
    bounds: Function, resize: Function, commit: Function, activate: Function,
  },
  setup(props) {
    const handle = ref(null), dragging = ref(false)
    const value = ref(0), minimum = ref(0), maximum = ref(0)
    const horizontal = props.axis === 'width'
    let target, observer, gesture

    function measure() {
      const [min, max] = props.bounds()
      minimum.value = min
      maximum.value = max
      value.value = Math.round(target.getBoundingClientRect()[props.axis])
    }
    function setSize(size) {
      const [min, max] = props.bounds()
      props.resize(Math.round(Math.max(min, Math.min(max, size))))
    }
    function position(event) { return horizontal ? event.clientX : -event.clientY }
    function start(event) {
      if (!event.isPrimary || event.button !== 0) return
      gesture = { id: event.pointerId, start: position(event), x: event.clientX,
        size: target.getBoundingClientRect()[props.axis], movedSideways: false }
      handle.value.setPointerCapture(event.pointerId)
    }
    function move(event) {
      if (gesture?.id !== event.pointerId) return
      if (Math.abs(event.clientX - gesture.x) >= 8) gesture.movedSideways = true
      const delta = position(event) - gesture.start
      if (!dragging.value && Math.abs(delta) < 2) return
      dragging.value = true
      setSize(gesture.size + delta)
    }
    function finish(event) {
      if (gesture?.id !== event.pointerId) return
      const tapped = event.type === 'pointerup' && !dragging.value && !gesture.movedSideways &&
        Math.abs(event.clientX - gesture.x) < 8 && Math.abs(position(event) - gesture.start) < 2
      if (dragging.value) props.commit()
      gesture = null
      dragging.value = false
      if (tapped) props.activate?.()
    }
    function keydown(event) {
      const [min, max] = props.bounds()
      const current = target.getBoundingClientRect()[props.axis]
      const sizes = { Home: min, End: max,
        [horizontal ? 'ArrowLeft' : 'ArrowDown']: current - 24,
        [horizontal ? 'ArrowRight' : 'ArrowUp']: current + 24 }
      if (!(event.key in sizes)) return
      event.preventDefault()
      setSize(sizes[event.key])
      props.commit()
    }
    onMounted(() => {
      target = props.target(handle.value)
      measure()
      observer = new ResizeObserver(measure)
      observer.observe(target)
      observer.observe(document.documentElement)
    })
    onBeforeUnmount(() => observer?.disconnect())

    return () => h('div', { ref: handle, role: 'separator', tabindex: 0, title: props.label,
      'aria-label': props.label, 'aria-controls': props.controls,
      'aria-orientation': horizontal ? 'vertical' : 'horizontal',
      'aria-valuemin': minimum.value, 'aria-valuemax': maximum.value, 'aria-valuenow': value.value,
      'aria-valuetext': value.value + ' pixels', 'data-dragging': dragging.value || undefined,
      onPointerdown: start, onPointermove: move, onPointerup: finish,
      onLostpointercapture: finish, onPointercancel: finish, onKeydown: keydown,
    })
  },
}
