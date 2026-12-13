import { formatEastern, price } from './chart-data.js'

const cents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const candleFields = [['Open', 'open'], ['High', 'high'], ['Low', 'low'], ['Close', 'close']]

export function touchCrosshair(chart, host, prices) {
  const layer = document.createElement('div')
  layer.className = 'touch-crosshair'
  layer.setAttribute('aria-hidden', 'true')
  layer.hidden = true
  const label = document.createElement('div')
  label.className = 'touch-crosshair-label'
  const horizontalLabel = document.createElement('div')
  const verticalLabel = document.createElement('strong')
  const candleDetails = document.createElement('dl')
  candleDetails.className = 'facts touch-crosshair-facts'
  const candleValues = candleFields.map(([name, field]) => {
    const term = document.createElement('dt')
    term.textContent = name
    const value = document.createElement('dd')
    candleDetails.append(term, value)
    return { field, value }
  })
  label.append(horizontalLabel, verticalLabel, candleDetails)
  layer.append(label)
  host.append(layer)
  const workspace = host.closest('#desk')

  function plotPoint(touch) {
    const pane = prices.getPane().getHTMLElement()?.getBoundingClientRect()
    if (!pane) return null
    const scale = chart.timeScale()
    const x = touch.clientX - pane.left, y = touch.clientY - pane.top
    if (x < 0 || x >= scale.width() || y < 0 || y >= pane.height) return null
    return { x, y, pane, scale }
  }

  function timeAt(scale, x) {
    const index = scale.coordinateToLogical(x)
    if (index == null) return null
    const center = scale.logicalToCoordinate(index)
    const candle = prices.dataByIndex(index)
    if (center == null || !candle) return null
    if (x === center) return candle.time
    const adjacent = index + Math.sign(x - center)
    const neighbor = prices.dataByIndex(adjacent)
    const neighborX = scale.logicalToCoordinate(adjacent)
    if (!neighbor || neighborX == null || neighborX === center) return null
    return candle.time + (neighbor.time - candle.time) * (x - center) / (neighborX - center)
  }

  function candlesUnderLabel({ pane, scale }) {
    const first = scale.coordinateToLogical(label.offsetLeft)
    const last = scale.coordinateToLogical(label.offsetLeft + label.offsetWidth - 1)
    const topPrice = prices.coordinateToPrice(0)
    const bottomPrice = prices.coordinateToPrice(pane.height)
    if (first == null || last == null || topPrice == null || bottomPrice == null) return null
    const minPrice = Math.min(topPrice, bottomPrice)
    const maxPrice = Math.max(topPrice, bottomPrice)
    const highs = []
    let low = Infinity
    for (let index = first; index <= last; index++) {
      const candle = prices.dataByIndex(index)
      if (!candle || candle.low > maxPrice || candle.high < minPrice) continue
      highs.push(candle.high)
      low = Math.min(low, candle.low)
    }
    if (!highs.length) return null
    // Ignore the tallest wicks when placing the bubble above the candles.
    const rank = Math.ceil(highs.length * .9) - 1
    highs.sort((a, b) => a - b)
    const highY = prices.priceToCoordinate(highs[rank]), lowY = prices.priceToCoordinate(low)
    const fullHighY = prices.priceToCoordinate(highs.at(-1))
    const top = Math.max(0, Math.min(fullHighY, lowY))
    const bottom = Math.min(pane.height, Math.max(fullHighY, lowY))
    return {
      upperAnchor: Math.max(0, Math.min(highY, lowY)),
      bottom,
      middle: (top + bottom) / 2,
    }
  }

  function placeLabel(point, free) {
    const { y, pane } = point
    const height = label.offsetHeight
    let top = y < height + 36 ? y + 24 : y - height - 36
    const candles = free ? null : candlesUnderLabel(point)
    if (candles) {
      const upperEdge = Math.min(candles.upperAnchor, y)
      const lowerEdge = Math.max(candles.bottom, y)
      const bounds = workspace?.getBoundingClientRect()
      const minTop = bounds ? bounds.top - pane.top : -Infinity
      const maxBottom = bounds ? bounds.bottom - pane.top : Infinity
      const roomAbove = upperEdge - minTop
      const roomBelow = maxBottom - lowerEdge
      let below = y < candles.middle
      if ((below ? roomBelow : roomAbove) < height) below = roomBelow > roomAbove
      const gap = Math.max(0, Math.min(8, (below ? roomBelow : roomAbove) - height))
      top = below ? lowerEdge + gap : upperEdge - height - gap
      top = Math.max(minTop, Math.min(top, maxBottom - height))
    }
    label.style.top = `${top}px`
  }

  function show(touch, free) {
    const point = plotPoint(touch)
    const candle = point && !free ? prices.dataByIndex(point.scale.coordinateToLogical(point.x)) : null
    layer.hidden = !point || (!free && !candle)
    if (layer.hidden) return
    const { x, y, pane, scale } = point
    const lineX = free ? x : scale.timeToCoordinate(candle.time)
    const lineY = free ? y : prices.priceToCoordinate(candle.close)
    const bounds = host.getBoundingClientRect()
    layer.style.left = `${pane.left - bounds.left}px`
    layer.style.top = `${pane.top - bounds.top}px`
    layer.style.width = `${scale.width()}px`
    layer.style.height = `${pane.height}px`
    layer.style.setProperty('--crosshair-x', `${lineX}px`)
    layer.style.setProperty('--crosshair-y', `${lineY}px`)
    layer.classList.toggle('price-offscreen', lineY == null || lineY < 0 || lineY >= pane.height)
    verticalLabel.hidden = !free
    candleDetails.hidden = free
    if (free) {
      const time = timeAt(scale, x)
      const value = prices.coordinateToPrice(y)
      horizontalLabel.textContent = time == null ? 'Time unavailable' : formatEastern(time)
      verticalLabel.textContent = `Price ${value == null ? '—' : cents.format(value)}`
    } else {
      horizontalLabel.textContent = formatEastern(candle.time)
      for (const { field, value } of candleValues) value.textContent = price(candle[field])
    }
    placeLabel(point, free)
  }

  return {
    plotPoint,
    show,
    hide() { layer.hidden = true },
    dispose() { layer.remove() },
  }
}
