// Both measures use completed weekly closes. A missing week breaks the average.
export function weeklySectorStudies(symbol, candles, coverage, benchmark) {
  const average = [], strength = [], window = []
  let previous
  for (const { time, timestamp, close } of candles) {
    const complete = coverage[time]?.complete === true
    if (!complete || time - previous > 10 * 86400) window.length = 0
    if (complete) window.push(close)
    if (window.length > 30) window.shift()
    average.push({ timestamp, value: window.length === 30 ? window.reduce((a, b) => a + b, 0) / 30 : null })
    const reference = benchmark.get(timestamp)
    strength.push({ timestamp, value: complete && reference > 0 ? close / reference : null })
    previous = time
  }
  return [
    { id: 'sector-ma', name: '30-week average', type: 'sma', pane: 'price', settings: { window: 30 }, rows: average },
    { id: 'sector-rs', name: 'Relative strength · ' + symbol + ' / S&P 500', type: 'ratio',
      pane: 'ratio', color: '#206440', rows: strength },
  ]
}
