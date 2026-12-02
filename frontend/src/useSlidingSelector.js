import { ref } from 'vue'

export function useSlidingSelector(select, { horizontalOnly = false } = {}) {
  const preview = ref(null)
  let gesture

  function track(event) {
    const { buttons, x, y } = gesture
    const dx = Math.abs(event.clientX - x), dy = Math.abs(event.clientY - y)
    if (horizontalOnly && dy > 6 && dy > dx * .45) gesture.cancelled = true
    if (gesture.cancelled) {
      preview.value = null
      return
    }
    const target = buttons.find(button => event.clientX < button.right) || buttons.at(-1)
    return target.value
  }
  function reset() {
    gesture = null
    preview.value = null
  }
  const drag = {
    onPointerdown(event) {
      if (!event.isPrimary || event.button !== 0 || !event.target.closest('button[value]')) return
      const buttons = [...event.currentTarget.querySelectorAll('button[value]')].map(button => ({
        value: button.value, right: button.getBoundingClientRect().right,
      }))
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, buttons, cancelled: false }
      event.currentTarget.setPointerCapture(event.pointerId)
      if (!horizontalOnly) preview.value = track(event)
    },
    onPointermove(event) {
      if (gesture?.id !== event.pointerId) return
      const value = track(event)
      if (!horizontalOnly || Math.abs(gesture.x - event.clientX) > 6) preview.value = value
    },
    onPointerup(event) {
      if (gesture?.id !== event.pointerId) return
      const value = track(event)
      reset()
      if (value) select(value)
    },
    onPointercancel: reset,
    onLostpointercapture: reset,
  }
  return { preview, drag }
}
