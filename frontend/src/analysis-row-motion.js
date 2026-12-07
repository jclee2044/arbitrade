import { nextTick } from 'vue'

const rowMotions = new WeakMap()
const movingParts = '.analysis-chart, .analysis-card-title, .analysis-row-metrics > div, .analysis-card-reading, .analysis-expand'
const evidenceText = '.analysis-evidence > :not(.analysis-detail-lead), .analysis-detail-lead > :not(.analysis-detail-chart), .analysis-chart-legend'

function rowPositions(details) {
  const origin = details.getBoundingClientRect()
  const parts = new Map()
  const visibleParts = details.open ? movingParts + ', ' + evidenceText : movingParts
  for (const part of details.querySelectorAll(visibleParts)) {
    const rect = part.getBoundingClientRect()
    if (rect.width) parts.set(part, { x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width })
  }
  return { height: origin.height, parts }
}

export async function toggleAnalysisRow(event, ticker, openRows) {
  event.preventDefault()
  const summary = event.currentTarget
  const details = summary.parentElement
  const opening = !openRows.get(ticker)
  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches
  const before = animate && rowPositions(details)
  const opacity = animate && details.open ? getComputedStyle(details.querySelector('.analysis-chart-decision')).opacity : '0'
  const previous = rowMotions.get(details)
  previous?.forEach(animation => animation.cancel())
  const animations = []
  rowMotions.set(details, animations)
  // Keep the evidence rendered until its closing transition completes.
  if (opening || animate) openRows.set(ticker, opening)
  else openRows.delete(ticker)
  await nextTick()
  if (rowMotions.get(details) !== animations) return
  if (animate && details.isConnected) {
    details.dataset.animating = ''
    const after = rowPositions(details)
    const height = opening ? after.height : summary.getBoundingClientRect().height
    const timing = { duration: 380, easing: 'cubic-bezier(.25,.65,.25,1)', fill: 'both' }
    const play = (el, from, to) => {
      const animation = el.animate([from, to], timing)
      animations.push(animation)
      return animation
    }
    const slide = play(details, { height: before.height + 'px' }, { height: height + 'px' })
    for (const [part, end] of after.parts) {
      const start = before.parts.get(part)
      if (part.matches(evidenceText)) {
        const dy = start ? start.y - end.y : 8
        play(part, { opacity, transform: `translateY(${dy}px)` },
          { opacity: opening ? 1 : 0, transform: opening ? 'none' : `translateY(${dy - 8}px)` })
        continue
      }
      if (!start) continue
      const dx = start.x - end.x, dy = start.y - end.y
      const scale = part.matches('.analysis-chart') ? start.width / end.width : 1
      play(part, { transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transform: 'none' })
    }
    await slide.finished.catch(() => {})
    if (rowMotions.get(details) !== animations) return
  }
  if (!opening) openRows.delete(ticker)
  animations.forEach(animation => animation.cancel())
  delete details.dataset.animating
  rowMotions.delete(details)
}
