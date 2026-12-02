import { h } from 'vue'
import { structureColors } from './market-structure.js'

const labelStyle = {
  'text-anchor': 'middle', 'font-weight': 700, 'font-family': 'system-ui',
  stroke: '#faf8f2', 'stroke-width': 3, 'stroke-linejoin': 'round', 'paint-order': 'stroke',
}

export default {
  props: { market: Object },
  setup({ market }) {
    return () => {
      const events = market.structureEvents
      const points = market.structurePoints
      if (!events.length && !points.length) return null
      // The candle pane invalidates this revision on pan, zoom and resize.
      void market.drawingRevision
      const { scale, prices, size } = market.drawingAxes()
      return h('svg', { class: 'market-structure-layer', width: size.width, height: size.height, 'aria-hidden': 'true' }, [
        ...events.map(event => {
          const start = scale.timeToCoordinate(event.swingTime)
          const end = scale.timeToCoordinate(event.time)
          const y = prices.priceToCoordinate(event.price)
          if (start == null || end == null || y == null || end < 0 || start >= size.width || y < 0 || y >= size.height) return null
          const color = structureColors[event.direction]
          const left = Math.max(start, 0)
          const right = Math.min(end, size.width)
          return h('g', { key: event.time, 'data-structure': event.type, 'data-direction': event.direction }, [
            h('line', { x1: left, x2: right, y1: y, y2: y, stroke: color,
              'stroke-width': 1.5, 'stroke-dasharray': event.type === 'CHoCH' ? '4 3' : undefined }),
            end < size.width ? h('circle', { cx: end, cy: y, r: 2.5, fill: color }) : null,
            h('text', { ...labelStyle, x: (left + right) / 2, y: y < 16 ? y + 15 : y - 5,
              fill: color, 'font-size': 11 }, event.type),
          ])
        }),
        ...points.map(point => {
          const x = scale.timeToCoordinate(point.time)
          const y = prices.priceToCoordinate(point.price)
          if (x == null || y == null || x < 0 || x >= size.width || y < 0 || y >= size.height) return null
          const offset = point.side === 'high' ? -18 : 15
          return h('text', { ...labelStyle, key: point.side + point.time, 'data-swing': point.side, 'data-time': point.time,
            x, y: Math.min(size.height - 3, Math.max(11, y + offset)), fill: '#36596b', 'font-size': 10 }, point.label)
        }),
      ])
    }
  },
}
