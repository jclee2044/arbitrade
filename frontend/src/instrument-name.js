const retryDelays = [1000, 3000]

export function requestInstrumentName(symbol, setName, onCleanup) {
  const request = new AbortController()
  const url = '/api/instrument-name?' + new URLSearchParams({ symbol })
  let retry
  onCleanup(() => {
    request.abort()
    clearTimeout(retry)
  })

  async function lookup(attempt) {
    let name
    let retryable
    try {
      const response = await fetch(url, { signal: request.signal })
      retryable = response.status >= 500 || response.status === 429
      if (response.ok) ({ name } = await response.json())
    } catch {
      retryable = true
    }
    if (request.signal.aborted) return
    if (retryable && attempt < retryDelays.length) {
      retry = setTimeout(() => lookup(attempt + 1), retryDelays[attempt])
      return
    }
    setName(name || 'Name unavailable')
  }

  lookup(0)
}
