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

const retryLimit = 30000
const idleLimit = 30000

export function useWatchlistQuotes(requested) {
  const quotes = shallowRef({})
  const transport = ref('waiting')
  const status = ref()
  let displayedSession
  const visible = ref(!document.hidden)
  const visibility = () => { visible.value = !document.hidden }
  onMounted(() => document.addEventListener('visibilitychange', visibility))
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', visibility))

  watch([requested, visible], ([symbols, showing], _, cleanup) => {
    transport.value = 'waiting'
    status.value = undefined
    if (!symbols || !showing) return

    // A sector toggle changes the subscription, but overlapping rows can keep
    // their last displayed quotes until the new snapshot or HTTP fallback.
    const roster = new Set(symbols.split(','))
    const query = new URLSearchParams({ symbols })
    const streamUrl = new URL('/api/watchlist/stream?' + query, location.href)
    streamUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    let stopped = false
    let socket, epoch, version
    let pollTimer, retryTimer, watchdog, pollController
    let retryDelay = 1000, pollDelay = 1000
    let pending, pendingSession, pendingStatus, frame

    function cancelPaint() {
      cancelAnimationFrame(frame)
      frame = undefined
      pending = undefined
    }

    // Keep at most one complete row per requested symbol between render frames.
    function publish(rows, replace, via, session, quoteStatus) {
      if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw Error('Invalid quote map')
      pendingSession = session
      pendingStatus = quoteStatus
      if (replace) pending = {}
      else pending ??= { ...quotes.value }
      for (const [symbol, row] of Object.entries(rows)) {
        if (roster.has(symbol)) pending[symbol] = row
      }
      function paint() {
        displayedSession = pendingSession
        quotes.value = pending
        transport.value = via
        status.value = pendingStatus
        frame = undefined
        pending = undefined
      }
      if (replace) {
        cancelAnimationFrame(frame)
        paint()
      } else if (frame === undefined) {
        frame = requestAnimationFrame(paint)
      }
    }

    function stopPolling() {
      clearTimeout(pollTimer)
      pollTimer = undefined
      pollController?.abort()
      pollController = undefined
    }

    async function poll() {
      pollTimer = undefined
      if (stopped || pollController || epoch !== undefined) return
      const controller = new AbortController()
      pollController = controller
      let delay = pollDelay
      try {
        const response = await fetch('/api/watchlist/quotes?' + query, {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        })
        if (!response.ok) throw Error('Watchlist request failed')
        const data = await response.json()
        if (controller.signal.aborted) return
        if (data.status === 'unavailable') {
          if (data.session && data.session !== displayedSession) publish({}, true, 'offline', data.session)
          throw Error('Quote service unavailable')
        }
        const retained = {}
        if ((data.status === 'partial' || data.status === 'loading') && data.session && data.session === displayedSession) {
          for (const [symbol, row] of Object.entries(quotes.value)) {
            if (!Object.hasOwn(data.quotes, symbol) && Number.isFinite(row?.price))
              retained[symbol] = { ...row, awaitingRefresh: true }
          }
        }
        publish({ ...retained, ...data.quotes }, true, 'poll', data.session, data.status)
        pollDelay = 1000
        delay = Number.isFinite(data.pollAfterMs) ? Math.max(1000, Math.min(60000, data.pollAfterMs)) : 60000
        if (data.status === 'loading') delay = Math.min(delay, 1500)
      } catch {
        if (controller.signal.aborted) return
        transport.value = 'offline'
        status.value = 'unavailable'
        pollDelay = Math.min(retryLimit, pollDelay * 2)
      } finally {
        if (pollController === controller) {
          pollController = undefined
          pollTimer = setTimeout(poll, delay)
        }
      }
    }

    function lostConnection() {
      clearTimeout(watchdog)
      const old = socket
      socket = undefined
      const wasStreaming = epoch !== undefined
      epoch = undefined
      old?.close()
      if (wasStreaming) cancelPaint()
      if (transport.value !== 'poll') transport.value = 'offline'
      if (pollTimer === undefined) poll()
      retryTimer = setTimeout(connect, retryDelay)
      retryDelay = Math.min(retryLimit, retryDelay * 2)
    }

    function armWatchdog(delay) {
      clearTimeout(watchdog)
      watchdog = setTimeout(lostConnection, delay)
    }

    function connect() {
      if (stopped) return
      let client
      try {
        client = new WebSocket(streamUrl)
      } catch {
        lostConnection()
        return
      }
      socket = client
      armWatchdog(5000)
      client.onmessage = event => {
        if (socket !== client) return
        try {
          const data = JSON.parse(event.data)
          if (!Number.isSafeInteger(data.version) || typeof data.epoch !== 'string' || !data.epoch) throw Error()
          if (epoch === undefined && data.type === 'snapshot' && data.version === 0) {
            stopPolling()
            cancelPaint()
            publish(data.quotes, true, 'push', data.session, data.status)
            epoch = data.epoch
            version = data.version
            retryDelay = 1000
          } else if (data.epoch === epoch && data.type === 'delta' && data.version === version + 1) {
            publish(data.quotes, false, 'push', data.session, data.status)
            version = data.version
          } else if (data.type !== 'heartbeat' || data.epoch !== epoch || data.version !== version) {
            throw Error('Watchlist stream requires a new snapshot')
          }
          armWatchdog(idleLimit)
        } catch {
          lostConnection()
        }
      }
      client.onerror = client.onclose = () => { if (socket === client) lostConnection() }
    }

    cleanup(() => {
      stopped = true
      clearTimeout(watchdog)
      clearTimeout(retryTimer)
      stopPolling()
      cancelPaint()
      const old = socket
      socket = undefined
      old?.close()
    })
    connect()
    // An old server or stalled handshake still has a functioning HTTP path.
    if (!pollController) pollTimer = setTimeout(poll, 750)
  }, { immediate: true })
  return { quotes, transport, status }
}
