// Limit inactive views by entries and by the total number of retained rows.
// Count candle, adapted OHLC, volume, coverage, averages and every study row.
export class RecentCharts {
  constructor(maxEntries = 6, maxRows = 24000) {
    this.maxEntries = maxEntries
    this.maxRows = maxRows
    this.entries = new Map()
    this.rows = 0
  }

  take(key) {
    const view = this.entries.get(key)
    if (view) {
      this.entries.delete(key)
      this.rows -= view.rows
    }
    return view
  }

  save(key, view) {
    this.take(key)
    view.rows = view.data.candles.length * 4 + view.averages.rows.length +
      [...view.configured, ...view.presets].reduce((total, item) => total + item.rows.length, 0)
    if (view.rows > this.maxRows) return
    this.entries.set(key, view)
    this.rows += view.rows
    while (this.rows > this.maxRows || this.entries.size > this.maxEntries) {
      this.take(this.entries.keys().next().value)
    }
  }

  clear() {
    this.entries.clear()
    this.rows = 0
  }
}
