import { compositeDrawings } from './DrawingLayer.js'
import { reactive, ref, shallowRef, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { createChart, CandlestickSeries, HistogramSeries, LineSeries, LineStyle, createSeriesMarkers } from 'lightweight-charts'
import { adaptCandles, easternTick, easternTimestamp, formatEastern } from './chart-data.js'
import { movingAverageColors, studyColor } from './chart-studies.js'
import roster from './watchlist-roster.json'
import { weeklySectorStudies } from './sector-studies.js'
import { chartGestures } from './chart-gestures.js'
import { requestDeskAgent } from './desk-agent.js'
import { executionMarkers, groupExecutions } from './execution-markers.js'

// Studies on the price pane share the candle scale without setting its bounds.
const priceOverlayOptions = { autoscaleInfoProvider: () => null }

export function useMarketChart(container, paperSnapshot) {
  const availableTypes = ref([])
  const indicatorType = ref('')
  const indicatorName = ref('')
  const indicatorSettings = ref({})
  const indicatorError = ref('')
  const indicatorSaving = ref(false)
  // The socket replaces chart data and study rows as complete snapshots.
  const configured = shallowRef([])
  const presets = shallowRef([])
  const presetSaving = ref(false)
  const tab = ref('indicators')
  const editedWindows = ref({})
  function refreshStudies() {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ action: 'refresh' }))
  }
  async function saveWindow(item) {
    indicatorError.value = ''
    const window = Number(editedWindows.value[item.id] ?? item.settings.window)
    try {
      const response = await fetch('/api/indicators/' + item.id, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { ...item.settings, window } }),
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.detail || 'Could not save window')
      refreshStudies()
    } catch (error) { indicatorError.value = error.message }
  }
  const selectedType = computed(() => availableTypes.value.find((item) => item.type === indicatorType.value))
  const configuredSeries = new Map()
  async function togglePreset(kind, period, frame) {
    if (presetSaving.value) return
    const token = generation
    const enabled = !presets.value.some(item => item.timeframe === frame && item.type === kind && item.settings.window === period)
    presetSaving.value = true
    indicatorError.value = ''
    try {
      const response = await fetch('/api/indicator-presets/' + kind + '/' + period + '?matrix=true', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: symbol.value, timeframe: frame, enabled }),
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.detail || 'Could not save this preset.')
      if (token !== generation) return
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
  function chooseType(value) {
    indicatorType.value = value
    const definition = availableTypes.value.find((item) => item.type === value)
    indicatorSettings.value = Object.fromEntries(Object.entries(definition?.settings || {}).map(([key, spec]) => [key, String(spec.default)]))
  }
  async function addIndicator() {
    indicatorError.value = ''
    const settings = {}
    for (const [key, spec] of Object.entries(selectedType.value?.settings || {})) {
      const raw = indicatorSettings.value[key]
      const value = Number(raw)
      if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value) || value < spec.minimum) {
        indicatorError.value = `${spec.label} must be a positive whole number.`
        return
      }
      settings[key] = value
    }
    if (!indicatorName.value.trim()) {
      indicatorError.value = 'Enter an indicator name.'
      return
    }
    const selection = { symbol: symbol.value, timeframe: timeframe.value }
    indicatorSaving.value = true
    try {
      const response = await fetch('/api/indicators', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...selection, type: indicatorType.value, name: indicatorName.value, settings }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Could not save indicator.')
      indicatorName.value = ''
      if (selection.symbol === symbol.value && selection.timeframe === timeframe.value) {
        refreshStudies()
      }
    } catch (error) {
      indicatorError.value = error.message
    } finally {
      indicatorSaving.value = false
    }
  }
  const shortWindow = ref('20')
  const longWindow = ref('50')
  const appliedShort = ref(20)
  const appliedLong = ref(50)
  const settingsError = ref('')
  const averages = shallowRef(null)
  const averageRows = computed(() => averages.value?.rows || [])
  const signals = computed(() => averageRows.value.filter((row) => row.signal).reverse())
  const selectedAverage = computed(() => averageRows.value.find((row) => Date.parse(row.timestamp) / 1000 === selectedTime.value))
  const paperAccount = ref('live')
  const mode = ref('live')
  const saved = ref([])
  const liveSymbol = ref('AAPL')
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
  let hasOlder = false
  let switchedTicker = false
  const chartSession = ref(0)
  const chartRevision = ref(0)
  const changeChartSnapshot = () => { chartRevision.value++ }
  let viewport = ''
  function trackRange(range) {
    const key = range ? `${Math.max(0, Math.ceil(range.from))}:${Math.min(candles.value.length - 1, Math.floor(range.to))}` : ''
    if (key !== viewport) {
      viewport = key
      changeChartSnapshot()
    }
    if (hasOlder && range && range.from < 32 && socket?.readyState === WebSocket.OPEN) {
      hasOlder = false
      socket.send(JSON.stringify({ action: 'older' }))
    }
  }
  const coverage = shallowRef({})
  const selectedTime = ref(null)
  const timeframe = ref('1m')
  const transport = ref('Connecting')
  const feed = ref({ status: 'connecting' })
  const source = ref('Yahoo Finance · stored observations')
  const failure = ref('')
  const clock = ref(Date.now())
  const selected = computed(() => candles.value.find((c) => c.time === selectedTime.value))
  watch([candles, selectedTime, pinned, tab, configured, presets], changeChartSnapshot, { flush: 'sync' })
  const age = computed(() => feed.value.source_time_utc
    ? `${Math.max(0, (clock.value - Date.parse(feed.value.source_time_utc)) / 1000).toFixed(0)} seconds`
    : 'No source observation received in this session')
  let chart, prices, volume, shortLine, longLine, markers, socket, retry, timer
  const drawingRevision = ref(0)
  const drawingTool = ref(null)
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
  const fillRevision = computed(() => {
    const snapshot = paperSnapshot.value
    return snapshot ? `${snapshot.account.id}/${snapshot.fills.length}/${snapshot.fills.at(-1)?.id || 0}` : ''
  })
  const receiptCutoff = computed(() => mode.value === 'replay' ? replay.value?.current?.receipt_id ?? 0 : null)
  watch([fillRevision, paperAccount, symbol, timeframe, receiptCutoff, candles, coverage], () => {
    const snapshot = paperSnapshot.value
    const groups = snapshot?.account.id === paperAccount.value && snapshot.fills.length
      ? groupExecutions(snapshot, paperAccount.value, symbol.value, candles.value, coverage.value, receiptCutoff.value)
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

  function renderRows(rows, statuses) {
    const data = adaptCandles(rows, { up: '#608b78', down: '#a36f7e' })
    const wasEmpty = candles.value.length === 0
    const previousFirst = candles.value[0]?.time
    const previousLatest = candles.value.at(-1)?.time
    const following = !pinned.value
    const scale = chart.timeScale()
    const visible = scale.getVisibleLogicalRange()
    const showingTail = visible && visible.to >= candles.value.length - 1
    candles.value = data.candles
    coverage.value = Object.fromEntries(statuses.map((s) => [Date.parse(s.timestamp) / 1000, s]))
    prices.setData(data.prices)
    volume.setData(data.volumes)
    if (following || !data.candles.some((c) => c.time === selectedTime.value)) {
      pinned.value = false
      selectedTime.value = data.candles.at(-1)?.time
    }
    const count = data.candles.length
    const capacity = Math.max(25, Math.floor(container.value.clientWidth / 10))
    if (!wasEmpty && visible && (!showingTail || data.candles[0]?.time < previousFirst)) {
      // A live revision or rollover must not pull a reader out of history.
      const offset = Math.max(0, data.candles.findIndex(c => c.time === previousFirst))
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
    } else if (wasEmpty && ['1d', '1w', '1mo'].includes(timeframe.value)) {
      scale.fitContent()
    } else if (wasEmpty && count > capacity) {
      scale.setVisibleLogicalRange({ from: count - capacity, to: count + 1 })
    } else if (count && (wasEmpty || (following && showingTail && visible.from <= 0 && count <= capacity))) {
      scale.fitContent()
    } else if (following && showingTail && data.candles.at(-1)?.time > previousLatest) {
      scale.scrollToRealTime()
    }
    trackRange(scale.getVisibleLogicalRange())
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

  function renderAverages(value) {
    if (tab.value === 'signals' && averages.value !== value) changeChartSnapshot()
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
    const rows = tab.value === 'signals' ? signals.value.slice().reverse() : []
    const plotted = rows.map(row => {
      const time = Date.parse(row.timestamp) / 1000
      const selected = pinned.value && time === selectedTime.value
      const up = row.signal === 'up'
      return { time, position: up ? 'belowBar' : 'aboveBar', shape: up ? 'arrowUp' : 'arrowDown',
        color: selected ? '#225d76' : up ? '#087f5b' : '#b42340', size: selected ? 1.4 : 1,
        text: (up ? 'SMA up' : 'SMA down') + (selected ? ' · Pinned' : '') }
    })
    if (pinned.value && !plotted.some(mark => mark.time === selectedTime.value)) {
      plotted.push({ time: selectedTime.value, position: 'aboveBar', shape: 'circle', color: '#225d76', text: 'Pinned' })
      plotted.sort((a, b) => a.time - b.time)
    }
    markers.setMarkers(plotted)
  }

  const pair = computed(() => [
    { name: 'SMA ' + appliedShort.value, color: movingAverageColors.sma, type: 'sma', value: selectedAverage.value?.short },
    { name: 'SMA ' + appliedLong.value, color: movingAverageColors.sma, type: 'sma', value: selectedAverage.value?.long },
  ])
  const benchmark = shallowRef(new Map())
  const sectorWeek = computed(() => timeframe.value === '1w' && roster.sectors.some(item => item.symbol === symbol.value))
  const sectorStudies = computed(() => sectorWeek.value
    ? weeklySectorStudies(symbol.value, candles.value, coverage.value, benchmark.value) : [])
  // Replay's benchmark must come from receipts available at its own cursor.
  // In live mode refresh completed weeks every five minutes while in this view.
  const referenceRequest = computed(() => {
    if (!sectorWeek.value || !Object.values(coverage.value).some(row => row.complete)) return null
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
    ...(tab.value === 'signals' ? [] : [...presets.value, ...configured.value]),
  ])
  watch(sectorStudies, () => { if (chart && !disposed) drawStudies() })
  const chartStudies = computed(() => [...(tab.value === 'signals' ? pair.value : []), ...visibleStudies.value.map(item => ({
    name: item.name, type: item.type, color: item.color || studyColor(item),
    value: selectedTime.value == null ? null : item.rows.find(row => Date.parse(row.timestamp) === selectedTime.value * 1000)?.value,
  }))])

  function drawStudies() {
    const showPair = tab.value === 'signals'
    shortLine.applyOptions({ visible: showPair, color: movingAverageColors.sma })
    longLine.applyOptions({ visible: showPair, color: movingAverageColors.sma })
    const instances = visibleStudies.value
    const ids = new Set(instances.map((item) => item.id))
    for (const [id, series] of configuredSeries) {
      if (!ids.has(id)) { chart.removeSeries(series); configuredSeries.delete(id) }
    }
    for (const item of instances) {
      let series = configuredSeries.get(item.id)
      if (!series) {
        series = chart.addSeries(LineSeries, {
          color: item.color || studyColor(item), lineWidth: 2, lineStyle: item.type === 'ema' ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible: false, lastValueVisible: false,
          ...(item.pane === 'price' ? priceOverlayOptions : {}),
          ...(item.pane === 'ratio' ? { priceFormat: { type: 'price', precision: 5, minMove: 0.00001 } } : {}),
        }, item.pane === 'price' ? 0 : item.pane === 'ratio' || !sectorWeek.value ? 2 : 3)
        if (item.pane !== 'price') series.getPane().setStretchFactor(0.35)
        configuredSeries.set(item.id, series)
      }
      series.setData(item.rows.map((row) => ({ time: Date.parse(row.timestamp) / 1000,
        ...(row.value === null ? {} : { value: row.value }) })))
    }
  }

  function selectTab(value) {
    tab.value = value
    drawStudies()
    renderAverages(averages.value)
  }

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

  function connect(retain = false) {
    changeChartSnapshot()
    gestures?.stop()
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
    hasOlder = false
    if (retain !== true) {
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
    chart.timeScale().applyOptions({ timeVisible: !['1d', '1w', '1mo'].includes(timeframe.value) })
    failure.value = ''
    transport.value = 'Connecting'
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const params = new URLSearchParams({ matrix: true, symbol: symbol.value, timeframe: timeframe.value,
      short_window: String(appliedShort.value), long_window: String(appliedLong.value) })
    if (mode.value === 'replay') {
      if (!start.value || !end.value) {
        transport.value = 'Waiting for replay range'
        replay.value = { done: true, message: saved.value.some(item => item.symbol === symbol.value) ? 'Choose a recorded receipt-time range.' : 'No recorded data for ' + symbol.value + '.' }
        fetch('/api/indicator-presets?' + new URLSearchParams({symbol:symbol.value,matrix:true}))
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
      params.set('paged', 'true')
      params.set('incremental_pages', 'true')
    }
    if (retain === true && candles.value.length) params.set('oldest', candles.value[0].timestamp)
    socket = new WebSocket(`${protocol}//${location.host}/api/${mode.value}?${params}`)
    socket.onopen = () => { if (token === generation) transport.value = 'Connected to FastAPI' }
    socket.onmessage = ({ data }) => {
      if (token !== generation || disposed) return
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
        feed.value = message.feed
        source.value = message.source
        if (message.type === 'older' && !prependOlderPage(message)) {
          connect(true)
          return
        }
        if (message.type === 'snapshot' || message.type === 'older') {
          renderRows(message.candles, message.coverage)
          hasOlder = Boolean(message.has_older)
          trackRange(chart.timeScale().getVisibleLogicalRange())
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
        if (message.moving_averages) renderAverages(message.moving_averages)
        if (message.indicators || message.presets) {
          if (message.indicators) configured.value = message.indicators
          if (message.presets) presets.value = message.presets
          drawStudies()
        }
        if (message.paper_account_id) paperAccount.value = message.paper_account_id
      } catch (error) {
        failure.value = `Could not update chart: ${error.message}`
      }
    }
    socket.onclose = () => {
      if (token !== generation || disposed) return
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
    const index = candles.value.findIndex(c => c.time === time)
    if (index < 0) return
    selectedTime.value = time
    pinned.value = true
    renderMarkers()
    const scale = chart.timeScale()
    const range = scale.getVisibleLogicalRange()
    if (range && (index < range.from || index > range.to)) {
      const half = (range.to - range.from) / 2
      scale.setVisibleLogicalRange({ from: index - half, to: index + half })
    }
  }

  function inspect(event) {
    hover.value = event.point && event.seriesData.has(prices)
      ? { time: event.time, x: event.point.x, y: event.point.y } : null
  }

  function clickCandle(event) {
    if (event.seriesData.has(prices)) pin(event.time)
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
    }
    connect()
  }

  function togglePlayback() {
    playing.value = !playing.value
    clearTimeout(playback)
    if (playing.value) next()
  }

  onMounted(() => {
    chart = createChart(container.value, {
      autoSize: true,
      layout: { attributionLogo: true, textColor: '#53655d', background: { type: 'solid', color: '#faf8f2' } },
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
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0 } })
    const smaOptions = { ...priceOverlayOptions, color: movingAverageColors.sma, lineWidth: 2, priceLineVisible: false, lastValueVisible: false }
    shortLine = chart.addSeries(LineSeries, smaOptions, 0)
    longLine = chart.addSeries(LineSeries, smaOptions, 0)
    prices.attachPrimitive({ updateAllViews() { drawingRevision.value++ } })
    prices.attachPrimitive(executions)
    markers = createSeriesMarkers(prices, [], { autoScale: false })
    chart.panes()[0].setStretchFactor(1)
    chart.panes()[1].setStretchFactor(0.25)
    chart.subscribeCrosshairMove(inspect)
    chart.subscribeClick(clickCandle)
    chart.timeScale().subscribeVisibleLogicalRangeChange(trackRange)
    gestures = chartGestures(chart, container.value, volume)
    timer = setInterval(() => { clock.value = Date.now() }, 1000)
    connect()
    fetch('/api/indicators/types').then((response) => {
      if (!response.ok) throw new Error('Could not load indicator types.')
      return response.json()
    }).then((types) => { availableTypes.value = types; chooseType(types[0]?.type || '') })
      .catch((error) => { indicatorError.value = error.message })
    loadSelections()
  })

  onBeforeUnmount(() => {
    disposed = true
    generation++
    clearTimeout(retry)
    clearTimeout(selectionsRetry)
    clearTimeout(playback)
    clearInterval(timer)
    socket?.close()
    gestures?.dispose()
    chart?.unsubscribeClick(clickCandle)
    chart?.unsubscribeCrosshairMove(inspect)
    chart?.timeScale().unsubscribeVisibleLogicalRangeChange(trackRange)
    markers?.detach()
    prices?.detachPrimitive(executions)
    chart?.remove()
  })

  async function captureVisibleChart() {
    if (!chart || waiting.value) throw Error('Wait for the chart to finish loading.')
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
      volume_status: visible.some(row => row.volume != null) ? 'visible' : 'unavailable',
    }
    await compositeDrawings(screenshot, container.value)
    return { ...capture, image: screenshot.toDataURL('image/png') }
  }

  return reactive({
    drawingRevision, drawingTool, drawingAxes: () => chart && ({ scale: chart.timeScale(), prices, size: chart.paneSize(0) }),
    mode, changeMode, selectInstrument, symbol, timeframe, connect, source, feed, transport, failure, age,
    candles, coverage, selected, selectedTime, pinned, pin, hover, executionGroups, clippedExecutions,
    selectedCoverage: computed(() => coverage.value[selectedTime.value]),
    latest: computed(() => candles.value.at(-1)),
    lastEnded: computed(() => candles.value.findLast(c => coverage.value[c.time]?.ended)),
    completed: computed(() => Object.values(coverage.value).filter(c => c.ended)),
    hoveredCandle: computed(() => hover.value && candles.value.find(c => c.time === hover.value.time)),
    captureVisibleChart, chartSession, chartRevision, changeChartSnapshot,
    askDeskAgent: (question, { includeChart = false, capture = includeChart ? captureVisibleChart : undefined, conversationId, strategy } = {}) =>
      requestDeskAgent(question, capture, conversationId, mode.value, strategy),
    visibleRange: () => chart?.timeScale().getVisibleRange(),
    saved, start, end, replaySymbol, chooseSymbol, replay, playing, waiting, next, togglePlayback, paperAccount,
    configured, presets, presetSaving, togglePreset, tab, selectTab, chartStudies, editedWindows, availableTypes, indicatorType, indicatorName, indicatorSettings,
    chooseType, selectedType, addIndicator, indicatorSaving, indicatorError, saveWindow,
    shortWindow, longWindow, appliedShort, appliedLong, applyWindows, settingsError, averages, signals, selectedAverage,
  })
}
