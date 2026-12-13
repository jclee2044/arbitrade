// Keep a small session cache. Every open validates the snapshot with the server.
const responses = new Map()

export async function readBacktest(path, signal) {
  const previous = responses.get(path)
  const response = await fetch(path, { signal, cache: 'no-store',
    headers: previous ? { 'If-None-Match': previous.tag } : {} })
  if (response.status === 304 && previous) return previous.body
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw Object.assign(new Error(typeof data.detail === 'string' ? data.detail : 'Backtest could not be loaded.'), { status: response.status })
  }
  const body = await response.json()
  const tag = response.headers.get('ETag')
  if (tag) {
    responses.delete(path)
    responses.set(path, { tag, body })
    if (responses.size > 20) responses.delete(responses.keys().next().value)
  }
  return body
}
