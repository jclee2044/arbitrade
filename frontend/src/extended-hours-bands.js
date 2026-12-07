const phases = {
  premarket: { fill: '#fbf7e9', mobileFill: '#f3e9c9', label: 'Pre' },
  after_hours: { fill: '#fbf5e2', mobileFill: '#eedba8', label: 'Post' },
}

// Group consecutive candle slots within one session. Overnight time is
// compressed, so a post-market run can touch the next premarket run.
function visibleBands(prices, coverage, range) {
  const bands = []
  for (let index = Math.floor(range.from) - 1; index <= Math.ceil(range.to) + 1; index++) {
    const bar = prices.dataByIndex(index)
    const status = bar && coverage[bar.time]
    if (!status || !Object.hasOwn(phases, status.session_phase)) continue
    const phase = status.session_phase
    const previous = bands.at(-1)
    if (previous?.last === index - 1 && previous.phase === phase && previous.session === status.session) {
      previous.last = index
    } else {
      bands.push({ first: index, last: index, phase, session: status.session })
    }
  }
  return bands
}

export function extendedHoursBands(getPrices, getCoverage, isEnabled, isMobile, showLabels = false) {
  let chart, invalidate
  const renderer = { draw(target) {
    if (!isEnabled()) return
    const scale = chart.timeScale()
    const range = scale.getVisibleLogicalRange()
    if (!range) return
    const bands = visibleBands(getPrices(), getCoverage(), range)
    if (!bands.length) return
    const halfBar = scale.options().barSpacing / 2
    const seam = Math.min(1.5, halfBar / 2)
    const mobile = isMobile()

    target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio, verticalPixelRatio }) => {
      const pixel = x => Math.round(x * horizontalPixelRatio)
      context.save()
      for (const [index, band] of bands.entries()) {
        const left = scale.logicalToCoordinate(band.first)
        const right = scale.logicalToCoordinate(band.last)
        if (left == null || right == null) continue
        const touchesPrevious = bands[index - 1]?.last === band.first - 1
        const touchesNext = bands[index + 1]?.first === band.last + 1
        const start = pixel(left - halfBar + (touchesPrevious ? seam : 0))
        const end = pixel(right + halfBar - (touchesNext ? seam : 0))
        const phase = phases[band.phase]
        context.fillStyle = mobile ? phase.mobileFill : phase.fill
        context.fillRect(start, 0, Math.max(1, end - start), bitmapSize.height)
        if (!showLabels) continue
        const visibleStart = Math.max(0, start)
        const visibleEnd = Math.min(bitmapSize.width, end)
        const labelWidth = visibleEnd - visibleStart - pixel(8)
        context.font = `400 ${10 * verticalPixelRatio}px system-ui`
        if (context.measureText(phase.label).width > labelWidth) continue
        context.fillStyle = mobile ? '#604e2e' : '#796b4b'
        context.textAlign = 'center'
        context.textBaseline = 'top'
        context.fillText(phase.label, (visibleStart + visibleEnd) / 2, 5 * verticalPixelRatio)
      }
      context.restore()
    })
  } }
  // The chart paints bottom views before the grid, price lines and series.
  const views = [{ zOrder: () => 'bottom', renderer: () => renderer }]
  return {
    attached(params) { chart = params.chart; invalidate = params.requestUpdate },
    detached() { chart = invalidate = null },
    paneViews: () => views,
    refresh() { invalidate?.() },
  }
}
