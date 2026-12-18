import { weeklyCapture } from './weekly-capture.js'
import { compositeChartOverlays } from './DrawingLayer.js'
import { reactive, ref, shallowRef, triggerRef, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { createChart, CandlestickSeries, HistogramSeries, LineSeries, TrackingModeExitMode, createSeriesMarkers } from 'lightweight-charts'
import { currentEasternDay } from './display-time.js'
import { adaptCandles, easternTick, easternTimestamp, formatEastern } from './chart-data.js'
import { indexAtTime } from './chart-time-index.js'
import { crossoverStyles, studyStyle } from './chart-studies.js'
import { RecentCharts } from './recent-charts.js'
import roster from './watchlist-roster.json'
import { weeklySectorStudies } from './sector-studies.js'
import { chartGestures } from './chart-gestures.js'
import { requestDeskAgent } from './desk-agent.js'
import { executionMarkers, groupExecutions } from './execution-markers.js'
import { marketStructure } from './market-structure.js'
import { extendedHoursBands } from './extended-hours-bands.js'
import { daySeparators } from './day-separators.js'
import { readAlertLink } from './chart-alerts.js'

// Studies on the price pane share the candle scale without setting its bounds.
const priceOverlayOptions = { autoscaleInfoProvider: () => null }

const lastLiveSymbolKey = 'arbitrade.lastLiveSymbol'

function initialLiveSymbol() {
  try {
    const saved = localStorage.getItem(lastLiveSymbolKey)
    if (saved && (/^[A-Z]{1,16}$/.test(saved) || roster.market.some(item => item.symbol === saved))) return saved
  } catch {
    // Browser storage can be disabled.
  }
  return 'AAPL'
}

export function useMarketChart(container, paperSnapshot, automationLedger, automationCandle, comparison, focusTicker) {
  const phoneViewport = window.matchMedia('(max-width: 700px)')
  const mobileStudies = ref(phoneViewport.matches)
  const presetParams = () => ({ matrix: true, mobile_presets: mobileStudies.value })
  const indicatorError = ref('')
  // Large row arrays use shallow refs. Tail messages update only their suffix.
  const configured = shallowRef([])
  const presets = shallowRef([])
  const presetSaving = ref(false)
  const crossoversOpen = ref(false)
  function refreshStudies() {
    recent.clear()
    if (mode.value === 'live') {
      activeRevision = null
      connect(true)
    } else if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ action: 'refresh' }))
  }
  const configuredSeries = new Map()
  async function togglePreset(kind, period, frame) {
    if (presetSaving.value) return
    const token = generation
    const mobileEdit = phoneViewport.matches
    const enabled = !presets.value.some(item => item.timeframe === frame && item.type === kind && item.settings.window === period)
    presetSaving.value = true
    indicatorError.value = ''
    try {
      const response = await fetch('/api/indicator-presets/' + kind + '/' + period + '?' + new URLSearchParams(presetParams()), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: symbol.value, timeframe: frame, enabled }),
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.detail || 'Could not save this preset.')
      if (token !== generation) {
        if (mobileEdit && phoneViewport.matches) refreshStudies()
        return
      }
      const previous = new Map(presets.value.map(item => [item.id, item.rows]))
      presets.value = result.map(item => ({ ...item, rows: previous.get(item.id) || [] }))
      drawStudies()
      refreshStudies()
    } catch (error) {
      if (token === generation) indicatorError.value = error.message
    } finally {
      if (token === generation) presetSaving.value = false
    }
  }
  const shortWindow = ref('20')
  const longWindow = ref('50')
  const appliedShort = ref(20)
  const appliedLong = ref(50)
  const settingsError = ref('')
  const averages = shallowRef(null)
  const signals = computed(() => (averages.value?.rows || []).filter(row => row.signal).reverse())
  const selectedAverage = computed(() => averages.value?.rows.findLast(row => Date.parse(row.timestamp) / 1000 === selectedTime.value))
  const paperAccount = ref('live')
  const mode = ref('live')
  const saved = ref([])
  const alertLink = comparison ? null : readAlertLink()
  const liveSymbol = ref(comparison?.symbol ?? alertLink?.symbol ?? initialLiveSymbol())
  const symbol = ref(liveSymbol.value)
  const replaySymbol = ref('AAPL')
  const start = ref('')
  const end = ref('')
  const replay = ref(null)
  const playing = ref(false)
  const waiting = ref(false)
  let playback
  let replayUserSelection = false
  function chooseSymbol(value, userSelection = true) {
    replayUserSelection = userSelection
    replaySymbol.value = value
    const selection = saved.value.find((item) => item.symbol === value)
    start.value = easternTimestamp(selection?.start)
    end.value = easternTimestamp(selection?.end)
  }
  function next() {
    if (socket?.readyState === WebSocket.OPEN && !waiting.value && !replay.value?.done) {
      waiting.value = true
      socket.send(JSON.stringify({ action: 'next' }))
    }
  }
  const pinned = ref(false)
  const hover = ref(null)
  const candles = shallowRef([])
  const recent = new RecentCharts()
  const chartVerified = ref(false)
  const chartPreviewAt = ref(null)
  let firstChartReady = false
  let activeKey, activeRevision, activeData, activeAsOf
  let olderPending = false
  let hasOlder = false
  let switchedTicker = false
  const chartSession = ref(0)
  const chartRevision = ref(0)
  const changeChartSnapshot = () => { chartRevision.value++ }
  const viewedDates = shallowRef(null)
  let viewport = ''
  function trackRange(range) {
    const key = range ? `${Math.max(0, Math.ceil(range.from))}:${Math.min(candles.value.length - 1, Math.floor(range.to))}` : ''
    if (key !== viewport) {
      viewport = key
      changeChartSnapshot()
    }
    const dates = chart.timeScale().getVisibleRange()
    if (dates?.from !== viewedDates.value?.from || dates?.to !== viewedDates.value?.to) viewedDates.value = dates
    // Fit-to-content can report a tiny negative value from floating point rounding.
    if (chartVerified.value && hasOlder && !olderPending && range && range.from < -1e-6 && socket?.readyState === WebSocket.OPEN) {
      olderPending = true
      socket.send(JSON.stringify({ action: 'older' }))
    }
  }
  const coverage = shallowRef({})
  const structureEnabled = ref(false)
  const relativeStrengthEnabled = ref(false)
  const structureOverlays = reactive({ BOS: true, CHoCH: true, swings: true })
  const structure = computed(() => chartVerified.value && structureEnabled.value
    ? marketStructure(candles.value, coverage.value) : null)
  const structureEvents = computed(() => structure.value?.events.filter(event => structureOverlays[event.type]) ?? [])
  const structurePoints = computed(() => structureOverlays.swings ? structure.value?.points ?? [] : [])
  const selectedTime = ref(null)
  const timeframe = ref(comparison?.frame ?? alertLink?.frame ?? '1d')
  const transport = ref('Connecting')
  const feed = ref({ status: 'connecting' })
  const source = ref('Yahoo Finance · stored observations')
  const failure = ref('')
  const clock = ref(Date.now())
  const selected = computed(() => candles.value[indexAtTime(candles.value, selectedTime.value)])
  watch([candles, selectedTime, pinned, crossoversOpen, configured, presets, structureEnabled, structureOverlays],
    changeChartSnapshot, { flush: 'sync' })
  const age = computed(() => feed.value.source_time_utc
    ? `${Math.max(0, (clock.value - Date.parse(feed.value.source_time_utc)) / 1000).toFixed(0)} seconds`
    : 'No source observation received in this session')
  let chart, prices, volume, shortLine, longLine, markers, socket, retry, timer
  let strengthPane
  const strengthZoom = ref(null)
  const drawingRevision = ref(0)
  const drawingTool = ref(null)
  const showExtendedHours = ref(false)
  const marketBands = showLabels => extendedHoursBands(
    () => prices, () => coverage.value, () => showExtendedHours.value, () => phoneViewport.matches, showLabels)
  const priceBands = marketBands(true)
  const volumeBands = marketBands()
  watch(showExtendedHours, () => {
    priceBands.refresh()
    changeChartSnapshot()
  }, { flush: 'sync' })
  let gestures
  let generation = 0
  let disposed = false
  let selectionsRetry
  const executionGroups = shallowRef([])
  const clippedExecutions = shallowRef([])
  const executions = executionMarkers(clipped => {
    if (!disposed) clippedExecutions.value = clipped
  })
  // Fills are immutable and returned in ID order. Cash, pending orders and
  // unchanged polls cannot change the plotted executions.
  const automationSnapshot = computed(() => mode.value === 'live' && paperAccount.value === 'live' ? automationLedger.value : null)
  const showCrossoverPair = computed(() => crossoversOpen.value || Boolean(automationSnapshot.value))
  const markerSnapshot = computed(() => automationSnapshot.value || paperSnapshot.value)
  const markerAccount = computed(() => automationSnapshot.value?.account.id || paperAccount.value)
  const fillRevision = computed(() => {
    const snapshot = markerSnapshot.value
    return snapshot ? `${snapshot.account.id}/${snapshot.fills.length}/${snapshot.fills.at(-1)?.id || 0}` : ''
  })
  const receiptCutoff = computed(() => mode.value === 'replay' ? replay.value?.current?.receipt_id ?? 0 : null)
  watch([fillRevision, chartVerified, markerAccount, symbol, timeframe, receiptCutoff, candles, coverage], () => {
    const snapshot = markerSnapshot.value
    const groups = chartVerified.value && snapshot?.account.id === markerAccount.value && snapshot?.fills.length
      ? groupExecutions(snapshot, markerAccount.value, symbol.value, candles.value, coverage.value, receiptCutoff.value)
      : []
    if (!groups.length && !executionGroups.value.length) return
    executionGroups.value = groups
    executions.setGroups(groups)
  })
  watch(fillRevision, changeChartSnapshot)

  async function loadSelections() {
    clearTimeout(selectionsRetry)
    try {
      const response = await fetch('/api/replay/selections', { signal: AbortSignal.timeout(10000) })
      if (!response.ok) throw new Error('Could not load saved selections')
      const items = await response.json()
      if (disposed) return
      saved.value = items
      if (!start.value && !end.value) {
        const choice = replayUserSelection ? replaySymbol.value : items.find(item => item.symbol === symbol.value)?.symbol ?? items[0]?.symbol ?? symbol.value
        chooseSymbol(choice, replayUserSelection)
      }
      if (failure.value === 'Could not load saved selections · retrying') failure.value = ''
      if (mode.value === 'replay' && !socket && start.value && end.value) connect()
    } catch (error) {
      if (disposed) return
      failure.value = 'Could not load saved selections · retrying'
      selectionsRetry = setTimeout(loadSelections, 3000)
    }
  }

  const volumeColors = { up: '#608b78', down: '#a36f7e' }
  function renderRows(rows, statuses, cached) {
    const data = cached?.data ?? adaptCandles(rows, volumeColors)
    activeData = data
    const wasEmpty = candles.value.length === 0
    const previousFirst = candles.value[0]?.time
    const previousLatest = candles.value.at(-1)?.time
    const following = !pinned.value
    const scale = chart.timeScale()
    const visible = scale.getVisibleLogicalRange()
    const showingTail = visible && visible.to >= candles.value.length - 1
    candles.value = data.candles
    coverage.value = cached?.coverage ?? Object.fromEntries(statuses.map((s) => [Date.parse(s.timestamp) / 1000, s]))
    prices.setData(data.prices)
    volume.setData(data.volumes)
    if (following || indexAtTime(data.candles, selectedTime.value) < 0) {
      pinned.value = false
      selectedTime.value = data.candles.at(-1)?.time
    }
    const count = data.candles.length
    const capacity = Math.max(25, Math.floor(container.value.clientWidth / 10))
    if (cached?.range) {
      scale.setVisibleLogicalRange(cached.range)
    } else if (!wasEmpty && visible && (!showingTail || data.candles[0]?.time < previousFirst)) {
      // A live revision or rollover must not pull a reader out of history.
      const offset = Math.max(0, indexAtTime(data.candles, previousFirst))
      scale.setVisibleLogicalRange({ from: visible.from + offset, to: visible.to + offset })
    } else if (wasEmpty && count && sectorWeek.value) {
      scale.fitContent()
    } else if (switchedTicker) {
      // Set the offset once. The time scale follows new bars from that offset.
      if (wasEmpty && count) {
        const rightPadding = Math.round(capacity * 0.1)
        const to = count - 1 + rightPadding
        scale.setVisibleLogicalRange({ from: to - capacity + 1, to })
      }
    } else if (wasEmpty && ['1d', '1w'].includes(timeframe.value)) {
      scale.fitContent()
    } else if (wasEmpty && count > capacity) {
      scale.setVisibleLogicalRange({ from: count - capacity, to: count + 1 })
    } else if (count && (wasEmpty || (following && showingTail && visible.from <= 0 && count <= capacity))) {
      scale.fitContent()
    } else if (following && showingTail && data.candles.at(-1)?.time > previousLatest) {
      scale.scrollToRealTime()
    }
  }

  function prependOlderPage(message) {
    const count = candles.value.length
    if (!count || candles.value[0].timestamp !== message.before ||
        !message.candles.length || message.candles.at(-1).timestamp >= message.before) return false

    const pairs = [[message.moving_averages, averages.value]]
    for (const [prefix, loaded] of [[message.indicators, configured.value], [message.presets, presets.value]]) {
      if (prefix.length !== loaded.length) return false
      for (const item of prefix) pairs.push([item, loaded.find(previous => previous.id === item.id)])
    }
    // Local preset edits may have cleared the loaded study while the page was in flight.
    // Recover from one full snapshot if the server and browser disagree on the suffix.
    if (pairs.some(([prefix, loaded]) => !loaded || loaded.rows.length !== count ||
        loaded.rows[0]?.timestamp !== message.before || prefix.rows.length !== message.candles.length)) return false
    for (const [prefix, loaded] of pairs) prefix.rows = prefix.rows.concat(loaded.rows)
    message.candles = message.candles.concat(candles.value)
    message.coverage = message.coverage.concat(Object.values(coverage.value))
    return true
  }

  function applyTail(message) {
    const start = message.replace_from
    const count = candles.value.length
    const rows = message.candles
    if (!activeData || !count || ![count - 1, count].includes(start) || !rows?.length || rows.length > 2) return false
    const stamps = rows.map(row => row.timestamp)
    if ((start < count && stamps[0] !== candles.value[start].timestamp)
        || (start === count && stamps[0] <= candles.value[count - 1].timestamp)
        || (stamps.length === 2 && stamps[1] <= stamps[0])) return false
    const aligned = items => items?.length === stamps.length && items.every((item, i) => item.timestamp === stamps[i])
    const pairs = [[averages.value, message.moving_averages]]
    for (const [loaded, patch] of [[configured.value, message.indicators], [presets.value, message.presets]]) {
      if (loaded.length !== patch?.length || loaded.some((item, i) => item.id !== patch[i].id)) return false
      for (let i = 0; i < loaded.length; i++) pairs.push([loaded[i], patch[i]])
    }
    if (!aligned(message.coverage) || pairs.some(([prior, next]) =>
      prior?.rows.length !== count || !aligned(next?.rows))) return false
    const data = adaptCandles(rows, volumeColors)
    const previouslyMarked = start < count && averages.value.rows[start].signal
    for (const key of ['candles', 'prices', 'volumes']) {
      activeData[key].splice(start, count - start, ...data[key])
    }
    for (const [prior, next] of pairs) prior.rows.splice(start, count - start, ...next.rows)
    for (const [i, bar] of data.candles.entries()) {
      coverage.value[bar.time] = message.coverage[i]
      prices.update(data.prices[i])
      volume.update(data.volumes[i])
      const point = value => value === null ? { time: bar.time } : { time: bar.time, value }
      const average = message.moving_averages.rows[i]
      shortLine.update(point(average.short))
      longLine.update(point(average.long))
      for (const [, study] of pairs.slice(1)) configuredSeries.get(study.id)?.update(point(study.rows[i].value))
    }
    if (!pinned.value) selectedTime.value = data.candles.at(-1).time
    for (const state of [candles, coverage, averages, configured, presets]) triggerRef(state)
    if (showCrossoverPair.value && (previouslyMarked || message.moving_averages.rows.some(row => row.signal))) renderMarkers()
    return true
  }

  function renderAverages(value) {
    if (showCrossoverPair.value && averages.value !== value) changeChartSnapshot()
    averages.value = value
    for (const [series, field] of [[shortLine, 'short'], [longLine, 'long']]) {
      series.setData((value?.rows || []).map((row) => ({
        time: Date.parse(row.timestamp) / 1000,
        ...(row[field] === null ? {} : { value: row[field] }),
      })))
    }
    renderMarkers()
  }

  function renderMarkers() {
    if (automationSnapshot.value) {
      const time = Date.parse(automationCandle.value) / 1000
      const row = signals.value.find(signal => Date.parse(signal.timestamp) / 1000 === time)
      markers.setMarkers(row ? [{ time, position: 'aboveBar', shape: 'circle', size: .4,
        color: '#084c3d', text: row.signal === 'up' ? '↑ Crossover' : '↓ Crossover' }] : [])
      return
    }
    const rows = showCrossoverPair.value ? signals.value.slice().reverse() : []
    markers.setMarkers(rows.map(row => {
      const up = row.signal === 'up'
      return { time: Date.parse(row.timestamp) / 1000, position: up ? 'belowBar' : 'aboveBar',
        shape: up ? 'arrowUp' : 'arrowDown', color: up ? '#087f5b' : '#b42340', size: 1,
        text: up ? 'SMA up' : 'SMA down' }
    }))
  }

  const pairStyles = computed(() => crossoverStyles(appliedShort.value, appliedLong.value))
  const pair = computed(() => [
    { name: 'SMA ' + appliedShort.value, type: 'sma', ...pairStyles.value.short, value: selectedAverage.value?.short },
    { name: 'SMA ' + appliedLong.value, type: 'sma', ...pairStyles.value.long, value: selectedAverage.value?.long },
  ])
  const benchmark = shallowRef(new Map())
  const sectorWeek = computed(() => timeframe.value === '1w' && roster.sectors.some(item => item.symbol === symbol.value))
  const sectorStudies = computed(() => sectorWeek.value && !mobileStudies.value
    ? weeklySectorStudies(symbol.value, candles.value, coverage.value, benchmark.value) : [])
  // Replay's benchmark must come from receipts available at its own cursor.
  // In live mode refresh completed weeks every five minutes while in this view.
  const referenceRequest = computed(() => {
    if (mobileStudies.value || !sectorWeek.value || !Object.values(coverage.value).some(row => row.complete)) return null
    if (mode.value === 'replay') return replay.value?.current?.received_at_utc || null
    return Math.floor(clock.value / 300000)
  })
  watch(referenceRequest, async (request, previous, invalidate) => {
    if (typeof request !== 'number' || typeof previous !== 'number') benchmark.value = new Map()
    if (request === null) return
    const abort = new AbortController()
    invalidate(() => abort.abort())
    try {
      const query = typeof request === 'string' ? '?' + new URLSearchParams({ as_of: request }) : ''
      const response = await fetch('/api/watchlist/benchmark-weeks' + query, { signal: abort.signal })
      if (!response.ok) return
      const rows = await response.json()
      if (!abort.signal.aborted) benchmark.value = new Map(rows.map(row => [row.timestamp, row.close]))
    } catch {
      // Missing reference prices leave gaps. The live refresh retries next cycle.
    }
  })
  const visibleStudies = computed(() => [
    ...sectorStudies.value,
    ...(showCrossoverPair.value ? [] : [
      ...presets.value.toSorted((a, b) => b.type.localeCompare(a.type) || a.settings.window - b.settings.window),
      ...configured.value,
    ]),
  ])
  watch(sectorStudies, () => { if (chart && !disposed) drawStudies() })

  const relativeReference = shallowRef(new Map())
  const relativeRequest = computed(() => relativeStrengthEnabled.value && mode.value === 'live'
    ? symbol.value + '/' + timeframe.value : null)
  watch(relativeRequest, (request, _previous, invalidate) => {
    relativeReference.value = new Map()
    if (!request) return
    const [ticker, frame] = request.split('/')
    const query = new URLSearchParams({ symbol: ticker, timeframe: frame })
    const abort = new AbortController()
    let poll
    let loadingDelay = 250
    invalidate(() => { abort.abort(); clearTimeout(poll) })
    async function load() {
      let delay = 10000
      try {
        const response = await fetch('/api/relative-strength?' + query, {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        })
        if (!response.ok) throw Error('Benchmark request failed')
        const result = await response.json()
        if (abort.signal.aborted) return
        if (result.status === 'ready') {
          relativeReference.value = new Map(result.rows.map(row => [row.timestamp, row]))
          loadingDelay = 250
          delay = 60000
        } else if (result.status === 'loading') {
          delay = loadingDelay
          loadingDelay = Math.min(loadingDelay * 2, 4000)
        }
      } catch {
        if (abort.signal.aborted) return
      }
      poll = setTimeout(load, delay)
    }
    load()
  })
  const relativeRows = computed(() => {
    if (!relativeStrengthEnabled.value || !chartVerified.value || !relativeReference.value.size) return []
    return candles.value.map(candle => {
      const reference = relativeReference.value.get(candle.timestamp)
      const status = coverage.value[candle.time]
      if (!status?.complete || !reference || status.interval_end !== reference.interval_end) return { time: candle.time }
      const ratio = candle.close / reference.close
      const value = 100 * (52 * ratio / (reference.prior_sum + ratio) - 1)
      return Number.isFinite(value) ? { time: candle.time, value } : { time: candle.time }
    })
  })
  function relativeViewport() {
    const scale = chart.timeScale()
    const range = scale.getVisibleLogicalRange()
    const rows = relativeRows.value
    const first = Math.max(0, Math.floor(range?.from ?? 0) - 1)
    const last = Math.max(0, Math.min(rows.length, Math.ceil(range?.to ?? rows.length) + 2))
    return rows.slice(first, last)
  }
  function relativeExtent(rows) {
    const maximum = rows.reduce((extent, row) => Math.max(extent, Math.abs(row.value ?? 0)), 0)
    return strengthZoom.value ?? (maximum ? Math.max(0.01, maximum * 1.18) : 1)
  }
  const strengthScale = {
    getVisibleRange() {
      const extent = relativeExtent(relativeViewport())
      return { from: -extent, to: extent }
    },
    setVisibleRange({ to }) {
      strengthZoom.value = Math.max(0.01, to)
    },
    setAutoScale() {
      strengthZoom.value = null
    },
  }
  function relativeFrame() {
    void drawingRevision.value
    const box = strengthPane?.getHTMLElement()?.getBoundingClientRect()
    if (!box?.height) return null
    const host = container.value.getBoundingClientRect()
    const { width } = chart.paneSize(strengthPane.paneIndex())
    const rows = relativeViewport()
    return { width, fullWidth: host.width, height: box.height, top: box.top - host.top,
      extent: relativeExtent(rows), rows, timeScale: chart.timeScale() }
  }
  watch(relativeStrengthEnabled, enabled => {
    if (!chart) return
    gestures?.stop()
    if (enabled) {
      strengthPane = chart.addPane(true)
      strengthPane.moveTo(1)
      strengthPane.setStretchFactor(0.30)
    } else if (strengthPane) {
      chart.removePane(strengthPane.paneIndex())
      strengthPane = null
    }
    strengthScale.setAutoScale()
    changeChartSnapshot()
  })
  watch([relativeRows, strengthZoom], changeChartSnapshot)
  watch([symbol, timeframe, mode], strengthScale.setAutoScale)

  const chartStudies = computed(() => [...(showCrossoverPair.value ? pair.value : []), ...visibleStudies.value.map(item => ({
    name: item.name, type: item.type, ...studyStyle(item),
    value: selectedTime.value == null ? null : item.rows.find(row => Date.parse(row.timestamp) === selectedTime.value * 1000)?.value,
  }))])

  function drawStudies() {
    const showPair = showCrossoverPair.value
    shortLine.applyOptions({ visible: showPair, ...pairStyles.value.short })
    longLine.applyOptions({ visible: showPair, ...pairStyles.value.long })
    const instances = visibleStudies.value
    const ids = new Set(instances.map((item) => item.id))
    for (const [id, series] of configuredSeries) {
      if (!ids.has(id)) { chart.removeSeries(series); configuredSeries.delete(id) }
    }
    for (const item of instances) {
      let series = configuredSeries.get(item.id)
      if (!series) {
        series = chart.addSeries(LineSeries, {
          ...studyStyle(item),
          priceLineVisible: false, lastValueVisible: false,
          ...(item.pane === 'price' ? priceOverlayOptions : {}),
          ...(item.pane === 'ratio' ? { priceFormat: { type: 'price', precision: 5, minMove: 0.00001 } } : {}),
        }, item.pane === 'price' ? 0 : volume.getPane().paneIndex() + (item.pane === 'ratio' || !sectorWeek.value ? 1 : 2))
        if (item.pane !== 'price') series.getPane().setStretchFactor(0.35)
        configuredSeries.set(item.id, series)
      }
      series.setData(item.rows.map((row) => ({ time: Date.parse(row.timestamp) / 1000,
        ...(row.value === null ? {} : { value: row.value }) })))
    }
  }

  function showCrossovers(open) {
    crossoversOpen.value = open
  }

  watch([automationCandle, () => Boolean(automationSnapshot.value)], () => {
    if (!markers || disposed) return
    renderMarkers()
    changeChartSnapshot()
  })

  watch(showCrossoverPair, () => {
    if (!markers || disposed) return
    drawStudies()
    renderMarkers()
    changeChartSnapshot()
  })

  function applyWindows() {
    const short = Number(shortWindow.value), long = Number(longWindow.value)
    if (![shortWindow.value, longWindow.value].every((value) => /^[1-9]\d*$/.test(value)) ||
        !Number.isSafeInteger(short) || !Number.isSafeInteger(long) || short >= long) {
      settingsError.value = 'SMA windows must be positive whole numbers with short smaller than long.'
      return
    }
    settingsError.value = ''
    appliedShort.value = short
    appliedLong.value = long
    connect()
  }

  function cacheActiveView() {
    if (!activeKey || !activeRevision || !activeData?.candles.length || !averages.value) return
    recent.save(activeKey, { revision: activeRevision, asOf: activeAsOf, data: activeData,
      coverage: coverage.value, hasOlder, averages: averages.value, configured: configured.value,
      presets: presets.value, range: chart.timeScale().getVisibleLogicalRange(),
      pinned: pinned.value, selectedTime: selectedTime.value, source: source.value,
      scales: [prices, volume].map(series => {
        const scale = series.priceScale()
        return scale.options().autoScale ? null : scale.getVisibleRange()
      }) })
  }

  function restoreView(view) {
    renderRows(null, null, view)
    pinned.value = view.pinned
    selectedTime.value = view.selectedTime
    hasOlder = view.hasOlder
    configured.value = view.configured
    presets.value = view.presets
    renderAverages(view.averages)
    drawStudies()
    source.value = view.source
    for (const [index, series] of [prices, volume].entries()) {
      if (view.scales[index]) series.priceScale().setVisibleRange(view.scales[index])
      else series.priceScale().setAutoScale(true)
    }
  }

  function connect(retain = false) {
    changeChartSnapshot()
    gestures?.stop()
    if (retain !== true) cacheActiveView()
    chartVerified.value = false
    olderPending = false
    const nextSymbol = mode.value === 'live' ? liveSymbol.value : replaySymbol.value
    if (retain !== true) switchedTicker = nextSymbol !== symbol.value
    if (nextSymbol !== symbol.value) {
      prices.priceScale().setAutoScale(true)
      volume.priceScale().setAutoScale(true)
    }
    symbol.value = nextSymbol
    paperAccount.value = mode.value === 'live' ? 'live' : null
    clearTimeout(playback)
    playing.value = false
    waiting.value = false
    replay.value = null
    const token = ++generation
    chartSession.value = token
    presetSaving.value = false
    clearTimeout(retry)
    socket?.close()
    socket = null
    // Weekly sector relative-strength rows depend on a separately fetched index.
    // Only the chart socket's own validated sources are eligible for reuse.
    activeKey = mode.value === 'live' && !sectorWeek.value
      ? JSON.stringify([mode.value, symbol.value, timeframe.value, appliedShort.value, appliedLong.value, phoneViewport.matches]) : null
    const cached = retain !== true && activeKey ? recent.take(activeKey) : null
    if (retain !== true) {
      activeRevision = cached?.revision ?? null
      activeAsOf = cached?.asOf ?? null
      activeData = null
      hasOlder = false
    }
    chartPreviewAt.value = activeAsOf
    if (!cached && retain !== true) {
      candles.value = []
      coverage.value = {}
      selectedTime.value = null
      pinned.value = false
      hover.value = null
      prices.setData([])
      volume.setData([])
      renderAverages(null)
      configured.value = []
      presets.value = []
      drawStudies()
      source.value = mode.value === 'replay' ? 'Recorded observations' : 'Yahoo Finance'
    }
    feed.value = retain === true ? { ...feed.value, status: 'connecting' } : { status: 'connecting' }
    chart.timeScale().applyOptions({ timeVisible: !['1d', '1w'].includes(timeframe.value) })
    failure.value = ''
    transport.value = 'Connecting'
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const params = new URLSearchParams({ ...presetParams(), symbol: symbol.value, timeframe: timeframe.value,
      short_window: String(appliedShort.value), long_window: String(appliedLong.value) })
    if (mode.value === 'replay') {
      if (!start.value || !end.value) {
        transport.value = 'Waiting for replay range'
        replay.value = { done: true, message: saved.value.some(item => item.symbol === symbol.value) ? 'Choose a recorded receipt-time range.' : 'No recorded data for ' + symbol.value + '.' }
        fetch('/api/indicator-presets?' + params)
          .then(response => { if (!response.ok) throw Error('Could not load presets.'); return response.json() })
          .then(items => { if (token === generation) { presets.value = items.map(item => ({ ...item, rows: [] })); drawStudies() } })
          .catch(error => { if (token === generation) indicatorError.value = error.message })
        return
      }
      params.set('start', start.value)
      params.set('end', end.value)
      params.set('calendar', 'NASDAQ')
    }
    if (mode.value === 'live') {
      params.set('compact', 'true')
      if (activeRevision) params.set('revision', activeRevision)
      params.set('paged', 'true')
      params.set('incremental_pages', 'true')
    }
    const oldest = cached ? cached.data.candles[0] : retain === true ? candles.value[0] : null
    if (oldest) params.set('oldest', oldest.timestamp)
    socket = new WebSocket(`${protocol}//${location.host}/api/${mode.value}?${params}`)
    if (cached) {
      hover.value = null
      restoreView(cached)
    }
    let awaitingInitial = true
    let resyncing = false
    function resync() {
      resyncing = true
      activeRevision = null
      chartVerified.value = false
      socket.close()
    }
    socket.onopen = () => { if (token === generation) transport.value = 'Connected to FastAPI' }
    socket.onmessage = ({ data }) => {
      if (token !== generation || disposed || resyncing) return
      try {
        const message = JSON.parse(data)
        if (message.type === 'error') throw new Error(message.error)
        if (message.symbol !== symbol.value || message.interval !== timeframe.value) return
        waiting.value = false
        if (mode.value === 'replay') {
          clearTimeout(playback)
          replay.value = message.replay
          if (message.replay.done) playing.value = false
          if (playing.value) playback = setTimeout(next, 500)
        }
        if (mode.value === 'live') {
          // Status alone cannot confirm a cached view. Older servers still
          // bootstrap with an authoritative snapshot and revisionless updates.
          const ack = message.type === 'validated' && activeData && activeRevision && message.revision === activeRevision
          if (awaitingInitial ? message.type !== 'snapshot' && !ack :
              !['snapshot', 'status', 'older', 'tail', 'candle'].includes(message.type)) return resync()
          if (message.type === 'status' && (message.revision ?? null) !== (activeRevision ?? null)) return resync()
          if (activeRevision && message.type === 'candle') return resync()
          if ((message.type === 'tail' || (message.type === 'older' && activeRevision)) &&
              (!activeRevision || activeRevision !== message.base_revision)) return resync()
        }
        if ((message.type === 'older' && !prependOlderPage(message)) ||
            (message.type === 'tail' && !applyTail(message))) return resync()
        feed.value = message.feed
        source.value = message.source
        if (message.type === 'snapshot' || message.type === 'older') {
          renderRows(message.candles, message.coverage)
        }
        if (message.type === 'candle') {
          const rows = candles.value.filter((c) => c.timestamp !== message.candle.timestamp)
          rows.push(message.candle)
          const statuses = Object.values(coverage.value).filter((s) => s.timestamp !== message.candle.timestamp)
          statuses.push(message.completion)
          // Replaces matching timestamps, including late revisions, and appends
          // new intervals. Both chart panes use the same backend candle rows.
          renderRows(rows, statuses)
        }
        if (message.type !== 'tail' && message.moving_averages) renderAverages(message.moving_averages)
        if (message.type !== 'tail' && (message.indicators || message.presets)) {
          if (message.indicators) configured.value = message.indicators
          if (message.presets) presets.value = message.presets
          drawStudies()
        }
        awaitingInitial = false
        if (message.type === 'snapshot' || message.revision) activeRevision = message.revision ?? null
        if (message.as_of) activeAsOf = message.as_of
        if (message.has_older !== undefined) hasOlder = message.has_older
        if (message.older_ack || message.type === 'older' || !hasOlder) olderPending = false
        if (!comparison && !firstChartReady && candles.value.length) {
          firstChartReady = true
          performance.mark('arbitrade-first-chart')
        }
        chartVerified.value = true
        chartPreviewAt.value = null
        if (message.older_ack || ['snapshot', 'validated', 'older'].includes(message.type)) {
          requestAnimationFrame(() => {
            if (token === generation && !disposed) trackRange(chart.timeScale().getVisibleLogicalRange())
          })
        }
        if (message.paper_account_id) paperAccount.value = message.paper_account_id
      } catch (error) {
        chartVerified.value = false
        activeRevision = null
        chartPreviewAt.value = activeAsOf
        failure.value = `Could not update chart: ${error.message}`
        if (mode.value === 'live') resync()
      }
    }
    socket.onclose = () => {
      if (token !== generation || disposed) return
      chartVerified.value = false
      chartPreviewAt.value = mode.value === 'live' ? activeAsOf : null
      feed.value = { ...feed.value, status: 'disconnected' }
      transport.value = 'Disconnected from FastAPI · retrying'
      playing.value = false
      clearTimeout(playback)
      if (mode.value === 'live') retry = setTimeout(() => connect(true), 3000)
      else transport.value = 'Disconnected from FastAPI'
    }
    socket.onerror = () => { if (token === generation) transport.value = 'FastAPI connection error' }
  }

  function pin(time) {
    gestures?.stop()
    const index = indexAtTime(candles.value, time)
    if (index < 0) return
    selectedTime.value = time
    pinned.value = true
    const scale = chart.timeScale()
    const range = scale.getVisibleLogicalRange()
    if (range && (index < range.from || index > range.to)) {
      const half = (range.to - range.from) / 2
      scale.setVisibleLogicalRange({ from: index - half, to: index + half })
    }
  }

  function inspect(event) {
    hover.value = event.point && event.seriesData.has(prices)
      ? { time: event.time, x: event.point.x, y: event.point.y,
        clientX: event.sourceEvent?.clientX ?? hover.value?.clientX,
        clientY: event.sourceEvent?.clientY ?? hover.value?.clientY } : null
  }

  function clickCandle(event) {
    if (!gestures?.isPlotPinching() && event.seriesData.has(prices)) pin(event.time)
  }

  function changeMode(value) {
    mode.value = value
    connect()
    if (value === 'replay') loadSelections()
  }

  function selectInstrument(value, sector = false) {
    const frame = sector ? '1w' : timeframe.value
    if (value === symbol.value && frame === timeframe.value) return
    timeframe.value = frame
    if (mode.value === 'replay') {
      chooseSymbol(value)
    } else {
      liveSymbol.value = value
      try {
        if (!comparison) localStorage.setItem(lastLiveSymbolKey, value)
      } catch {
        // Keep the selection usable for this session when storage is unavailable.
      }
    }
    connect()
  }

  function togglePlayback() {
    playing.value = !playing.value
    clearTimeout(playback)
    if (playing.value) next()
  }

  function changeViewport() {
    mobileStudies.value = phoneViewport.matches
    fitChartLabels()
    if (mode.value === 'replay' && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ action: 'refresh', mobile_presets: phoneViewport.matches }))
    } else connect()
  }
  function fitChartLabels() {
    const phone = phoneViewport.matches
    chart.applyOptions({
      layout: { fontSize: phone ? 10 : 12 },
      rightPriceScale: { minimumWidth: phone ? 64 : 96 },
      // The phone chart page is scroll-locked. Let the plot keep drags that start diagonally.
      handleScroll: { vertTouchDrag: phone },
      trackingMode: { exitMode: phone ? TrackingModeExitMode.OnTouchEnd : TrackingModeExitMode.OnNextTap },
      handleScale: { pinch: !phone, axisPressedMouseMove: { time: !phone, price: true } },
    })
    volume.applyOptions({ title: phone ? '' : 'Volume (shares)' })
  }
  watch(currentEasternDay, () => chart?.applyOptions({ localization: { timeFormatter: formatEastern } }))
  onMounted(() => {
    chart = createChart(container.value, {
      autoSize: true,
      layout: { attributionLogo: false, textColor: '#53655d', background: { type: 'solid', color: '#faf8f2' },
        panes: { enableResize: true, separatorColor: '#a9b6ad', separatorHoverColor: 'transparent' } },
      grid: { vertLines: { visible: false }, horzLines: { color: '#e3e2d8' } },
      // Reserve label space across volume tick-format changes (e.g. 999 -> 1K).
      // Otherwise the shared plot width changes and bars jump horizontally.
      rightPriceScale: { borderVisible: false, minimumWidth: 96 },
      crosshair: { vertLine: { color: '#739db0' }, horzLine: { color: '#739db0' } },
      localization: { timeFormatter: formatEastern },
      timeScale: { timeVisible: true, secondsVisible: false, borderVisible: false, tickMarkFormatter: easternTick },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      kineticScroll: { mouse: true, touch: true },
    })
    prices = chart.addSeries(CandlestickSeries, {
      upColor: '#084c3d', downColor: '#682d40', borderVisible: false,
      wickUpColor: '#084c3d', wickDownColor: '#682d40',
    }, 0)
    prices.priceScale().applyOptions({ scaleMargins: { top: 0.15, bottom: 0.15 } })
    volume = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, title: 'Volume (shares)' }, 1)
    volume.getPane().setStretchFactor(phoneViewport.matches ? .32 : .25)
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0 } })
    const smaOptions = { ...priceOverlayOptions, visible: false, priceLineVisible: false, lastValueVisible: false }
    longLine = chart.addSeries(LineSeries, { ...smaOptions, ...pairStyles.value.long }, 0)
    shortLine = chart.addSeries(LineSeries, { ...smaOptions, ...pairStyles.value.short }, 0)
    prices.attachPrimitive({ updateAllViews() { drawingRevision.value++ } })
    prices.attachPrimitive(executions)
    prices.attachPrimitive(priceBands)
    volume.attachPrimitive(volumeBands)
    prices.getPane().attachPrimitive(daySeparators(() => prices))
    volume.getPane().attachPrimitive(daySeparators(() => prices))
    markers = createSeriesMarkers(prices, [], { autoScale: false })
    chart.panes()[0].setStretchFactor(1)
    chart.subscribeCrosshairMove(inspect)
    chart.subscribeClick(clickCandle)
    chart.timeScale().subscribeVisibleLogicalRangeChange(trackRange)
    fitChartLabels()
    phoneViewport.addEventListener('change', changeViewport)
    gestures = chartGestures(chart, container.value, volume, () => candles.value.at(-1)?.time,
      () => ({ pane: strengthPane, scale: strengthScale }), prices, pin, focusTicker)
    timer = setInterval(() => { clock.value = Date.now() }, 1000)
    connect()
    if (!comparison) loadSelections()
  })

  onBeforeUnmount(() => {
    disposed = true
    recent.clear()
    generation++
    clearTimeout(retry)
    clearTimeout(selectionsRetry)
    clearTimeout(playback)
    clearInterval(timer)
    socket?.close()
    phoneViewport.removeEventListener('change', changeViewport)
    gestures?.dispose()
    chart?.unsubscribeClick(clickCandle)
    chart?.unsubscribeCrosshairMove(inspect)
    chart?.timeScale().unsubscribeVisibleLogicalRangeChange(trackRange)
    markers?.detach()
    prices?.detachPrimitive(executions)
    prices?.detachPrimitive(priceBands)
    volume?.detachPrimitive(volumeBands)
    chart?.remove()
  })

  async function captureVisibleChart() {
    if (!chart || !chartVerified.value || waiting.value) throw Error('Wait for the chart to finish loading.')
    const revision = chartRevision.value
    const range = chart.timeScale().getVisibleLogicalRange()
    if (!range) throw Error('No visible chart to capture.')
    const visible = candles.value.filter((row, index) => index >= Math.ceil(range.from) && index <= Math.floor(range.to))
    if (!visible.length) throw Error('Scroll to visible candles before requesting a decision.')
    const observation = feed.value.latest_observation
    const sourceTime = feed.value.source_time_utc
    const screenshot = chart.takeScreenshot(true, false)
    const capture = {
      ticker: symbol.value, interval: timeframe.value,
      captured_at: new Date().toISOString(), candle_timestamp: visible.at(-1).timestamp,
      visible_candles: visible.length,
      last_quote_at: mode.value === 'replay' ? replay.value?.current?.received_at_utc ?? null : observation?.backend_received_at_utc ?? null,
      last_source_at: sourceTime ?? null,
      is_stale: feed.value.status !== 'live' || !sourceTime || Date.now() - Date.parse(sourceTime) > 30000,
      data_mode: mode.value,
      volume_status: visible.some(row => row.volume != null) ? 'visible' : 'unavailable',
    }
    await compositeChartOverlays(screenshot, container.value)
    if (!chartVerified.value || revision !== chartRevision.value) throw Error('The chart changed during capture. Try again.')
    if (timeframe.value === '1w') {
      const { chart: reviewed, readings } = weeklyCapture(screenshot, visible, coverage.value)
      return { ...capture, weekly_readings: readings, image: reviewed.toDataURL('image/png') }
    }
    return { ...capture, image: screenshot.toDataURL('image/png') }
  }

  return reactive({
    drawingRevision, drawingTool, showExtendedHours,
    drawingAxes: () => chart && ({ scale: chart.timeScale(), prices, size: chart.paneSize(0) }),
    mode, changeMode, selectInstrument, symbol, timeframe, connect, source, feed, transport, failure, age,
    candles, coverage, selected, selectedTime, pinned, pin, hover, executionGroups, clippedExecutions,
    selectedCoverage: computed(() => coverage.value[selectedTime.value]),
    latest: computed(() => candles.value.at(-1)),
    lastEnded: computed(() => candles.value.findLast(c => coverage.value[c.time]?.ended)),
    completed: computed(() => chartVerified.value ? Object.values(coverage.value).filter(c => c.ended) : []),
    hoveredCandle: computed(() => hover.value && candles.value[indexAtTime(candles.value, hover.value.time)]),
    captureVisibleChart, chartVerified, chartPreviewAt, chartSession, chartRevision, changeChartSnapshot,
    askDeskAgent: (question, { includeChart = false, capture = includeChart ? captureVisibleChart : undefined, conversationId, strategy } = {}) =>
      requestDeskAgent(question, capture, conversationId, mode.value, strategy),
    visibleRange: () => chart?.timeScale().getVisibleRange(),
    viewedDates,
    saved, start, end, replaySymbol, chooseSymbol, replay, playing, waiting, next, togglePlayback, paperAccount,
    presets, presetSaving, togglePreset, crossoversOpen, showCrossovers, chartStudies, indicatorError,
    structureEnabled, structureOverlays, structureEvents, structurePoints,
    relativeStrengthEnabled, relativeFrame,
    shortWindow, longWindow, appliedShort, appliedLong, applyWindows, settingsError, averages, signals, selectedAverage,
  })
}
