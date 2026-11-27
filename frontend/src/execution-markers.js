// Candle timestamps are UTC seconds. Coverage supplies each real interval's end,
// including shortened sessions, calendar periods and gaps in displayed history.
function lowerBound(rows, time) {
  let left = 0, right = rows.length
  while (left < right) {
    const mid = left + Math.floor((right - left) / 2)
    if (rows[mid].time < time) left = mid + 1
    else right = mid
  }
  return left
}

export function groupExecutions(snapshot, accountId, symbol, candles, coverage, receiptCutoff = null) {
  if (!snapshot || !accountId || snapshot.account?.id !== accountId || !candles.length) return []
  const replay = snapshot.account.mode === 'replay' || accountId.startsWith('replay-')
  if (replay && !Number.isSafeInteger(receiptCutoff)) return []
  const orders = new Map()
  for (const order of snapshot.orders) {
    if (order.status === 'filled' && order.account_id === accountId && order.symbol === symbol &&
        ['buy', 'sell', 'close'].includes(order.side)) orders.set(order.id, order.side)
  }
  const groups = new Map(), seen = new Set()
  for (const fill of snapshot.fills) {
    const side = orders.get(fill.order_id)
    if (!side || !Number.isSafeInteger(fill.id) || seen.has(fill.id)) continue
    if (replay && (!Number.isSafeInteger(fill.receipt_id) || fill.receipt_id > receiptCutoff)) continue
    const executed = Date.parse(fill.executed_at) / 1000
    if (!Number.isFinite(executed)) continue
    const index = lowerBound(candles, executed)
    const bar = candles[index]?.time === executed ? candles[index] : candles[index - 1]
    if (!bar || !(executed < Date.parse(coverage[bar.time]?.interval_end) / 1000)) continue
    seen.add(fill.id)
    let group = groups.get(bar.time)
    if (!group) {
      group = { time: bar.time, high: bar.high, low: bar.low, buy: 0, sell: 0 }
      groups.set(bar.time, group)
    }
    group[side === 'close' ? 'sell' : side]++
  }
  return [...groups.values()].sort((a, b) => a.time - b.time)
}

// Screen-space proportions follow the reference's overlapping Vs and one shaft.
// Native pane rendering supplies device-pixel scaling, clipping and camera updates.
const color = '#707070'
const gap = 6, depth = 6, pitch = 4.6, stem = 7, stroke = 2.1
const reach = count => gap + (count - 1) * pitch + depth + stem + stroke

function drawStack(ctx, x, wick, direction, count, halfWidth, height) {
  const tip = wick + direction * gap
  // Work in outward coordinates, where the candle-facing tip is zero.
  const visibleStart = direction > 0 ? -tip : tip - height
  const visibleEnd = direction > 0 ? height - tip : tip
  const lastTip = (count - 1) * pitch
  const end = lastTip + depth + stem
  const wickVisible = wick >= 0 && wick <= height
  if (visibleEnd < -stroke || visibleStart > end + stroke) return wickVisible

  const first = Math.max(0, Math.ceil((visibleStart - depth - stroke) / pitch))
  const last = Math.min(count - 1, Math.floor((visibleEnd + stroke) / pitch))
  ctx.save()
  ctx.translate(x, tip)
  ctx.scale(1, direction)
  ctx.beginPath()
  for (let i = first; i <= last; i++) {
    const y = i * pitch
    ctx.moveTo(-halfWidth, y + depth)
    ctx.lineTo(0, y)
    ctx.lineTo(halfWidth, y + depth)
  }
  // A clipped stack keeps its true outer end; never attach a false shaft to the last visible V.
  if (lastTip <= visibleEnd + stroke && end >= visibleStart - stroke) {
    ctx.moveTo(0, lastTip)
    ctx.lineTo(0, end)
  }
  ctx.stroke()
  ctx.restore()
  return visibleStart > -stroke / 2 || visibleEnd < end + stroke / 2
}

export function executionMarkers(onClipped = () => {}) {
  let chart, series, invalidate, groups = []
  let latestClipped = [], clippedKey = '', queued = false
  function report(clipped) {
    const key = clipped.map(g => `${g.time}/${g.side}/${g.count}`).join(',')
    if (key === clippedKey) return
    clippedKey = key
    latestClipped = clipped
    // Notify Vue after chart paint. If the chart/scope changed during the frame
    // only the newest clipping state reaches the caption.
    if (!queued) {
      queued = true
      queueMicrotask(() => { queued = false; onClipped(latestClipped) })
    }
  }

  function visitVisible(visit) {
    const range = chart?.timeScale().getVisibleRange()
    if (!range) return
    for (let i = lowerBound(groups, range.from); i < groups.length && groups[i].time <= range.to; i++) visit(groups[i])
  }

  const renderer = { draw(target) {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
      const scale = chart.timeScale()
      const halfWidth = Math.max(1.3, Math.min(7, scale.options().barSpacing * 0.39))
      const clipped = []
      ctx.save()
      ctx.strokeStyle = color
      ctx.lineJoin = 'round'
      ctx.lineCap = 'butt'
      ctx.lineWidth = stroke
      visitVisible(group => {
        const x = scale.timeToCoordinate(group.time)
        if (x == null || x < 0 || x >= width) return
        for (const side of ['buy', 'sell']) {
          const count = group[side]
          if (!count) continue
          const buying = side === 'buy'
          const wick = series.priceToCoordinate(buying ? group.low : group.high)
          if (wick != null && drawStack(ctx, x, wick, buying ? 1 : -1, count, halfWidth, height)) {
            clipped.push({ time: group.time, side, count })
          }
        }
      })
      ctx.restore()
      report(clipped)
    })
  } }
  // Keep indicator lines from painting over executions. The frozen chart
  // includes this native top layer with the crosshair explicitly disabled.
  const views = [{ zOrder: () => 'top', renderer: () => renderer }]

  return {
    attached(params) { chart = params.chart; series = params.series; invalidate = params.requestUpdate },
    detached() { chart = series = invalidate = null; report([]) },
    paneViews: () => views,
    setGroups(value) {
      groups = value
      report([])
      invalidate?.()
    },
    autoscaleInfo() {
      // Preserve the candle scale for ordinary groups when existing margins
      // already fit. Bound any extra padding so dense execution never flattens prices.
      if (!groups.length || !chart) return null
      let buy = 0, sell = 0
      visitVisible(group => { buy = Math.max(buy, group.buy); sell = Math.max(sell, group.sell) })
      const height = chart.paneSize(series.getPane().paneIndex()).height
      const base = series.priceScale().options().scaleMargins
      const extra = (count, margin) => count
        ? Math.max(0, Math.min(reach(count) - height * margin, height * 0.12)) : 0
      const below = extra(buy, base.bottom), above = extra(sell, base.top)
      return below || above ? { priceRange: null, margins: { below, above } } : null
    },
  }
}
