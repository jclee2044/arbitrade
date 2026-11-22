import assert from 'node:assert/strict'

export async function verifyOlderCandles(page, corrected = false) {
  // Check all loaded rows after timing so validation work does not affect p95.
  const rows = await page.locator('.market-column').evaluate(el => {
    const m = el.__vueParentComponent.props.market
    return m.candles.map((c,i) => ({ ...c, average: m.averages.rows[i],
      provenance: m.coverage[c.time].volume_provenance }))
  })
  assert(rows.length >= 512 && rows.length <= 720)
  const cents = index => corrected && index === 208 ? 77700 : 100*(109 + Math.floor(index/240)) + index%240
  for (const [i, row] of rows.entries()) {
    const index = 720 - rows.length + i
    const time = Date.UTC(2026,10,9 + Math.floor(index/240),14,30+index%240)
    assert.equal(Date.parse(row.timestamp), time)
    assert.equal(row.average.timestamp, row.timestamp)
    for (const field of ['open','high','low','close']) assert.equal(row[field], cents(index)/100)
    assert.equal(row.volume, index%240 === 0 ? null : 10)
    assert.equal(row.provenance, 'yahoo_quote_counter')
    for (const [field, period] of [['short',20], ['long',50]]) {
      let sum = 0
      for (let j = index-period+1; j<=index; j++) sum += cents(j)
      assert.equal(row.average[field], index+1 < period ? null : sum/(period*100))
    }
  }
  return rows.length
}
