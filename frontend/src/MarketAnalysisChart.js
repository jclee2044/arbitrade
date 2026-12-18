import { h, ref, watch } from 'vue'

const frames = { '1d': 'Daily', '1w': 'Weekly' }
const sessionDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export default {
  props: { ticker: String, views: Object, expanded: Boolean, expired: Boolean },
  setup(props) {
    const selected = ref('1d')
    const failed = ref(new Set())
    const offset = ref(null)
    let gesture = null

    const source = view => view.indicator_url ?? view.url
    function resetGesture() {
      gesture = null
      offset.value = null
    }
    function select(frame) {
      resetGesture()
      if (!props.views?.[frame]) return
      selected.value = frame
      failed.value.delete(source(props.views[frame]))
    }
    watch(() => props.expanded, open => {
      if (!open) {
        resetGesture()
        selected.value = '1d'
      }
      failed.value.clear()
    })
    const swipe = {
      onPointerdown(event) {
        if (!event.isPrimary) return resetGesture()
        if (event.button !== 0) return
        const plot = event.currentTarget
        const width = plot.clientWidth
        // Pick up an in-flight slide where the user touched it.
        const position = new DOMMatrixReadOnly(getComputedStyle(plot.firstElementChild).transform).m41
        const start = position + (selected.value === '1w' ? width : 0)
        gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, width, start }
        offset.value = start
        plot.setPointerCapture(event.pointerId)
      },
      onPointermove(event) {
        if (gesture?.id !== event.pointerId) return
        const dx = event.clientX - gesture.x
        const dy = event.clientY - gesture.y
        if (!gesture.horizontal) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return
          if (Math.abs(dx) <= Math.abs(dy)) return resetGesture()
          gesture.horizontal = true
        }
        const displacement = gesture.start + dx
        offset.value = selected.value === '1d'
          ? Math.max(-gesture.width, Math.min(0, displacement))
          : Math.min(gesture.width, Math.max(0, displacement))
      },
      onPointerup(event) {
        if (gesture?.id !== event.pointerId) return
        const dx = event.clientX - gesture.x
        if (gesture.horizontal && Math.abs(dx) >= Math.min(64, gesture.width * .16)) {
          select(dx < 0 ? '1w' : '1d')
        } else resetGesture()
      },
      onLostpointercapture(event) {
        if (gesture?.id === event.pointerId) resetGesture()
      },
      onPointercancel: resetGesture,
    }

    function pane(frame, active) {
      const view = props.views[frame]
      const src = source(view)
      const label = frames[frame].toLowerCase()
      const through = Date.parse(view.through)
      const description = Number.isFinite(through)
        ? view.count + (view.count === 1 ? ' candle through ' : ' candles through ') + sessionDate.format(through)
        : undefined
      return h('div', { key: frame, class: 'analysis-chart-pane', 'aria-hidden': !active }, failed.value.has(src)
        ? h('span', 'Could not load chart')
        : h('img', { key: src, src, alt: props.ticker + ' ' + label + ' candlestick chart with volume',
          'aria-description': description,
          width: 384, height: view.studies ? 344 : 280,
          loading: props.expanded ? 'eager' : 'lazy', draggable: false, onError: () => failed.value.add(src) }))
    }
    return () => {
      const views = props.views ?? {}
      const available = Object.keys(frames).filter(key => views[key])
      const frame = views[selected.value] ? selected.value : available[0]
      const view = views[frame]
      if (props.expired || !view) return [h('div', { class: 'analysis-chart' },
        h('span', props.expired ? 'Chart expired after 5 days' : 'Chart unavailable'))]
      const canSwipe = props.expanded && available.length === 2
      const weekly = canSwipe && frame === '1w'
      const plot = h('div', { class: ['analysis-chart', view.studies && 'analysis-chart-studies', canSwipe && 'analysis-chart-swipe'],
        ...(canSwipe ? swipe : {}) }, [
        h('div', { class: 'analysis-chart-track', 'data-dragging': offset.value !== null ? '' : undefined,
          style: { transform: 'translate3d(calc(' + (weekly ? '-100%' : '0%') + ' + ' + (offset.value ?? 0) + 'px), 0, 0)' } },
        (canSwipe ? available : [frame]).map(key => pane(key, key === frame))),
      ])
      if (!props.expanded) return [plot]
      return [plot,
        h('div', { class: 'analysis-frame-switch', role: 'group', 'aria-label': 'Chart timeframe for ' + props.ticker },
          Object.entries(frames).map(([key, name]) => h('button', {
            type: 'button', disabled: !views[key], 'aria-label': name, title: name, 'aria-pressed': frame === key,
            onClick: () => select(key),
          }, name[0]))),
      ]
    }
  },
}
