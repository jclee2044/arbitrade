export const structureTypes = { BOS: 'Break of Structure', CHoCH: 'Change of Character' }
export const structureColors = { bullish: '#087451', bearish: '#a3294a' }
export const swingStrength = 2

export function marketStructure(candles, coverage) {
  const closed = candles.filter(bar => coverage[bar.time]?.ended)
  const events = []
  const points = []
  const pending = {}
  const previous = {}
  let direction

  function recordSwing(side, price, time) {
    const high = side === 'bullish'
    const last = previous[side]
    const label = last == null ? (high ? 'H' : 'L') : price === last ? (high ? 'EQH' : 'EQL')
      : (price > last ? 'H' : 'L') + (high ? 'H' : 'L')
    const point = { side: high ? 'high' : 'low', label, price, time }
    points.push(point)
    pending[side] = point
    previous[side] = price
  }

  for (let i = swingStrength * 2; i < closed.length; i++) {
    const center = i - swingStrength
    const pivot = closed[center]
    const window = closed.slice(i - swingStrength * 2, i + 1)
    if (window.every(bar => bar === pivot || bar.high < pivot.high)) {
      recordSwing('bullish', pivot.high, pivot.time)
    }
    if (window.every(bar => bar === pivot || bar.low > pivot.low)) {
      recordSwing('bearish', pivot.low, pivot.time)
    }

    const bar = closed[i]
    const next = bar.close > pending.bullish?.price ? 'bullish'
      : bar.close < pending.bearish?.price ? 'bearish' : null
    if (!next) continue
    const level = pending[next]
    delete pending[next]
    events.push({
      type: direction && direction !== next ? 'CHoCH' : 'BOS',
      direction: next, time: bar.time, swingTime: level.time, price: level.price,
    })
    direction = next
  }
  return { events, points }
}
