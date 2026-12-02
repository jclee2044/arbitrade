import { MismatchDirection } from 'lightweight-charts'
import { easternDate } from './chart-data.js'

export function daySeparators(getPrices) {
  let chart
  const renderer = {
    draw(target) {
      const scale = chart.timeScale()
      if (!scale.options().timeVisible) return
      const range = scale.getVisibleLogicalRange()
      if (!range) return

      const prices = getPrices()
      const first = Math.max(0, Math.floor(range.from))
      // The first visible candle can follow an offscreen candle from the same day.
      const previous = prices.dataByIndex(first - 1, MismatchDirection.NearestLeft)
      let date = previous ? easternDate(previous.time) : null
      const positions = []
      for (let index = first; index <= Math.ceil(range.to); index++) {
        const candle = prices.dataByIndex(index)
        if (!candle) continue
        const nextDate = easternDate(candle.time)
        if (date !== null && date !== nextDate) positions.push(scale.logicalToCoordinate(index))
        date = nextDate
      }
      if (!positions.length) return

      target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio, verticalPixelRatio }) => {
        const width = Math.max(1, Math.round(horizontalPixelRatio))
        context.save()
        context.strokeStyle = '#8a978f'
        context.lineWidth = width
        context.setLineDash([verticalPixelRatio, 3 * verticalPixelRatio])
        context.beginPath()
        for (const position of positions) {
          const x = Math.round(position * horizontalPixelRatio) + (width % 2) / 2
          context.moveTo(x, 0)
          context.lineTo(x, bitmapSize.height)
        }
        context.stroke()
        context.restore()
      })
    },
  }
  const views = [{ zOrder: () => 'bottom', renderer: () => renderer }]
  return {
    attached(params) { chart = params.chart },
    detached() { chart = null },
    paneViews: () => views,
  }
}
