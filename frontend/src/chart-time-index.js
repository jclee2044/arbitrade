// Both candle series and execution-marker groups are ordered by UTC seconds.
export function lowerBound(rows, time) {
  let left = 0, right = rows.length
  while (left < right) {
    const mid = left + Math.floor((right - left) / 2)
    if (rows[mid].time < time) left = mid + 1
    else right = mid
  }
  return left
}

export function indexAtTime(rows, time) {
  const index = lowerBound(rows, time)
  return index < rows.length && rows[index].time === time ? index : -1
}
