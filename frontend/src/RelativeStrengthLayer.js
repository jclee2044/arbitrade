import { h } from 'vue'

const curveColor = '#185748'
const referenceColor = '#647a6e'

export default {
  props: { market: Object },
  setup({ market }) {
    return () => {
      if (!market.relativeStrengthEnabled) return null
      const frame = market.relativeFrame()
      if (!frame) return null
      const { width, fullWidth, height, top, extent, rows, timeScale } = frame
      const middle = height / 2
      const amplitude = middle - Math.min(13, height * 0.15)
      const yFor = value => middle - amplitude * value / extent
      const paths = []
      let points = []
      for (const row of rows) {
        const x = timeScale.timeToCoordinate(row.time)
        if (x == null || row.value == null) {
          points = []
          continue
        }
        if (!points.length) paths.push(points)
        points.push([x, yFor(row.value)])
      }
      const tick = extent / 2
      const ticks = height >= 64 ? [tick, 0, -tick] : [0]
      return h('svg', { class: 'relative-strength-layer', width: fullWidth, height, style: { top: top + 'px' },
          'aria-hidden': 'true' }, [
          ...ticks.map(value => {
            const y = yFor(value)
            return h('g', { key: value, 'data-relative-zero': value === 0 ? '' : undefined }, [
              h('line', { x1: 0, x2: width, y1: y, y2: y, stroke: value ? '#e3e2d8' : referenceColor,
                'stroke-width': value ? 1 : 1.25, 'stroke-dasharray': value ? undefined : '4 3' }),
              h('text', { x: width + 6, y, dy: '0.35em', fill: referenceColor, 'font-size': 10,
                'font-family': 'system-ui' }, value ? `${value.toFixed(2)}%` : '0.00%'),
            ])
          }),
          h('svg', { width, height, overflow: 'hidden', 'data-relative-curve': '' }, paths.map((path, index) => path.length === 1
            ? h('circle', { key: index, cx: path[0][0], cy: path[0][1], r: 2, fill: curveColor })
            : h('polyline', { key: index, points: path.map(point => point.join(',')).join(' '), fill: 'none',
              stroke: curveColor, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))),
        ])
    }
  },
}
