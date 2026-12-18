// Append measurements from the same visible weekly bars to the assessment PNG.
export function weeklyCapture(capture, visible, coverage) {
  const bars = visible.slice(-14)
  if (!bars.length) return { chart: capture, readings: null }
  const number = value => Number.isFinite(value) ? value.toLocaleString('en-US', { maximumFractionDigits: 4 }) : 'unknown'
  const status = bar => coverage[bar.time] ?? {}
  const week = bar => Math.floor((bar.time + 3 * 86400) / (7 * 86400))
  const sequence = rows => rows.every((bar, i) => status(bar).complete === true &&
    (!i || week(bar) === week(rows[i - 1]) + 1))
  const volumeSource = bar => status(bar).volume_provenance ?? status(bar).provenance
  const knownVolume = bar => Number.isFinite(bar.volume) && bar.volume >= 0 && status(bar).volume_known !== false
  const ratio = (left, right) => {
    const group = [...right, ...left]
    const source = volumeSource(group[0])
    if (!source || !sequence(group) || !group.every(b => knownVolume(b) && b.volume > 0 && volumeSource(b) === source)) return null
    const mean = rows => rows.reduce((sum, bar) => sum + bar.volume, 0) / rows.length
    return mean(left) / mean(right)
  }
  const reading = index => {
    const current = bars[index]
    const prior = bars.slice(0, index)
    const range = prior.slice(-12)
    const hasRange = range.length === 12 && sequence(range) && week(current) === week(range.at(-1)) + 1
    const previous = prior.at(-1)
    const multiple = prior.length >= 4 ? ratio([current], prior.slice(-4)) : null
    const buildup = prior.length >= 11 ? ratio(prior.slice(-3), prior.slice(-11, -3)) : null
    const buildupFour = prior.length >= 12 ? ratio(prior.slice(-4), prior.slice(-12, -4)) : null
    const comparable = previous && sequence([previous, current]) && knownVolume(current) && knownVolume(previous)
      && volumeSource(previous) && volumeSource(previous) === volumeSource(current)
    return {
      timestamp: current.timestamp, complete: status(current).complete === true, high: current.high,
      low: current.low, close: current.close, volume: knownVolume(current) ? current.volume : null,
      prior_high: hasRange ? Math.max(...range.map(b => b.high)) : null,
      prior_low: hasRange ? Math.min(...range.map(b => b.low)) : null,
      volume_multiple: multiple, volume_buildup: buildup, volume_buildup_four: buildupFour,
      volume_increased: comparable ? current.volume > previous.volume : null,
    }
  }
  const latest = reading(bars.length - 1)
  const previous = bars.length >= 2 ? reading(bars.length - 2) : null
  const visibleWeeks = visible.slice(-52).map(bar => ({
    timestamp: bar.timestamp, complete: status(bar).complete === true,
    high: bar.high, low: bar.low, close: bar.close,
    volume: knownVolume(bar) ? bar.volume : null, volume_source: volumeSource(bar) ?? null,
  }))
  const readings = { latest, previous, bars: visibleWeeks }
  const lines = []
  for (const [name, bar] of [['Latest', latest], ['Previous', previous]]) {
    if (!bar) continue
    lines.push(name + ' ' + bar.timestamp.slice(0, 10) + (bar.complete ? ' (complete)' : ' (completion unverified)') +
      '   High ' + number(bar.high) + '   Low ' + number(bar.low) + '   Close ' + number(bar.close) + '   Volume ' + number(bar.volume))
    lines.push('Prior 12 weeks:   low ' + number(bar.prior_low) + '   high ' + number(bar.prior_high))
  }
  const timesMean = value => value === null ? 'unknown' : value.toFixed(2) + '×'
  lines.push('Latest volume / preceding 4-week mean: ' + timesMean(latest.volume_multiple))
  lines.push('Prior 3-week mean / preceding 8-week mean: ' + timesMean(latest.volume_buildup))
  lines.push('Prior 4-week mean / preceding 8-week mean: ' + timesMean(latest.volume_buildup_four))

  const result = document.createElement('canvas')
  const width = Math.max(capture.width, 800)
  const height = capture.height + 54 + lines.length * 26
  if (width > 4096 || height > 4096 || width * height > 6000000) return { chart: capture, readings: null }
  result.width = width
  result.height = height
  const ctx = result.getContext('2d')
  if (!ctx) return { chart: capture, readings: null }
  ctx.fillStyle = '#fafaf6'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(capture, Math.floor((width - capture.width) / 2), 0)
  ctx.fillStyle = '#c5d1c9'
  ctx.fillRect(0, capture.height, width, 1)
  ctx.fillStyle = '#203b32'
  ctx.font = 'bold 18px sans-serif'
  ctx.fillText('Visible weekly bars', 16, capture.height + 29)
  ctx.font = '16px sans-serif'
  lines.forEach((line, i) => ctx.fillText(line, 16, capture.height + 56 + i * 26, width - 32))
  return { chart: result, readings }
}
