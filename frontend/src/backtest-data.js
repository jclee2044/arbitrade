// The route supports three variants. Keep their last verified results for this page session.
const results = new Map()
const pending = new Map()

export function loadBacktest(variant) {
  if (pending.has(variant)) return pending.get(variant)
  const request = fetchRun(variant).finally(() => pending.delete(variant))
  pending.set(variant, request)
  return request
}

async function fetchRun(variant) {
  const previous = results.get(variant)
  const response = await fetch('/api/backtests/daily?variant=' + encodeURIComponent(variant), {
    cache: 'no-store',
    headers: previous?.etag ? { 'If-None-Match': previous.etag } : {},
  })
  if (response.status === 304 && previous?.etag) return previous.run
  if (!response.ok) throw Error('Daily history could not be loaded.')
  const run = await response.json()
  results.set(variant, { run, etag: response.headers.get('ETag') })
  return run
}
