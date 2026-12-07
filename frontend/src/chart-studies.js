import { LineStyle } from 'lightweight-charts'

export const periods = [10, 20, 30, 50, 100, 200]
export const timeframes = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1hr', '1d': 'D', '1w': 'W' }
const customColors = ['#705780', '#0e7490', '#a24051', '#4d7137']

// The canvas scales these CSS pixel widths by its device pixel ratio.
// A deeper shade also distinguishes presets that share a width.
const averageBands = [
  { from: 1, width: 0.5, sma: '#647ccc', ema: '#b47d26' },
  { from: 20, width: 1, sma: '#5875d6', ema: '#af7419' },
  { from: 30, width: 1, sma: '#4c6edc', ema: '#ab6d0e' },
  { from: 50, width: 1.5, smaWidth: 1, sma: '#3a60d0', ema: '#a56400' },
  { from: 100, width: 1.5, sma: '#365bc8', ema: '#985a00' },
  { from: 200, width: 2, sma: '#2846a8', ema: '#8a4f00' },
]

export function movingAverageStyle(type, window) {
  const band = averageBands.findLast(band => window >= band.from) ?? averageBands[0]
  return { color: band[type], lineWidth: type === 'sma' ? band.smaWidth ?? band.width : band.width,
    lineStyle: type === 'ema' ? LineStyle.Dashed : LineStyle.Solid }
}

export function crossoverStyles(shortWindow, longWindow) {
  const short = movingAverageStyle('sma', shortWindow)
  const long = movingAverageStyle('sma', longWindow)
  if (short.lineWidth === long.lineWidth) {
    if (long.lineWidth < 2) long.lineWidth += 0.5
    else short.lineWidth -= 0.5
  }
  return { short, long }
}

export function studyStyle({ type, settings, id, color }) {
  if (type === 'sma' || type === 'ema') return movingAverageStyle(type, settings?.window)
  return { color: color || customColors[id % customColors.length], lineWidth: 2, lineStyle: LineStyle.Solid }
}

export function studySwatch({ color, lineWidth, lineStyle }) {
  return {
    class: ['study-key', lineStyle === LineStyle.Dashed && 'dashed'],
    style: { '--line': color, '--line-width': lineWidth + 'px' },
  }
}
