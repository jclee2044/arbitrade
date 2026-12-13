import { h, nextTick, onBeforeUnmount, ref, Teleport, Transition, watch } from 'vue'
import { useMarketAlerts } from './market-alerts.js'
import roster from './watchlist-roster.json'
import { readReportSize, ReportResizeHandle, saveReportSize } from './ReportResizeHandle.js'
import { useReportChat } from './MarketAnalysisChat.js'
import { useMobileEdgeSwipe } from './MobileWorkspace.js'
import { toggleAnalysisRow } from './analysis-row-motion.js'
import { controlIcon } from './control-icon.js'
import { formatDay, inlineDate } from './display-time.js'
import { formatBriefingTime as when } from './chart-data.js'
import { studySwatch } from './chart-studies.js'
import MarketAnalysisChart, { chartImageStyle, createPreviewRenderer, smaOverlays } from './MarketAnalysisChart.js'
import { API_LIMIT_REACHED, apiErrorText } from './api-billing.js'

const num = value => value?.toFixed(2) ?? '—'
const price = quote => quote ? '$' + num(quote.price) : '—'
const pct = value => value == null ? '—' : (value > 0 ? '+' : '') + num(value) + '%'
const moveClass = value => value > 0 ? 'analysis-up' : value < 0 ? 'analysis-down' : undefined
const shareCount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const statuses = { candidate: 'Breakout', wait: 'Wait', incomplete: 'Incomplete', unavailable: 'Unavailable' }
const recommendations = { review_longs: 'Review longs', wait: 'Wait', defensive: 'Defensive' }
const choices = { long: 'Long', short: 'Short', wait: 'Wait' }
const waitReasons = {
  weekly_breakout_unconfirmed: 'The weekly breakout screen did not confirm a long setup.',
  entry_range_unconfirmed: 'The latest quote did not confirm an entry within the breakout range.',
  weekly_breakdown_unconfirmed: 'The weekly trend, support break, or cutoff price did not confirm a short setup.',
  tracked_setup_failed: 'A completed daily close crossed back through the tracked pivot.',
  tracked_entry_out_of_range: 'The cutoff price is outside the tracked pivot’s entry range.',
  tracked_followup_incomplete: 'The latest completed daily follow-up is unavailable.',
}
const reportCacheKey = 'arbitrade.analysis.latestReport.v1'
const reportLifetime = 24 * 60 * 60 * 1000

function canOpenReport(body, now = Date.now()) {
  if (body?.schedule_enabled !== false) return true
  const stamp = Date.parse(body.report?.generated_at || body.report?.slot)
  return now - stamp < reportLifetime
}

function readCachedReport() {
  try {
    const body = JSON.parse(localStorage.getItem(reportCacheKey))
    if (Number.isInteger(body?.revision) && Number.isFinite(Date.parse(body.report?.slot)) &&
        Number.isFinite(Date.parse(body.report.generated_at)) && Array.isArray(body.report.entries) &&
        body.labels && body.report.analysis?.status !== 'pending') return body
  } catch { /* Storage can be unavailable or contain an unusable snapshot. */ }
  return null
}

function cacheLatestReport(body) {
  try {
    if (!body.report) {
      localStorage.removeItem(reportCacheKey)
    } else if (body.report.analysis?.status !== 'pending' && body.manual_status !== 'running') {
      const snapshot = JSON.stringify(body)
      if (localStorage.getItem(reportCacheKey) !== snapshot) localStorage.setItem(reportCacheKey, snapshot)
    }
  } catch { /* The current report stays available in memory. */ }
}

function marketOverview(report) {
  const counts = { up: 0, down: 0, flat: 0, unavailable: 0 }
  for (const row of report.entries) {
    const move = row.quote?.change_pct
    counts[move == null ? 'unavailable' : move > 0 ? 'up' : move < 0 ? 'down' : 'flat']++
  }
  const breakout = report.entries.filter(row => row.status === 'candidate').length
  const model = report.analysis
  const hasEntry = report.entries.some(row => row.entry_in_range === true)
  const action = model?.recommendation ?? (report.market && hasEntry ? 'review_longs' : 'wait')
  const spy = report.market == null ? 'SPY’s weekly trend is unavailable.' : report.market
    ? 'SPY’s weekly trend supports longs.' : 'SPY’s weekly trend is unfavorable for longs.'
  const screen = breakout === 1 ? '1 ticker met the weekly breakout screen.'
    : `${breakout} tickers met the weekly breakout screen.`
  return { counts, action, summary: model?.summary || `${spy} ${screen}` }
}

function breadth({ up, down, flat, unavailable }) {
  return [
    'Session breadth · ',
    h('span', { class: 'analysis-up' }, up + ' up'), ' · ',
    h('span', { class: 'analysis-down' }, down + ' down'), ' · ',
    flat + ' flat', unavailable ? ' · ' + unavailable + ' unavailable' : null,
  ]
}

function previewSetups(report) {
  if (report.analysis?.status === 'pending') return []
  const setups = []
  const alerts = []
  for (const row of report.entries) {
    const decision = row.chart_decision
    for (const setup of Object.values(row.weekly_setups ?? {})) {
      if (setup.followup_complete !== true || setup.volume_confirmed !== true) continue
      const { side, status } = setup
      const move = side === 'long' ? 'breakout' : 'breakdown'
      const inRange = setup.entry === 'in_range' && (status === 'confirmed' || status === 'retested')
      const checked = decision?.status === 'valid' && decision.choice === side &&
        (side === 'short' || (row.status === 'candidate' && row.entry_in_range === true))
      const qualified = inRange && checked
      const item = { ticker: row.ticker, side }
      if (qualified && setups.length < 3) setups.push({ ...item, label: `${move} in range` })
      if (!setup.status_on || setup.status_on !== setup.followup_as_of) continue
      const label = status === 'failed' ? `failed ${move}`
        : status === 'retested' && inRange ? 'retest held'
          : status === 'confirmed' && qualified ? `new ${move}` : null
      if (label) alerts.push({ ...item, label, day: setup.status_on, priority: status === 'failed' ? 0 : 1 })
    }
  }
  // A failure takes precedence over another event from the same close.
  const [alert] = alerts.sort((a, b) => b.day.localeCompare(a.day) || a.priority - b.priority)
  if (!alert) return setups
  const otherSetups = setups.filter(item => item.ticker !== alert.ticker || item.side !== alert.side)
  const inSetups = otherSetups.length !== setups.length
  return [...otherSetups, { ...alert, alert: true, label: alert.label + (inSetups ? ' · in range' : '') }]
}

function overview(report) {
  const { counts, action, summary } = marketOverview(report)
  const model = report.analysis
  return h('section', { class: 'analysis-overview', 'aria-labelledby': 'analysis-overview-title' }, [
    h('div', { class: 'analysis-overview-heading' }, [
      h('h3', { id: 'analysis-overview-title' }, 'Market summary'),
      h('span', { class: ['analysis-recommendation', action === 'review_longs' && 'analysis-candidate'],
        'aria-label': 'Overall recommendation: ' + recommendations[action] }, recommendations[action]),
    ]),
    h('p', summary),
    h('p', { class: 'analysis-breadth' }, breadth(counts)),
    model?.error_code === API_LIMIT_REACHED ? h('p', { role: 'alert' }, apiErrorText(model.error_code)) :
      model?.status === 'ready' ? null : h('small', { class: 'analysis-model-status' }, model?.status === 'pending'
      ? 'Preparing market overview and chart decisions…' : model?.status === 'partial' ? 'Some chart assessments are unavailable.' : 'Generated summary unavailable.'),
  ])
}

function smaPosition(daily) {
  if (daily?.close == null || daily.sma50 == null || daily.sma200 == null) return '—'
  const { close, sma50, sma200 } = daily
  if (close > Math.max(sma50, sma200)) return 'Above both'
  if (close < Math.min(sma50, sma200)) return 'Below both'
  return close === sma50 || close === sma200 ? 'At an SMA' : 'Between'
}

function tickerParagraph(row, pending, request) {
  const summary = row.summary || request?.summary
  if (summary) return h('p', { class: 'analysis-ticker-summary' }, summary)
  if (request?.pending || (pending && row.preview?.length)) {
    return h('p', { class: 'analysis-model-status', role: 'status' },
      request?.pending ? 'Generating ticker summary…' : 'Preparing market analysis…')
  }
  const facts = []
  const position = smaPosition(row.daily_evidence)
  if (position !== '—') facts.push('The last completed daily close was ' + ({
    'Above both': 'above both daily averages', 'Below both': 'below both daily averages',
    Between: 'between the daily averages', 'At an SMA': 'at a daily average',
  })[position] + ' (50 and 200 days).')
  const relative = row.relative_to_market_pct ?? row.relative_pct
  if (relative != null) facts.push('Its 13-week relative strength versus SPY was ' + pct(relative) + '.')
  return h('div', { class: 'analysis-ticker-summary' }, [
    request?.detail === API_LIMIT_REACHED ? h('p', { role: 'alert' }, apiErrorText(request.detail)) :
      h('small', { class: 'analysis-model-status' }, row.preview?.length ? 'Saved evidence · model summary unavailable' : 'No weekly chart at this cutoff'),
    facts.length ? h('p', facts.join(' ')) : null,
  ])
}

function structureDetails(setup) {
  const up = setup.side === 'long'
  const move = up ? 'breakout' : 'breakdown'
  const family = {
    initial: up ? 'Initial breakout' : 'Initial breakdown',
    continuation: up ? 'Stage 2 continuation' : 'Stage 4 continuation',
    unclassified: up ? 'Weekly breakout' : 'Weekly breakdown',
  }[setup.family]
  const status = {
    confirmed: 'Confirmed', retested: 'Retest held on close', failed: `Failed ${move}`,
    failed_probe: `Failed ${move} probe`, followup_unavailable: 'Daily follow-up unavailable',
  }[setup.status]
  const entry = { in_range: 'In range', extended: 'Extended', across_pivot: 'Back across pivot' }[setup.entry]
  const priceSide = (setup.distance_pct < 0) === up ? 'below' : 'above'
  const priceDistance = setup.distance_pct === 0 ? 'At pivot' : `${num(Math.abs(setup.distance_pct))}% ${priceSide}`
  const readings = [
    ['Setup', `${family} · ${status}`],
    ['Observed', setup.observed_on && formatDay(setup.observed_on)],
    ['Status as of', setup.status_on === setup.observed_on ? null : setup.status_on && formatDay(setup.status_on)],
    ['Daily follow-up', setup.followup_as_of && (setup.followup_complete ? formatDay(setup.followup_as_of) : `Through ${inlineDate(formatDay(setup.followup_as_of))} · newer close unavailable`)],
    ['Tracked pivot', '$' + num(setup.pivot)],
    ['Structural invalidation', '$' + num(setup.invalidation) + (setup.invalidation_basis === 'weekly_swing' ? ' · weekly swing' : ' · range edge')],
    ['Cutoff price vs pivot', entry && `${entry} · ${priceDistance}`],
    ['Distance to invalidation', setup.risk_per_share == null ? null : '$' + num(setup.risk_per_share) + ' per share'],
    ['Retest volume vs prior 4 days', setup.status === 'retested' && setup.retest_relative_volume != null ? num(setup.retest_relative_volume) + '×' : null],
  ]
  return h('dl', { 'aria-label': up ? 'Bullish setup evidence' : 'Bearish setup evidence' }, readings
    .filter(([, value]) => value != null).map(([label, value]) => h('div', [h('dt', label), h('dd', value)])))
}

function chartTicker(ticker, openChart) {
  return h('button', { type: 'button', class: 'analysis-chart-ticker', 'aria-label': `Open ${ticker} chart`,
    onClick: event => {
      event.preventDefault()
      event.stopPropagation()
      openChart(ticker)
    } }, [h('strong', ticker)])
}

function entry(row, rank, labels, capture, pending, openRows, mobile, summaryRequest, openBacktest, openChart) {
  const expanded = openRows.get(row.ticker) === true
  const chartTarget = 'analysis-detail-plot-' + row.ticker
  const missed = Object.entries(row.checks).filter(([, value]) => value !== true)
  const daily = row.daily_evidence
  const weekly = row.weekly_evidence
  const lastWeek = row.preview?.at(-1)?.time
  const relative = row.relative_to_market_pct ?? row.relative_pct
  const sessionMove = row.quote?.change_pct
  const volumeRatio = weekly?.volume_vs_prior_4_weeks
  const breakout = row.resistance == null ? null : '$' + num(row.resistance)
  const weeklyVolume = weekly?.bar_volume == null ? null : shareCount.format(weekly.bar_volume) + ' shares' +
    (volumeRatio == null ? '' : ' · ' + num(volumeRatio) + '× prior 4 weeks')
  const reason = row.chart_decision?.wait_reason
  const note = reason?.startsWith('tracked_') ? waitReasons[reason] : row.note || waitReasons[reason] || row.reason
  const metrics = [
    ['13w vs SPY', pct(relative), '13-week relative strength vs SPY', moveClass(relative)],
    ['Weekly vol. vs 4w', volumeRatio == null ? '—' : num(volumeRatio) + '×', 'Last completed week vs. the prior four-week volume average'],
    ['Breakout level', breakout ?? '—', 'Weekly breakout level'],
    ['Close vs 50/200D', smaPosition(daily), 'Last completed daily close vs. the 50-day and 200-day SMAs'],
  ]
  const detail = [
    ['Price as of', row.quote ? when(row.quote.as_of) : null],
    ['Breakout level', breakout],
    ['50-day SMA', daily?.sma50 == null ? 'Unavailable' : '$' + num(daily.sma50)],
    ['200-day SMA', daily?.sma200 == null ? 'Unavailable' : '$' + num(daily.sma200)],
    ['Daily studies through', daily?.close == null ? null : when(daily.as_of)],
    ['Weekly volume', weeklyVolume],
    ['13-week strength vs SPY', relative == null ? null : pct(relative)],
    ['Sector ETF', row.sector],
  ].filter(([, value]) => value != null)
  const chart = () => h(MarketAnalysisChart, { ticker: row.ticker, bars: row.preview, resistance: row.resistance,
    reviewedSrc: row.chart_decision?.image_style === chartImageStyle ? row.chart_decision.image_url : undefined, capture })
  const legend = () => row.preview?.length ? h('span', { class: 'analysis-chart-legend', 'aria-label': 'Daily averages at weekly closes' },
    smaOverlays.map(({ key, label, style }) => h('span', { key, ...studySwatch(style) },
      label + (row.preview.some(bar => bar[key] != null) ? '' : ' unavailable')))) : null
  return h('li', { key: row.ticker, class: 'analysis-stock', 'data-analysis-ticker': row.ticker }, [
    h('details', { open: openRows.has(row.ticker), 'data-expanded': expanded ? '' : undefined, onToggle: event => {
      const nativeOpen = event.currentTarget.open
      if (nativeOpen === openRows.has(row.ticker)) return
      if (nativeOpen) openRows.set(row.ticker, true)
      else openRows.delete(row.ticker)
    } }, [
      h('summary', { 'aria-expanded': expanded, onClick: event => toggleAnalysisRow(event, row.ticker, openRows) }, [
        h('div', { class: 'analysis-card-title' }, [
          h('span', { class: 'analysis-rank', 'aria-label': 'Rank ' + rank }, '#' + rank),
          chartTicker(row.ticker, openChart),
          row.sector ? h('span', { class: 'analysis-sector', title: 'Sector ETF' }, row.sector) : null,
        ]),
        h(Teleport, { to: '#' + CSS.escape(chartTarget), disabled: !expanded, defer: true }, [chart()]),
        h('dl', { class: 'analysis-row-metrics' }, metrics.map(([label, value, title, tone]) =>
          h('div', { title }, [h('dt', label), h('dd', { class: tone }, value)]))),
        h('div', { class: 'analysis-card-reading' }, [
          h('span', { class: ['analysis-recommendation', 'analysis-' + row.status] }, statuses[row.status]),
          h('span', { class: 'analysis-price', 'aria-label': row.quote ? price(row.quote) : 'Price unavailable' }, price(row.quote)),
          h('span', { class: 'analysis-session-change', title: 'Change since the previous regular close' }, [
            h('span', 'Session '), h('strong', { class: moveClass(sessionMove) }, pct(sessionMove)),
          ]),
        ]),
        h('span', { class: 'analysis-expand' }, controlIcon('chevron')),
      ]),
      h('div', { class: 'analysis-evidence' }, [
        h('div', { class: 'analysis-detail-lead' }, [
          h('div', { class: 'analysis-detail-chart' }, [
            h('div', { id: chartTarget, class: 'analysis-detail-plot' }),
            lastWeek ? h('small', { class: 'analysis-model-status' }, ['Weekly candles through ',
              h('time', { datetime: lastWeek }, inlineDate(formatDay(lastWeek)))]) : null,
            legend(),
          ]),
          mobile ? null : tickerParagraph(row, pending, summaryRequest),
        ]),
        h('div', { class: 'analysis-chart-decision' }, [h('strong', 'Chart decision'),
          h('span', choices[row.chart_decision?.choice] ?? (pending && !row.chart_decision ? 'Analyzing…' : 'Unavailable'))]),
        mobile ? tickerParagraph(row, pending, summaryRequest) : null,
        h('button', { type: 'button', onClick: () => openBacktest(row.ticker) }, 'Backtest this ticker'),
        note ? h('p', note) : null,
        ...Object.values(row.weekly_setups ?? {}).map(structureDetails),
        detail.length ? h('dl', detail.map(([label, value]) => h('div', [h('dt', label), h('dd', value)]))) : null,
        missed.length ? h('ul', missed.map(([key, value]) => h('li',
          labels[key] + (value == null ? ' · unavailable' : ' · unmet')))) : null,
      ]),
    ]),
  ])
}

export default {
  props: { open: Boolean, active: Boolean, mobile: Boolean, deskVoiceActive: Boolean,
    alertLink: Object, slide: Function, starred: { type: Array, default: () => [] } },
  emits: ['open', 'back', 'backtest', 'chart'],
  setup(props, { emit }) {
    let linkedReport = props.open ? props.alertLink : null
    let openingChart = false
    let latestState = readCachedReport()
    const state = ref(linkedReport ? null : latestState), error = ref(''), settingsError = ref(''), saving = ref(false), editing = ref(false)
    const reportCheckedAt = ref(Date.now())
    const edgeSwipe = useMobileEdgeSwipe(() => props.mobile && props.open && !editing.value ? 'analysis' : null, back)
    const alertOptions = ref(false), alertButton = ref(null)
    const alertSettings = useMarketAlerts(alertOptions)
    const summaryNotifications = useMarketAlerts(() => props.mobile && editing.value && !alertOptions.value, true)
    const openRows = ref(new Map())
    const summaryRequests = ref(new Map())
    const renderReportChat = useReportChat(state, () => props.deskVoiceActive)
    const widthKey = 'arbitrade.analysis.panelWidth'
    let drawer, preferredWidth = readReportSize(widthKey)
    function resizeDrawer(width) {
      preferredWidth = width
      drawer.style.setProperty('--analysis-preferred-width', width + 'px')
    }
    function widthGrip() {
      return h(ReportResizeHandle, { class: 'analysis-width-grip', axis: 'width',
        label: 'Resize Market Analysis width', controls: 'market-analysis-panel',
        target: grip => {
          drawer = grip.parentElement
          if (preferredWidth) resizeDrawer(preferredWidth)
          return drawer
        },
        bounds: () => [360, document.documentElement.clientWidth - 40],
        resize: resizeDrawer, commit: () => saveReportSize(widthKey, preferredWidth), onKeydown: reportKeydown,
      })
    }
    const requesting = ref(false), runError = ref('')
    const tickers = ref([]), tickerInput = ref(''), tickerField = ref(null), tickerError = ref('')
    const watchlistChoice = ref(''), watchlistStatus = ref('')
    const watchlistGroups = [
      { id: 'sector-etfs', label: 'Sector ETFs', symbols: roster.sectors.map(group => group.symbol) },
      ...roster.sectors.map(group => ({ id: group.symbol, label: group.label, symbols: group.stocks.map(stock => stock.symbol) })),
      { id: 'benchmarks', label: 'Benchmark ETFs', symbols: roster.benchmarks.map(item => item.symbol) },
    ]
    const times = ref([]), scheduleEnabled = ref(true)
    const settingsButton = ref(null), homeRunButton = ref(null)
    const settingsHeading = ref(null), reportHeading = ref(null), card = ref(null)
    let sequence = 0, timer, pendingTimer, renderer, timeId = 0
    let disposed = false
    const capture = (bars, resistance) => (renderer ??= createPreviewRenderer()).screenshot(bars, resistance)
    function pollSoon(body, delay = 3000) {
      clearTimeout(pendingTimer)
      if (linkedReport || !props.active || !body) return
      const scheduledPending = body.due && (!body.report ||
        Date.parse(body.report.slot) < Date.parse(body.due) || body.report.analysis?.status === 'pending')
      if (body.manual_status === 'running' || scheduledPending) {
        pendingTimer = setTimeout(load, delay)
      }
    }
    function revealTicker(ticker) {
      openRows.value.set(ticker, true)
      nextTick(() => document.querySelector(`[data-analysis-ticker="${CSS.escape(ticker)}"]`)?.scrollIntoView({ block: 'start' }))
    }
    function openTicker(ticker) {
      const { revision, report } = state.value
      linkedReport = { ticker, query: new URLSearchParams({ revision, slot: report.slot }) }
      emit('open')
    }
    function openChart(ticker) {
      openingChart = props.open
      emit('chart', ticker)
    }
    function showState(body, delay) {
      if (!linkedReport) {
        latestState = body
        cacheLatestReport(body)
      }
      const prior = state.value
      if (body.report && prior?.report && body.revision === prior.revision &&
          body.report.slot === prior.report.slot && body.report.generated_at === prior.report.generated_at) {
        // Keep rendered previews across polls while newly saved model fields arrive.
        for (const [index, row] of body.report.entries.entries()) {
          const old = prior.report.entries[index]
          if (old?.ticker === row.ticker) row.preview = old.preview
        }
      } else {
        openRows.value = new Map()
        summaryRequests.value = new Map()
        if (linkedReport && body.report?.entries.some(row => row.ticker === linkedReport.ticker)) {
          revealTicker(linkedReport.ticker)
        }
      }
      state.value = body
      error.value = ''
      if (body.manual_status === 'running') runError.value = ''
      pollSoon(body, delay)
    }
    async function requestTickerSummary(row, body, requests) {
      requests.set(row.ticker, { pending: true })
      try {
        const response = await fetch('/api/market-analysis/ticker-summary', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticker: row.ticker, revision: body.revision,
            slot: body.report.slot, generated_at: body.report.generated_at }),
        })
        const result = await response.json()
        if (!response.ok && result.detail !== API_LIMIT_REACHED) throw new Error()
        requests.set(row.ticker, result)
      } catch {
        requests.set(row.ticker, { summary: null })
      }
    }
    watch(() => [state.value, props.open, props.active, editing.value, ...openRows.value.entries()], () => {
      const body = state.value
      const analysis = body?.report?.analysis
      if (!props.open || !props.active || editing.value || !analysis || analysis.status === 'pending') return
      const requests = summaryRequests.value
      for (const row of body.report.entries) {
        if (openRows.value.get(row.ticker) && row.preview?.length && row.preview_closed_at &&
            !row.summary && !row.summary_status && !requests.has(row.ticker)) requestTickerSummary(row, body, requests)
      }
    })
    async function load() {
      if (disposed || !props.active || saving.value || requesting.value) return
      reportCheckedAt.value = Date.now()
      const version = ++sequence
      try {
        const endpoint = '/api/market-analysis' + (linkedReport ? '?' + linkedReport.query : '')
        const response = await fetch(endpoint, { cache: 'no-store' })
        if (!response.ok) throw new Error()
        const body = await response.json()
        if (version === sequence) showState(body)
      } catch {
        if (version === sequence) {
          error.value = 'Could not refresh market analysis.'
          pollSoon(state.value)
        }
      }
    }
    async function runNow() {
      if (requesting.value || state.value?.manual_status === 'running') return
      linkedReport = null
      const version = ++sequence
      requesting.value = true
      clearTimeout(pendingTimer)
      runError.value = ''
      try {
        const response = await fetch('/api/market-analysis/run', { method: 'POST' })
        if (!response.ok) throw new Error()
        const body = await response.json()
        if (version === sequence) showState(body, 800)
      } catch {
        if (version === sequence) runError.value = 'Could not start market analysis. Try again.'
      } finally {
        requesting.value = false
        if (version !== sequence || runError.value) load()
      }
    }
    watch(() => props.active, active => {
      clearInterval(timer)
      if (active) {
        load()
        timer = setInterval(load, 20000)
      } else {
        clearTimeout(pendingTimer)
        sequence++
      }
    }, { immediate: true })
    watch(() => props.open, async open => {
      if (open) {
        if (linkedReport?.ticker) revealTicker(linkedReport.ticker)
        if (linkedReport || error.value) load()
      } else {
        editing.value = false
        alertOptions.value = false
        if (linkedReport) {
          linkedReport = null
          state.value = latestState
          openRows.value = new Map()
          summaryRequests.value = new Map()
          load()
        }
      }
      await nextTick()
      if (open !== props.open) return
      if (open) (editing.value ? settingsHeading.value : reportHeading.value)?.focus({ preventScroll: true })
      else {
        const target = card.value || homeRunButton.value
        if (props.active && !openingChart) target?.focus({ preventScroll: true })
        openingChart = false
      }
    })
    onBeforeUnmount(() => {
      disposed = true
      clearInterval(timer)
      clearTimeout(pendingTimer)
      sequence++
      renderer?.remove()
    })
    function openSettings() {
      return props.slide(-1, showSettings)
    }
    function sortTimes() {
      times.value.sort((left, right) => (left.value || '24:00').localeCompare(right.value || '24:00'))
    }
    async function showSettings() {
      tickers.value = [...state.value.tickers]
      tickerInput.value = ''
      tickerError.value = ''
      watchlistChoice.value = ''
      watchlistStatus.value = ''
      times.value = state.value.times.map(value => ({ value, id: ++timeId }))
      sortTimes()
      scheduleEnabled.value = state.value.schedule_enabled !== false
      settingsError.value = ''
      editing.value = true
      if (props.mobile) {
        settingsButton.value?.closest('#desk')?.scrollTo({ top: 0 })
        window.scrollTo({ top: 0 })
      }
      await nextTick()
      settingsHeading.value?.focus({ preventScroll: true })
    }
    function closeSettings() {
      if (!linkedReport && !canOpenReport(state.value)) return emit('back')
      return props.slide(1, hideSettings)
    }
    async function hideSettings() {
      editing.value = false
      await nextTick()
      settingsButton.value?.focus()
    }
    function showAlertSettings(open) {
      return props.slide(open ? -1 : 1, async () => {
        alertOptions.value = open
        await nextTick()
        const target = open ? settingsHeading.value : alertButton.value
        target?.focus({ preventScroll: true })
      })
    }
    function back() {
      if (alertOptions.value) return showAlertSettings(false)
      if (editing.value) { closeSettings(); return }
      emit('back')
    }
    function reportKeydown(event) {
      if (event.key !== 'Escape' || saving.value) return
      event.preventDefault()
      back()
    }
    function addTickers() {
      const additions = tickerInput.value.trim().toUpperCase().split(/[\s,]+/).filter(Boolean)
      const selection = [...tickers.value, ...additions]
      const symbols = selection.map(entry => entry.split('/')[0])
      if (additions.some(entry => !/^[A-Z][A-Z0-9.-]{0,15}(\/[A-Z]+)?$/.test(entry))) {
        tickerError.value = 'Enter a ticker like AAPL or a pair like TGT/XLP.'
      } else if (new Set(symbols).size !== symbols.length) {
        tickerError.value = 'Each ticker can appear only once.'
      } else if (selection.length > 50) {
        tickerError.value = 'Include up to 50 tickers.'
      } else {
        tickers.value = selection
        tickerInput.value = ''
        tickerError.value = ''
        return true
      }
      return false
    }
    function removeTicker(ticker) {
      tickers.value = tickers.value.filter(entry => entry !== ticker)
      tickerError.value = ''
      watchlistStatus.value = ''
      tickerField.value?.focus()
    }
    function starredTickers() {
      return props.starred.filter(symbol => /^[A-Z][A-Z0-9.-]{0,15}$/.test(symbol))
    }
    function addWatchlistGroup() {
      const id = watchlistChoice.value
      const group = id === 'starred' ? { label: 'Starred', symbols: starredTickers() }
        : watchlistGroups.find(item => item.id === id)
      if (!group) return
      const seen = new Set(tickers.value.map(entry => entry.split('/')[0]))
      const additions = [...new Set(group.symbols)].filter(symbol => !seen.has(symbol))
      if (tickers.value.length + additions.length > 50) {
        watchlistStatus.value = 'This group would exceed 50 tickers. Remove some tickers and try again.'
        return
      }
      tickers.value.push(...additions)
      watchlistStatus.value = additions.length
        ? `Added ${additions.length} ${additions.length === 1 ? 'ticker' : 'tickers'} from ${group.label}.`
        : `All available tickers from ${group.label} are already included.`
      tickerError.value = ''
    }
    async function save(event) {
      event.preventDefault()
      if (saving.value) return
      if (!addTickers() || !tickers.value.length) {
        tickerError.value ||= 'Include at least one ticker.'
        tickerField.value?.focus()
        return
      }
      const runTimes = times.value.map(time => time.value)
      if (new Set(runTimes).size !== runTimes.length) {
        settingsError.value = 'Use a different time for each run.'
        return
      }
      saving.value = true
      sequence++
      clearTimeout(pendingTimer)
      settingsError.value = ''
      try {
        const response = await fetch('/api/market-analysis/settings', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tickers: tickers.value, times: runTimes, schedule_enabled: scheduleEnabled.value }),
        })
        if (!response.ok) {
          throw new Error(response.status === 422 ? 'Enter 1–50 distinct tickers with valid sector ETFs.' : 'Could not save settings.')
        }
        linkedReport = null
        showState(await response.json(), 800)
        runError.value = ''
        closeSettings()
      } catch (failure) {
        settingsError.value = failure.message
      } finally {
        saving.value = false
      }
    }
    function settings() {
      const hasStarred = starredTickers().length > 0
      const sortedTickers = tickers.value.toSorted((left, right) =>
        left.split('/')[0].localeCompare(right.split('/')[0], 'en-US'))
      return h('form', { id: 'analysis-settings', class: 'analysis-settings', onSubmit: save, 'aria-labelledby': 'market-analysis-title' }, [
        h('div', { class: 'analysis-settings-body' }, [
          h('div', { class: 'analysis-settings-card' }, [
            h('fieldset', { disabled: saving.value }, [
              h('label', { for: 'analysis-ticker-input' }, 'Tickers to include'),
              h('div', { class: 'analysis-ticker-editor', onClick: event => {
                if (event.target === event.currentTarget) tickerField.value?.focus()
              } }, [
                ...sortedTickers.map(ticker => h('span', { key: ticker, class: 'analysis-ticker-pill' }, [
                  h('span', ticker),
                  h('button', { type: 'button', 'aria-label': `Remove ${ticker}`,
                    onClick: () => removeTicker(ticker) }, controlIcon('cancel')),
                ])),
                h('input', { id: 'analysis-ticker-input', ref: tickerField, type: 'text', value: tickerInput.value,
                  maxlength: 1200, spellcheck: false, autocomplete: 'off',
                  autocapitalize: 'characters', enterkeyhint: 'enter', 'aria-invalid': tickerError.value ? 'true' : undefined,
                  'aria-describedby': tickerError.value ? 'analysis-ticker-help analysis-ticker-error' : 'analysis-ticker-help',
                  onInput: event => { tickerInput.value = event.target.value; tickerError.value = '' },
                  onKeydown: event => {
                    if (event.key !== 'Enter' || event.isComposing) return
                    event.preventDefault()
                    addTickers()
                  },
                }),
              ]),
              h('small', { id: 'analysis-ticker-help' }, 'Type a ticker and press Enter. Use TGT/XLP to choose a sector ETF.'),
              tickerError.value ? h('p', { id: 'analysis-ticker-error', role: 'alert' }, tickerError.value) : null,
            ]),
            h('fieldset', { class: 'analysis-watchlist-settings', disabled: saving.value }, [
              h('label', { for: 'analysis-watchlist-group' }, 'Add from watchlist'),
              h('div', { class: 'analysis-watchlist-picker' }, [
                h('select', { id: 'analysis-watchlist-group', value: watchlistChoice.value,
                  onChange: event => {
                    watchlistChoice.value = event.target.value
                    watchlistStatus.value = ''
                  } }, [
                  h('option', { value: '' }, 'Choose a group'),
                  h('option', { value: 'starred', disabled: !hasStarred }, hasStarred ? 'Starred' : 'Starred (no eligible tickers)'),
                  ...watchlistGroups.map(group => h('option', { key: group.id, value: group.id }, group.label)),
                ]),
                h('button', { type: 'button', onClick: addWatchlistGroup,
                  disabled: !watchlistChoice.value || (watchlistChoice.value === 'starred' && !hasStarred) }, 'Add group'),
              ]),
              h('small', { role: 'status', class: !watchlistStatus.value && 'sr-only' }, watchlistStatus.value),
            ]),
          ]),
          h('div', { class: 'analysis-settings-card analysis-schedule' }, [
            h('fieldset', { disabled: saving.value, 'aria-labelledby': 'analysis-daily-label' }, [
              h('div', { class: 'analysis-schedule-heading' }, [
                h('label', { id: 'analysis-daily-label', for: 'analysis-daily-switch' }, 'Daily run times'),
                h('button', { id: 'analysis-daily-switch', type: 'button', role: 'switch', class: 'analysis-schedule-switch',
                  'aria-checked': scheduleEnabled.value ? 'true' : 'false', 'aria-labelledby': 'analysis-daily-label',
                  onClick: () => { scheduleEnabled.value = !scheduleEnabled.value } }),
                h('button', { type: 'button', class: 'analysis-add-time',
                  onClick: () => times.value.push({ value: '', id: ++timeId }) }, 'Add time'),
              ]),
              h('div', { class: 'analysis-run-times' }, times.value.map((time, index) => h('div', { key: time.id, class: 'analysis-run-time' }, [
                h('input', { type: 'time', value: time.value, required: true, 'aria-label': 'Run time ' + (index + 1),
                  onInput: event => { time.value = event.target.value }, onBlur: sortTimes }),
                h('button', { type: 'button', class: 'analysis-icon', 'aria-label': 'Remove run time ' + (index + 1),
                  disabled: times.value.length === 1, onClick: () => times.value.splice(index, 1) }, controlIcon('cancel')),
              ]))),
            ]),
          ]),
          props.mobile ? summaryNotifications() : null,
        ]),
        h('footer', { class: 'analysis-settings-footer' }, [
          settingsError.value ? h('p', { role: 'alert' }, settingsError.value) : null,
          h('div', { class: 'analysis-settings-controls' }, [
            h('button', { type: 'button', ref: alertButton, disabled: saving.value,
              onClick: () => showAlertSettings(true) }, 'Strong setup alerts'),
            h('div', { class: 'analysis-settings-actions' }, [
              h('button', { type: 'button', onClick: closeSettings, disabled: saving.value }, 'Cancel'),
              h('button', { class: 'primary', disabled: saving.value }, saving.value ? 'Saving…' : 'Save'),
            ]),
          ]),
        ]),
      ])
    }
    return () => {
      const report = state.value?.report
      const emptyReport = state.value?.schedule_enabled === false ? 'Daily runs are off.' : 'Preparing report…'
      const runStatus = state.value?.manual_status
      const running = requesting.value || runStatus === 'running'
      const failure = runError.value || (runStatus === 'failed' ? 'Market analysis failed. Try again.' : '')
      const paused = state.value?.schedule_enabled === false
      function runControls(home = false) {
        return h('footer', { class: ['analysis-run', home && 'analysis-run-home'] }, [
          h('p', { role: 'status' }, running ? 'Running fresh market analysis…'
            : runStatus === 'ready' && report?.trigger === 'manual' && !failure &&
              report.analysis?.error_code !== API_LIMIT_REACHED ? 'Market analysis updated.' : ''),
          !running && failure ? h('p', { role: 'alert' }, failure) : null,
          h('button', { type: 'button', ref: home ? homeRunButton : undefined,
            class: 'primary', disabled: !state.value || running, onClick: runNow }, 'Run fresh analysis'),
        ])
      }
      function previewCard() {
        const openable = canOpenReport(state.value, reportCheckedAt.value)
        const recent = openable ? report : null
        const preview = recent && marketOverview(recent)
        const highlights = recent ? previewSetups(recent) : []
        const stamp = recent?.generated_at || recent?.slot
        const description = [preview && 'market-preview-recommendation', 'market-preview-summary',
          stamp && 'market-preview-date'].filter(Boolean).join(' ')
        return h('div', { class: 'market-analysis-card',
          'data-opening-pending': props.active && !state.value && !error.value || undefined }, [
          h(openable ? 'button' : 'div', { class: 'market-preview-open', ...(openable ? {
            ref: card, type: 'button', 'aria-labelledby': 'market-preview-title', 'aria-describedby': description,
            'aria-controls': 'market-analysis-view', onClick: () => {
              reportCheckedAt.value = Date.now()
              if (canOpenReport(state.value, reportCheckedAt.value)) emit('open')
            },
          } : {}) }, [
            h('span', { class: 'market-preview-heading' }, [
              h('span', { class: 'market-preview-label' }, [
                h('span', { id: 'market-preview-title' }, 'Market analysis'),
                stamp ? h('time', { class: 'ai-briefing-date', id: 'market-preview-date', datetime: stamp },
                  'As of ' + inlineDate(when(stamp))) : null,
              ]),
              openable ? h('span', { class: 'market-preview-arrow' }, controlIcon('forward')) : null,
            ]),
            preview ? h('span', { class: 'market-preview-recommendation', id: 'market-preview-recommendation' }, recommendations[preview.action]) : null,
            h('span', { class: 'market-preview-summary', id: 'market-preview-summary' }, preview?.summary ||
              (error.value ? 'Report unavailable' : state.value ? emptyReport : 'Loading report…')),
          ]),
          recent?.analysis?.error_code === API_LIMIT_REACHED
            ? h('p', { role: 'alert', class: 'market-preview-summary', style: { margin: '0 12px 10px' } },
              apiErrorText(recent.analysis.error_code)) : null,
          highlights.length ? h('ul', { class: 'market-preview-setups', role: 'list', 'aria-label': 'Market setups and alerts' },
            highlights.map(item => h('li', { key: `${item.ticker}/${item.side}` }, [
              item.alert ? h('span', 'Alert · ') : null,
              chartTicker(item.ticker, openChart),
              h('button', { type: 'button', class: 'market-preview-setup', 'aria-controls': 'market-analysis-view',
                'aria-label': `${item.alert ? 'Alert · ' : ''}${item.ticker} · ${item.label}`,
                onClick: () => openTicker(item.ticker) }, ' · ' + item.label),
            ]))) : null,
          paused ? runControls(true) : null,
        ])
      }
      function reportPanel() {
        return h('section', {
          id: 'market-analysis-panel', class: 'market-analysis-page',
          'aria-labelledby': editing.value ? undefined : 'market-analysis-title',
          'aria-label': editing.value ? 'Market Analysis' : undefined,
          onKeydown: props.mobile ? undefined : reportKeydown,
          ...(props.mobile && !editing.value ? edgeSwipe : {}),
        }, [
          h('header', { class: 'analysis-header' }, [
            h('button', { type: 'button', class: 'analysis-icon',
              'aria-label': alertOptions.value ? 'Back to settings' : editing.value ? 'Back to report' : 'Back to AI',
              onClick: back, disabled: saving.value }, controlIcon('back')),
            h('div', [
              h('h2', { ref: editing.value ? settingsHeading : reportHeading, id: 'market-analysis-title', tabindex: -1 },
                alertOptions.value ? 'Strong setup alerts' : editing.value ? 'Settings' : 'Market Analysis'),
              report && !editing.value ? h('time', { datetime: report.generated_at || report.slot }, when(report.generated_at || report.slot)) : null,
            ]),
            h('button', { ref: settingsButton, type: 'button', class: 'analysis-icon', 'aria-label': 'Market analysis settings',
              'aria-expanded': editing.value, 'aria-controls': editing.value ? 'analysis-settings' : undefined,
              title: 'Market analysis settings', disabled: !state.value || saving.value || requesting.value,
              onClick: () => editing.value ? back() : openSettings() }, controlIcon('settings')),
          ]),
          editing.value ? alertOptions.value
            ? h('div', { id: 'analysis-settings', class: 'analysis-settings', 'aria-labelledby': 'market-analysis-title' }, [
              h('div', { class: 'analysis-settings-body' }, [alertSettings()]),
            ]) : settings() : [
            h('div', { class: 'analysis-scroll', tabindex: props.mobile ? undefined : 0,
              role: props.mobile ? undefined : 'region', 'aria-label': props.mobile ? undefined : 'Report content' }, [
              error.value ? h('p', { role: 'alert', class: 'analysis-message' }, [error.value, ' ', h('button', { onClick: load }, 'Refresh')]) : null,
              !report ? h('p', { role: 'status', class: 'analysis-message' }, state.value ? emptyReport : 'Loading market analysis…') :
                [overview(report), h('ol', { class: 'analysis-list', role: 'list', 'aria-label': 'Ranked tickers' },
                  report.entries.map((row, index) => entry(row, index + 1, state.value.labels, capture,
                    report.analysis?.status === 'pending', openRows.value, props.mobile, summaryRequests.value.get(row.ticker),
                    ticker => emit('backtest', { ticker, cutoff: report.slot }), openChart)))],
              runControls(),
            ]),
            report ? renderReportChat(report) : null,
          ],
        ])
      }
      return [props.open ? null : previewCard(), h(Teleport, { to: '#market-analysis-view', defer: true }, [
        h(Transition, { name: 'analysis-drawer', css: !props.mobile }, {
          default: () => props.open ? reportPanel() : null,
        }),
        props.open && !props.mobile ? widthGrip() : null,
      ])]
    }
  },
}
