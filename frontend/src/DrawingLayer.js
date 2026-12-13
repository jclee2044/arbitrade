import { computed, h, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue'

const emerald = '#047857'
const maroon = '#800020'
const ratios = [2, 3, 4]
const fibonacciLevels = [
  [0, '#475569'],
  [23.6, '#be123c'],
  [38.2, '#b45309'],
  [50, '#15803d'],
  [61.8, '#0e7490'],
  [78.6, '#4338ca'],
  [100, '#475569'],
]

function hasDrawingArea(start, x, y) {
  return Math.abs(x - start.x) >= 3 && Math.abs(y - start.y) >= 3
}

function distanceFromSegment(point, start, end) {
  const dx = end.x - start.x, dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  const fraction = lengthSquared ? ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared : 0
  const along = Math.max(0, Math.min(1, fraction))
  return Math.hypot(point.x - start.x - along * dx, point.y - start.y - along * dy)
}

function turnCosine(start, corner, end) {
  const incomingX = corner.x - start.x, incomingY = corner.y - start.y
  const outgoingX = end.x - corner.x, outgoingY = end.y - corner.y
  const incomingLength = Math.hypot(incomingX, incomingY)
  const outgoingLength = Math.hypot(outgoingX, outgoingY)
  if (Math.min(incomingLength, outgoingLength) < 18) return 1
  return (incomingX * outgoingX + incomingY * outgoingY) / (incomingLength * outgoingLength)
}

function renderFibonacci(shape, index, { prices, scale }, body) {
  const [start, end] = shape.points
  const startX = project(start, scale)
  const endX = project(end, scale)
  if (startX == null || endX == null) return null
  const left = Math.min(startX, endX), right = Math.max(startX, endX)
  const formatter = prices.priceFormatter()
  const levels = fibonacciLevels.map(([percent, color]) => {
    const price = end.price + (start.price - end.price) * percent / 100
    return { percent, color, price, y: prices.priceToCoordinate(price) }
  })
  if (levels.some(level => level.y == null)) return null
  const bands = levels.slice(0, -1).map(({ y }, i) => {
    const next = levels[i + 1]
    return h('rect', { ...body, x: left, y: Math.min(y, next.y), width: right - left,
      height: Math.abs(y - next.y), fill: next.color, 'fill-opacity': 0.2 })
  })
  const lines = levels.map(({ percent, color, price, y }) => [
    h('line', { 'data-level': percent, x1: left, x2: right, y1: y, y2: y,
      stroke: color, 'stroke-width': 1 }),
    h('text', { x: Math.max(0, left) + 5, y: y - 3, fill: color, 'font-size': 11, 'font-family': 'sans-serif',
      stroke: '#fffaf0', 'stroke-width': 2, 'stroke-linejoin': 'round', 'paint-order': 'stroke' },
    percent + '% · ' + formatter.format(price)),
  ]).flat()
  return h('g', { 'data-drawing': 'fibonacci', 'data-index': index, 'aria-label': 'Fibonacci retracement' }, [...bands, ...lines])
}

function project(point, scale, spacing = scale.options().barSpacing) {
  const x = scale.timeToCoordinate(point.time)
  return x == null ? null : x + point.offset * spacing
}

const corners = [
  ['top-left', 'left', 'top', 'nwse-resize'], ['top-right', 'right', 'top', 'nesw-resize'],
  ['bottom-left', 'left', 'bottom', 'nesw-resize'], ['bottom-right', 'right', 'bottom', 'nwse-resize'],
]
const lineEndpoints = ['start', 'end']

function overlayBounds(shape, { prices, scale }) {
  if (shape.type === 'box') return {
    left: project(shape.left, scale), right: project(shape.right, scale),
    top: prices.priceToCoordinate(shape.entry + shape.ratio * shape.risk),
    bottom: prices.priceToCoordinate(shape.entry - shape.risk),
    entry: prices.priceToCoordinate(shape.entry),
  }
  const [start, end] = shape.points
  const startX = project(start, scale), endX = project(end, scale)
  const startY = prices.priceToCoordinate(start.price), endY = prices.priceToCoordinate(end.price)
  if ([startX, endX, startY, endY].some(value => value == null)) return null
  return { left: Math.min(startX, endX), right: Math.max(startX, endX),
    top: Math.min(startY, endY), bottom: Math.max(startY, endY),
    startOnLeft: startX <= endX, startOnTop: startY <= endY }
}

export async function compositeChartOverlays(canvas, host) {
  const layers = host.parentElement.querySelectorAll('.market-structure-layer, .drawing-layer, .relative-strength-layer')
  const context = canvas.getContext('2d')
  const scale = canvas.width / host.clientWidth
  const bounds = host.getBoundingClientRect()
  for (const layer of layers) {
    if (!layer.querySelector('[data-drawing], [data-structure], [data-swing], [data-relative-zero]')) continue
    const copy = layer.cloneNode(true)
    copy.querySelectorAll('[data-handle]').forEach(node => node.remove())
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy))
    await image.decode()
    const { left, top } = layer.getBoundingClientRect()
    context.drawImage(image, (left - bounds.left) * scale, (top - bounds.top) * scale,
      image.naturalWidth * scale, image.naturalHeight * scale)
  }
}

export default {
  props: { market: Object, active: Boolean, mobile: Boolean },
  setup(props) {
    const m = props.market
    const svg = ref(null)
    const selected = ref(null)
    const deleteMenu = ref(null)
    let hold
    function stopHold() {
      clearTimeout(hold?.timer)
      hold = null
    }
    function startHold(event, shape) {
      if (!props.mobile || event.pointerType !== 'touch' || selected.value !== shape) return
      const x = event.clientX, y = event.clientY
      const timer = setTimeout(() => {
        if (gesture) cancel()
        deleteMenu.value = { left: Math.max(8, Math.min(x - 50, innerWidth - 130)) + 'px',
          top: Math.max(8, y - 58) + 'px' }
        stopHold()
      }, 520)
      hold = { timer, x, y }
    }
    function deleteSelected() {
      const list = drawings.value
      const index = list.indexOf(selected.value)
      if (index < 0) return
      const [shape] = list.splice(index, 1)
      selected.value = null
      record(() => list.splice(index, 0, shape))
    }
    watch(selected, () => { deleteMenu.value = null })
    const collections = reactive(new Map())
    const scope = computed(() => JSON.stringify([m.mode, m.symbol, m.timeframe]))
    const drawings = computed(() => collections.get(scope.value) || [])
    watch(drawings, () => m.changeChartSnapshot(), { deep: true, flush: 'sync' })
    const history = new Map()
    let gesture = null
    let zigzag = null
    function record(inverse) {
      if (!history.has(scope.value)) history.set(scope.value, [])
      history.get(scope.value).push(inverse)
    }
    function handleKeydown(event) {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey) return
      if (event.target.isContentEditable || event.target.closest?.('input,textarea,select,[role="textbox"]')) return
      const modifier = event.metaKey || event.ctrlKey
      if (!modifier && event.key === 'Escape' && m.drawingTool === 'eraser') {
        cancel()
        event.preventDefault()
        return
      }
      if (!modifier && m.drawingTool === 'zigzag' && (event.key === 'Enter' || event.key === 'Escape')) {
        end()
        event.preventDefault()
        return
      }
      // The Mac key labeled Delete sends Backspace.
      if ((event.key === 'Delete' || event.key === 'Backspace') && !modifier) {
        if (gesture || m.drawingTool || !selected.value) return
        deleteSelected()
      } else if (modifier && event.key.toLowerCase() === 'z') {
        if (gesture) cancel()
        else if (zigzag?.points.length === 1) end()
        else {
          const inverse = history.get(scope.value)?.pop()
          if (!inverse) return
          if (zigzag) end()
          inverse()
        }
      } else return
      event.preventDefault()
    }
    function deselectOutside(event) {
      if (event.target.closest?.('.drawing-delete')) return
      stopHold()
      deleteMenu.value = null
      if (!gesture && selected.value && !svg.value?.contains(event.target.closest?.('[data-index]'))) selected.value = null
    }
    onMounted(() => {
      window.addEventListener('keydown', handleKeydown)
      window.addEventListener('pointerdown', deselectOutside, true)
    })
    onBeforeUnmount(() => {
      stopHold()
      window.removeEventListener('keydown', handleKeydown)
      window.removeEventListener('pointerdown', deselectOutside, true)
    })
    function add(shape) {
      drawings.value.push(shape)
      return drawings.value.at(-1)
    }
    function end(disarm = true) {
      const id = gesture?.id
      gesture = null
      if (id != null && svg.value?.hasPointerCapture(id)) svg.value.releasePointerCapture(id)
      if (disarm) {
        zigzag = null
        m.drawingTool = null
      }
    }
    function cancel(disarm = true) {
      gesture?.inverse?.()
      end(disarm)
    }
    watch([scope, () => props.active, () => props.mobile], () => {
      stopHold()
      selected.value = null
      cancel()
    })
    watch(() => m.drawingTool, tool => {
      if (tool) selected.value = null
      if (gesture && tool !== gesture.tool) cancel(false)
      if (tool !== 'zigzag') zigzag = null
    })

    // Keep sub-candle offsets for smooth strokes, including in the empty right margin.
    function anchor(x, scale) {
      const time = scale.coordinateToTime(x) ?? (x < scale.timeToCoordinate(m.candles[0].time) ? m.candles[0] : m.latest).time
      return { time, offset: (x - scale.timeToCoordinate(time)) / scale.options().barSpacing }
    }
    function position(event) {
      const { left, top, width, height } = svg.value.getBoundingClientRect()
      return { x: Math.max(0, Math.min(width, event.clientX - left)), y: Math.max(0, Math.min(height, event.clientY - top)) }
    }
    function point(x, y, axes) {
      return { ...anchor(x, axes.scale), price: axes.prices.coordinateToPrice(y) }
    }
    function appendZigzag(next) {
      if (!zigzag) {
        zigzag = { type: 'zigzag', points: [next] }
        return
      }
      zigzag.points.push(next)
      if (zigzag.points.length !== 2) return
      const list = drawings.value
      const shape = add(zigzag)
      zigzag = shape
      record(() => {
        const index = list.indexOf(shape)
        if (index >= 0) list.splice(index, 1)
      })
    }
    function dragZigzag(next, axes) {
      const { start, stroke } = gesture
      const nextAnchor = point(next.x, next.y, axes)
      if (!stroke) {
        const previous = zigzag?.points.at(-1)
        const x = previous && project(previous, axes.scale)
        const y = previous && axes.prices.priceToCoordinate(previous.price)
        if (x == null || y == null || Math.hypot(start.x - x, start.y - y) >= 5) {
          appendZigzag(point(start.x, start.y, axes))
        }
        appendZigzag(nextAnchor)
        gesture.stroke = { start, samples: [next] }
        return
      }

      const last = stroke.samples.at(-1)
      if (next.x === last.x && next.y === last.y) return
      let corner = -1
      let sharpest = Math.SQRT1_2 // cos(45°)
      let deviation = 0
      // Keep one live endpoint and lock only a sustained turn away from the segment.
      for (const [index, sample] of stroke.samples.entries()) {
        const distance = distanceFromSegment(sample, stroke.start, next)
        if (distance <= 8) continue
        const cosine = turnCosine(stroke.start, sample, next)
        if (cosine < sharpest || (corner >= 0 && cosine === sharpest && distance > deviation)) {
          sharpest = cosine
          deviation = distance
          corner = index
        }
      }
      if (corner >= 0) {
        stroke.start = stroke.samples[corner]
        stroke.samples = stroke.samples.slice(corner + 1)
        zigzag.points[zigzag.points.length - 1] = point(stroke.start.x, stroke.start.y, axes)
        appendZigzag(nextAnchor)
      } else zigzag.points[zigzag.points.length - 1] = nextAnchor
      stroke.samples.push(next)
    }
    function setOverlayBounds(shape, original, bounds, axes) {
      const { left, right, top, bottom } = bounds
      if (shape.type === 'fibonacci') {
        const { startOnLeft, startOnTop } = original
        shape.points = [
          point(startOnLeft ? left : right, startOnTop ? top : bottom, axes),
          point(startOnLeft ? right : left, startOnTop ? bottom : top, axes),
        ]
      } else {
        const target = axes.prices.coordinateToPrice(top)
        const stop = axes.prices.coordinateToPrice(bottom)
        const risk = (target - stop) / (shape.ratio + 1)
        Object.assign(shape, { left: anchor(left, axes.scale), right: anchor(right, axes.scale), risk, entry: stop + risk })
      }
    }
    // Sample the pointer path so a fast sweep can hit a narrow stroke between events.
    function erase(event) {
      const current = { x: event.clientX, y: event.clientY }
      const from = gesture.last
      const dx = current.x - from.x, dy = current.y - from.y
      const distance = Math.hypot(dx, dy)
      if (!distance || (!gesture.sweeping && distance < 3)) return
      const steps = Math.ceil(distance / 3)
      const hit = new Set()
      const list = drawings.value
      for (let step = gesture.sweeping ? 1 : 0; step <= steps; step++) {
        for (const node of document.elementsFromPoint(from.x + dx * step / steps, from.y + dy * step / steps)) {
          const item = node.closest('[data-index]')
          if (item && svg.value.contains(item)) hit.add(list[Number(item.dataset.index)])
        }
      }
      for (const shape of hit) {
        const index = list.indexOf(shape)
        if (index < 0) continue
        list.splice(index, 1)
        gesture.removed.push({ index, shape })
      }
      gesture.last = current
      gesture.sweeping = true
    }
    function down(event) {
      if (!m.latest || gesture || event.button !== 0) return
      const tool = m.drawingTool
      if (tool && !props.active) return
      if (!collections.has(scope.value)) collections.set(scope.value, [])
      const axes = m.drawingAxes()
      const { x, y } = position(event)
      const handle = event.target.dataset.handle || event.target.dataset.action
      if (tool === 'eraser') {
        const list = drawings.value
        const removed = []
        gesture = { handle: 'erase', last: { x: event.clientX, y: event.clientY }, removed, inverse: () => {
          for (const { index, shape } of removed.slice().reverse()) list.splice(index, 0, shape)
        } }
      } else if (tool === 'zigzag') {
        gesture = { handle: 'zigzag', touch: props.mobile && event.pointerType === 'touch' }
        svg.value.focus({ preventScroll: true })
      } else if (ratios.includes(tool) || tool === 'fibonacci') {
        gesture = { handle: 'create', ratio: tool === 'fibonacci' ? null : tool }
        if (tool === 'fibonacci') gesture.anchor = point(x, y, axes)
      } else if (tool) {
        const start = point(x, y, axes)
        gesture = { shape: add({ type: tool, points: [start, start] }), handle: 'stroke' }
      } else if (handle) {
        const shape = drawings.value[Number(event.target.closest('[data-index]').dataset.index)]
        startHold(event, shape)
        selected.value = shape
        svg.value.focus({ preventScroll: true })
        if (handle === 'select') {
          if (props.mobile) svg.value.setPointerCapture(event.pointerId)
          event.preventDefault()
          return
        }
        const before = { ...shape }
        gesture = { shape, handle, inverse: () => Object.assign(shape, before) }
        if (handle === 'move-path') {
          gesture.path = before.points.map(p => ({
            x: project(p, axes.scale), y: axes.prices.priceToCoordinate(p.price),
          }))
        } else if (shape.type !== 'line') gesture.bounds = overlayBounds(shape, axes)
      } else return
      if (gesture.handle === 'stroke' || gesture.handle === 'create') {
        const list = drawings.value
        const operation = gesture
        // Keep the undo operation valid even when a drag never creates a shape.
        gesture.inverse = () => {
          const index = list.indexOf(operation.shape)
          if (index >= 0) list.splice(index, 1)
        }
      }
      gesture.start = { x, y }
      gesture.id = event.pointerId
      gesture.tool = tool
      svg.value.setPointerCapture(event.pointerId)
      event.preventDefault()
    }
    function move(event) {
      if (hold) {
        if (Math.hypot(event.clientX - hold.x, event.clientY - hold.y) <= 8) return
        stopHold()
      }
      if (!gesture || gesture.id !== event.pointerId || !m.latest) return
      const { shape, handle, bounds, start } = gesture
      if (handle === 'erase') { erase(event); return }
      if (handle === 'zigzag') {
        const next = position(event)
        if (Math.hypot(next.x - start.x, next.y - start.y) >= 5) gesture.moved = true
        if (gesture.touch && gesture.moved) dragZigzag(next, m.drawingAxes())
        return
      }
      const axes = m.drawingAxes()
      const { x, y } = position(event)
      const dx = x - start.x, dy = y - start.y
      if (!dx && !dy && handle !== 'stroke' && handle !== 'create' && !gesture.moved) return
      gesture.moved = true
      if (handle === 'create') {
        const { start: origin, ratio, anchor: first } = gesture
        if (!shape && !hasDrawingArea(origin, x, y)) return
        if (first) {
          const next = point(x, y, axes)
          if (shape) shape.points[1] = next
          else gesture.shape = add({ type: 'fibonacci', points: [first, next] })
          return
        }
        const target = axes.prices.coordinateToPrice(Math.min(y, origin.y))
        const stop = axes.prices.coordinateToPrice(Math.max(y, origin.y))
        const risk = (target - stop) / (ratio + 1)
        const bounds = { left: anchor(Math.min(x, origin.x), axes.scale), right: anchor(Math.max(x, origin.x), axes.scale),
          risk, entry: stop + risk }
        if (shape) Object.assign(shape, bounds)
        else {
          gesture.shape = add({ type: 'box', ratio, ...bounds })
        }
      } else if (handle === 'stroke') {
        const next = point(x, y, axes)
        if (shape.type === 'line') shape.points[1] = next
        else shape.points.push(next)
      } else if (handle === 'move-path') {
        shape.points = gesture.path.map(p => point(p.x + dx, p.y + dy, axes))
      } else if (shape.type === 'line') {
        // Replace the array so the gesture's undo snapshot keeps both original anchors.
        const points = shape.points.slice()
        points[lineEndpoints.indexOf(handle)] = point(x, y, axes)
        shape.points = points
      } else if (handle === 'move') {
        if (shape.type === 'box') {
          shape.left = anchor(bounds.left + dx, axes.scale)
          shape.right = anchor(bounds.right + dx, axes.scale)
          shape.entry = axes.prices.coordinateToPrice(bounds.entry + dy)
        } else {
          setOverlayBounds(shape, bounds, { left: bounds.left + dx, right: bounds.right + dx,
            top: bounds.top + dy, bottom: bounds.bottom + dy }, axes)
        }
      } else if (corners.some(([name]) => name === handle)) {
        const [vertical, horizontal] = handle.split('-')
        const next = { ...bounds }
        next[horizontal] = horizontal === 'left'
          ? Math.min(bounds.left + dx, bounds.right - 3) : Math.max(bounds.right + dx, bounds.left + 3)
        next[vertical] = vertical === 'top'
          ? Math.min(bounds.top + dy, bounds.bottom - 3) : Math.max(bounds.bottom + dy, bounds.top + 3)
        setOverlayBounds(shape, bounds, next, axes)
      } else if (handle === 'width') {
        shape.right = anchor(Math.max(project(shape.left, axes.scale) + 12, x), axes.scale)
      } else {
        const entryY = axes.prices.priceToCoordinate(shape.entry)
        const distance = handle === 'stop' ? y - entryY : (entryY - y) / shape.ratio
        shape.risk = Math.abs(shape.entry - axes.prices.coordinateToPrice(entryY + Math.max(3, distance)))
      }
    }
    function up(event) {
      stopHold()
      if (gesture?.id !== event.pointerId) return
      const { handle, start, inverse, removed } = gesture
      const { x, y } = position(event)
      if (handle === 'zigzag') {
        move(event)
        if (!gesture.moved && m.latest) appendZigzag(point(x, y, m.drawingAxes()))
        end(false)
        return
      }
      if (handle !== 'stroke' && handle !== 'create' && handle !== 'erase' && x === start.x && y === start.y) {
        if (gesture.moved) cancel()
        else end()
        return
      }
      move(event)
      if (handle === 'erase') {
        if (removed.length) record(inverse)
        end(false)
        return
      }
      if (handle === 'create' && !gesture.shape) {
        end(false)
        return
      }
      if (handle === 'create' && !hasDrawingArea(start, x, y)) {
        cancel()
        return
      }
      record(inverse)
      end()
    }
    function render(shape, index, axes) {
      const body = m.drawingTool ? {} : { class: 'editable', 'data-action': 'move', style: { cursor: 'move' } }
      if (shape.type === 'fibonacci') return renderFibonacci(shape, index, axes, body)
      const { prices, scale } = axes
      if (shape.type !== 'box') {
        const spacing = scale.options().barSpacing
        const coords = shape.points.map(p => [project(p, scale, spacing), prices.priceToCoordinate(p.price)])
        if (coords.some(([x, y]) => x == null || y == null)) return null
        const points = coords.map(p => p.join(',')).join(' ')
        const movable = shape.type !== 'line' && selected.value === shape
        const stroke = h('polyline', { 'data-drawing': shape.type, points,
          fill: 'none', stroke: '#174e56', 'stroke-width': movable ? 4 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' })
        const selectable = props.active && !m.drawingTool
        const hitArea = selectable || m.drawingTool === 'eraser'
          ? h('polyline', { points, fill: 'none', stroke: 'transparent', 'stroke-width': props.mobile ? 20 : 10,
            'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: selectable ? 'editable' : null,
            'data-action': selectable ? (movable ? 'move-path' : 'select') : null,
            style: { pointerEvents: 'stroke', cursor: selectable ? (movable ? 'move' : 'pointer') : undefined },
          })
          : null
        return h('g', { 'data-index': index }, [stroke, hitArea])
      }
      const { left: x, right, entry, top: target, bottom: stop } = overlayBounds(shape, axes)
      if ([x, right, entry, target, stop].some(value => value == null)) return null
      const width = right - x
      return h('g', { 'data-drawing': 'box', 'data-index': index, 'aria-label': 'Risk/reward 1:' + shape.ratio }, [
        h('rect', { ...body, x, y: target, width, height: entry - target, fill: emerald, 'fill-opacity': 0.5 }),
        h('rect', { ...body, x, y: entry, width, height: stop - entry, fill: maroon, 'fill-opacity': 0.5 }),
        h('line', { x1: x, x2: right, y1: entry, y2: entry, stroke: '#254437', 'stroke-width': 1.5 }),
      ])
    }
    function renderHandles(axes) {
      if (m.drawingTool || !selected.value) return null
      const index = drawings.value.indexOf(selected.value)
      if (index < 0) return null
      function handle(name, cx, cy, cursor, title = 'Resize ' + name) {
        return h('circle', { class: 'editable', 'data-handle': name, cx, cy, r: 5, fill: '#fffaf0', stroke: '#244a40',
          style: { cursor } }, [h('title', title)])
      }
      if (selected.value.type === 'line') {
        const { scale, prices } = axes
        return h('g', { 'data-index': index }, selected.value.points.map((anchor, endpoint) => {
          const name = lineEndpoints[endpoint]
          const x = project(anchor, scale), y = prices.priceToCoordinate(anchor.price)
          return x == null || y == null ? null : handle(name, x, y, 'move', 'Drag ' + name + ' endpoint')
        }))
      }
      if (selected.value.type === 'freehand' || selected.value.type === 'zigzag') return null
      const bounds = overlayBounds(selected.value, axes)
      if (!bounds || [bounds.left, bounds.right, bounds.top, bounds.bottom].some(value => value == null)) return null
      const { left, right, top, bottom, entry } = bounds
      const middle = (left + right) / 2
      return h('g', { 'data-index': index }, [
        ...(selected.value.type === 'box' ? [
          handle('target', middle, top, 'ns-resize'), handle('width', right, entry, 'ew-resize'),
          handle('stop', middle, bottom, 'ns-resize'),
        ] : []),
        ...corners.map(([name, horizontal, vertical, cursor]) => handle(name, bounds[horizontal], bounds[vertical], cursor)),
      ])
    }
    function pointerCanceled(event) {
      stopHold()
      if (gesture?.id === event.pointerId) cancel(gesture.handle !== 'erase' && gesture.handle !== 'zigzag')
    }
    return () => {
      // The chart invalidates primitives for price, time, pane and data changes.
      void m.drawingRevision
      const axes = m.drawingAxes()
      if (!axes || !m.latest) return null
      return [h('svg', { ref: svg, class: ['drawing-layer', props.active && m.drawingTool && 'armed'],
        width: axes.size.width, height: axes.size.height, tabindex: -1, 'aria-label': 'Chart drawings',
        onPointerdown: down, onPointermove: move, onPointerup: up, onPointercancel: pointerCanceled,
        onLostpointercapture: pointerCanceled,
        onContextmenu: props.mobile ? event => event.preventDefault() : undefined,
      }, [...drawings.value.map((shape, index) => render(shape, index, axes)), renderHandles(axes)]),
        props.mobile && deleteMenu.value ? h('button', { class: 'drawing-delete', style: deleteMenu.value,
          onClick: deleteSelected }, 'Delete drawing') : null]
    }
  },
}
