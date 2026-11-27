import { ref, shallowRef, onMounted, onBeforeUnmount, watch } from 'vue'

const prices = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const volumes = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

export function quoteText(key, value) {
  if (!Number.isFinite(value)) return '—'
  if (key === 'price') return prices.format(value)
  if (key === 'volume') return volumes.format(value)
  if (key === 'rvol') return value.toFixed(2) + '×'
  const rounded = Number(value.toFixed(2))
  return (rounded > 0 ? '+' : '') + rounded.toFixed(2) + '%'
}

export function changeColor(value) {
  if (!Number.isFinite(value)) return ''
  const magnitude = Math.abs(Number(value.toFixed(2)))
  const band = [0.10, 0.50, 1.00, 2.00].filter(threshold => magnitude >= threshold).length
  return band ? 'watch-' + (value > 0 ? 'gain-' : 'loss-') + band : ''
}

export function useWatchlistQuotes(requested) {
  const quotes = shallowRef({})
  const visible = ref(!document.hidden)
  const visibility = () => { visible.value = !document.hidden }
  onMounted(() => document.addEventListener('visibilitychange', visibility))
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', visibility))

  watch([requested, visible], ([symbols, showing], _, cleanup) => {
    if (!symbols || !showing) return
    const controller = new AbortController()
    let timer
    cleanup(() => {
      controller.abort()
      clearTimeout(timer)
    })
    let retryDelay = 5000
    async function refresh() {
      let delay = 60000
      try {
        const response = await fetch('/api/watchlist/quotes?' + new URLSearchParams({ symbols }), {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        })
        if (!response.ok) throw Error('Watchlist request failed')
        const data = await response.json()
        if (controller.signal.aborted) return
        // Keep the last successful snapshot through a temporary total outage.
        if (data.status !== 'unavailable') quotes.value = data.quotes
        retryDelay = 5000
        if (Number.isFinite(data.pollAfterMs)) delay = Math.max(1000, Math.min(60000, data.pollAfterMs))
        if (data.status === 'loading') delay = Math.min(delay, 1500)
      } catch {
        if (controller.signal.aborted) return
        delay = retryDelay
        retryDelay = Math.min(60000, retryDelay * 2)
      }
      timer = setTimeout(refresh, delay)
    }
    refresh()
  }, { immediate: true })
  return { quotes }
}
