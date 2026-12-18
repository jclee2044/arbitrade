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
import MarketAnalysisChart from './MarketAnalysisChart.js'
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
const reportCacheKey = 'arbitrade.analysis.latestReport.v6'
const reportLifetime = 24 * 60 * 60 * 1000
const initialTickerCount = 10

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
  const hasEntry = report.entries.some(row => row.investor
    ? row.investor.entry.choice === 'long' && row.investor.position?.source !== 'paper' : row.entry_in_range === true)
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

// A crossover can still be worth explaining while the current plan holds.
function trendHold(plan) {
  const position = plan?.position
  return ['weinstein-investor-v20', 'weinstein-investor-v21'].includes(plan?.version) && position?.action === 'hold' &&
    (!position.trader || position.trader.action === 'hold')
}

function previewSetups(report) {
  if (report.analysis?.status === 'pending') return []
  const setups = []
  const alerts = []
  for (const row of report.entries) {
    const decision = row.chart_decision
    const plan = row.investor
    if (plan?.position?.action === 'sell') {
      const position = plan.position
      alerts.push({ ticker: row.ticker, side: 'long', label: position.source === 'paper' ? 'Sell · paper stop' : 'Example exit',
        day: position.breached_on, priority: -1 })
      continue
    }
    if (trendHold(plan) && (plan.position.trader?.fresh.length || plan.position.close_signal)) continue
    if (plan?.position?.trader?.fresh.length) {
      const trader = plan.position.trader
      alerts.push({ ticker: row.ticker, side: 'long', label: trader.action === 'reduce' ? 'Trim ½' :
        trader.action === 'restore' ? 'Buy back' : trader.action === 'exit' ? 'Trader exit' : 'Risk review', day: trader.as_of, priority: -1 })
      continue
    }
    if (plan?.position?.close_signal) {
      alerts.push({ ticker: row.ticker, side: 'long', label: 'SMA alert',
        day: plan.position.close_signal.date, priority: -1 })
      continue
    }
    if (plan?.position?.source === 'paper') continue
    if (plan?.entry.developing && plan.entry.choice === 'wait') {
      if (setups.length < 3) setups.push({ ticker: row.ticker, side: 'long', label: 'Watch $' + num(plan.entry.developing.pivot) })
      continue
    }
    if (plan?.entry.structure?.eligible === false) continue
    if (plan?.entry.setup === 'daily' && plan.entry.choice === 'long') {
      if (setups.length < 3) setups.push({ ticker: row.ticker, side: 'long', label: plan.entry.setup_label || 'daily breakout' })
      continue
    }
    for (const setup of Object.values(row.weekly_setups ?? {})) {
      if (setup.side !== 'long' || setup.followup_complete !== true || setup.volume_confirmed !== true) continue
      const { side, status } = setup
      const move = 'breakout'
      const inRange = setup.entry === 'in_range' && (status === 'confirmed' || status === 'retested')
      const checked = decision?.status === 'valid' && decision.choice === side &&
        ((row.status === 'candidate' && row.entry_in_range === true) ||
          (status === 'retested' && decision.entry_reading?.side === 'long'))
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
  const exits = report.entries.filter(row => row.investor?.position?.action === 'sell')
  const traderAlerts = report.entries.filter(row => row.investor?.position?.trader?.fresh.length && !trendHold(row.investor))
  const crosses = report.entries.filter(row => row.investor?.position?.close_signal && !trendHold(row.investor) && !traderAlerts.includes(row))
  const managing = report.entries.some(row => row.investor?.position)
  return h('section', { class: 'analysis-overview', 'aria-labelledby': 'analysis-overview-title' }, [
    h('div', { class: 'analysis-overview-heading' }, [
      h('h3', { id: 'analysis-overview-title' }, 'Market summary'),
      h('span', { class: ['analysis-recommendation', action === 'review_longs' && 'analysis-candidate'],
        'aria-label': 'Overall recommendation: ' + recommendations[action] },
        (managing ? 'New entries · ' : '') + recommendations[action]),
    ]),
    ...exits.map(row => h('p', { class: 'investor-exit' }, [
      h('strong', row.ticker + (row.investor.position.source === 'paper' ? ' · Paper sell' : ' · Example sell')),
      ' · $' + num(row.investor.position.stop) + ' stop reached on ' + row.investor.position.breached_on,
    ])),
    ...traderAlerts.map(row => h('p', { class: row.investor.position.trader.action === 'restore' ? 'analysis-up' : 'investor-exit' }, [
      h('strong', row.ticker + (row.investor.position.source === 'paper' ? ' · Paper long' : ' · Simulated long')),
      ' · ' + row.investor.position.trader.summary,
    ])),
    ...crosses.map(row => {
      const { kind, fast, slow, date, close, average } = row.investor.position.close_signal
      return h('p', { class: 'investor-exit' }, [
        h('strong', row.ticker + (row.investor.position.source === 'paper' ? ' · Paper SMA alert' : ' · Sim SMA alert')),
        kind === 'price'
          ? ' · Close $' + num(close) + ' crossed below SMA 20 ($' + num(average) + ') on ' + date
          : ' · SMA ' + fast + ' crossed below SMA ' + slow + ' on ' + date,
        ' · Trader exit warning. Stop plan still holds at $' + num(row.investor.position.stop) + '.',
      ])
    }),
    h('p', summary),
    h('p', { class: 'analysis-breadth' }, breadth(counts)),
    report.long_regime && h('div', { class: 'analysis-long-watch' }, [
      h('strong', 'Long watchlist · '), {
        bullish: 'Breakouts and quiet retests first',
        neutral: 'Aligned trends near resistance first',
        defensive: 'Resilient leaders first',
        unknown: 'Market trend unavailable',
      }[report.long_regime],
    ]),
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
  const summary = row.investor?.position?.trader ? row.investor.summary : row.summary || request?.summary
  if (summary) return h('p', { class: 'analysis-ticker-summary' }, summary)
  if (row.entry_brief) return h('div', { class: 'analysis-ticker-summary' }, [
    h('p', row.entry_brief), request?.detail === API_LIMIT_REACHED ? h('small', { role: 'alert' }, apiErrorText(request.detail)) : null,
  ])
  if (request?.pending || (pending && row.preview?.length)) {
    return h('p', { class: 'analysis-model-status', role: 'status' },
      request?.pending ? 'Generating ticker summary…' : 'Preparing market analysis…')
  }
  const facts = []
  if (row.chart_decision?.entry_reading?.reason) facts.push(row.chart_decision.entry_reading.reason)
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

const DecisionEvidence = {
  props: { id: String, labels: Object },
  setup(props) {
    const open = ref(false), raw = ref(false), record = ref(null), error = ref(false)
    async function toggle() {
      open.value = !open.value
      if (!open.value || record.value) return
      error.value = false
      try {
        const response = await fetch('/api/decisions/' + encodeURIComponent(props.id))
        if (!response.ok) throw new Error()
        record.value = await response.json()
      } catch { error.value = true }
    }
    return () => {
      const result = record.value
      const evidence = result?.market_evidence
      const reading = evidence?.entry_reading
      const checks = evidence?.weekly_screen?.checks
      return h('div', { class: 'analysis-decision-record' }, [
        h('button', { type: 'button', 'aria-expanded': open.value, onClick: toggle }, 'Decision evidence'),
        open.value && (result ? h('div', [
          h('dl', [
            result.model_call_kind === 'entry_rules' ? ['Decision source', 'Entry rules'] :
              ['Agent choice', choices[result.answer?.choice] ?? 'Unavailable'],
            ['Final decision', choices[result.choice] ?? 'Unavailable'],
            ['Measured setup', choices[reading?.side]], ['Report cutoff', evidence?.cutoff && when(evidence.cutoff)],
          ].filter(([, value]) => value).map(([name, value]) => h('div', [h('dt', name), h('dd', value)]))),
          result.model_agrees === false && h('p', 'The chart model disagreed. The final entry follows the measured investor rules.'),
          reading?.reason && h('p', reading.reason),
          result.wait_reason && h('p', h('strong', waitReasons[result.wait_reason] ?? result.wait_reason)),
          checks && h('div', [h('strong', 'Weekly breakout checks'), h('ul',
            Object.entries(checks).map(([key, value]) => h('li', [props.labels[key] ?? key, ' · ',
              h('b', value == null ? 'Unavailable' : value ? 'Met' : 'Unmet')])))]),
          evidence && h('button', { type: 'button', 'aria-expanded': raw.value, onClick: () => { raw.value = !raw.value } },
            raw.value ? 'Hide saved inputs' : 'View saved inputs'),
          raw.value && h('pre', { tabindex: 0, 'aria-label': 'Saved decision inputs' }, JSON.stringify({
            market_evidence: evidence, chart_readings: result.chart_readings,
          }, null, 2)),
        ]) : h('small', { role: 'status' }, error.value ? 'Decision record unavailable' : 'Loading decision record…')),
      ])
    }
  },
}

function entry(row, labels, imagesExpired, pending, openRows, mobile, summaryRequest, openBacktest, openChart) {
  const expanded = openRows.get(row.ticker) === true
  const chartTarget = 'analysis-detail-plot-' + row.ticker
  const missed = Object.entries(row.checks).filter(([, value]) => value !== true)
  const daily = row.daily_evidence
  const weekly = row.weekly_evidence
  const relative = row.relative_to_market_pct ?? row.relative_pct
  const sessionMove = row.quote?.change_pct
  const volumeRatio = weekly?.volume_vs_prior_4_weeks
  const breakout = row.resistance == null ? null : '$' + num(row.resistance)
  const weeklyVolume = weekly?.bar_volume == null ? null : shareCount.format(weekly.bar_volume) + ' shares' +
    (volumeRatio == null ? '' : ' · ' + num(volumeRatio) + '× prior 4 weeks')
  const reason = row.chart_decision?.wait_reason
  const plan = row.investor
  const position = plan?.position
  const trader = position?.trader
  const holding = trendHold(plan)
  const base = plan?.entry.developing
  const traderLabel = trader && ({ reduce: 'Trim ½', restore: 'Buy back', exit: 'Exit', review: 'Review', closed: 'Out',
    hold: trader.remaining === 0.5 ? 'Hold ½' : 'Hold' })[trader.action]
  const crossed = trader?.fresh.length || position?.close_signal
  const buyingBack = trader?.action === 'restore'
  const exitSignal = !holding && crossed && !buyingBack
  const activeLabel = position?.source === 'paper' && ['hold', 'closed'].includes(trader?.action)
    ? (holding && trader.remaining === 1 ? 'Hold' : 'review') : traderLabel
  const positionLabel = position && (position.source === 'paper' ? 'Paper ' : 'Sim ') +
    (activeLabel || (exitSignal ? 'alert' : holding ? 'Hold' : position.action))
  const grade = plan?.entry.grade
  const entryLabel = plan && (plan.entry.choice === 'long' ? (grade === 'qualified' ? 'Long*' : 'Long') : plan.entry.watch ? 'Watch' : 'Wait')
  const newWatch = (base || plan?.entry.early_watch) && trader?.action === 'closed'
  const primary = position && (position.source === 'paper' || position.action === 'sell' || crossed ||
    (plan.entry.choice !== 'long' && !newWatch))
  const label = primary ? positionLabel : entryLabel
  const exceptional = !primary && grade === 'exceptional'
  const description = trader && primary ? trader.summary : exitSignal ? label + ' · Trader SMA exit warning. Stop plan still holds at $' + num(position.stop)
    : exceptional ? 'Exceptional Long' : label === 'Long*' ? (plan.entry.caveat || 'Long with a volume caveat')
    : label === 'Watch' ? (base?.reason || 'Wait for confirmation') : null
  const note = reason?.startsWith('tracked_') ? waitReasons[reason] : row.note || waitReasons[reason] || row.reason
  const metrics = [
    ['13w vs SPY', pct(relative), '13-week relative strength vs SPY', moveClass(relative)],
    ['Weekly vol. vs 4w', volumeRatio == null ? '—' : num(volumeRatio) + '×', 'Last completed week vs. the prior four-week volume average'],
    [base ? 'Watch level' : 'Breakout level', base ? '$' + num(base.pivot) : breakout ?? '—',
      base ? 'Resistance observed ' + base.observed_on : 'Weekly breakout level'],
    ['Close vs 50/200D', smaPosition(daily), 'Last completed daily close vs. the 50-day and 200-day SMAs'],
  ]
  const detail = [
    ['Investor rules through', plan?.as_of],
    ['Weekly screen', plan && statuses[row.status]],
    ['Watch level', base && '$' + num(base.pivot) + ' · ' + base.observed_on],
    ['Trend at last close', trader?.trend],
    ['Candle structure', trader?.structure?.event],
    ['Modeled shares left', trader?.rule === 'hybrid' && trader.fills.length ? num(100 * trader.remaining) + '% of original' : null],
    ['Older resistance', plan?.entry.older_resistance && '$' + num(plan.entry.older_resistance.pivot) + ' · ' + plan.entry.older_resistance.high_on],
    ['60-session high', plan?.daily && '$' + num(plan.daily.pivot)],
    ['Day vs prior week’s daily mean', plan?.daily && num(plan.daily.multiple) + '×'],
    ['Initial risk at cutoff', plan?.entry.risk_pct == null ? null : num(plan.entry.risk_pct) + '%'],
    ['Stop based on', (position?.basis || plan?.entry.basis)?.replaceAll('_', ' ')],
    ['Investor stop', plan?.entry.investor_stop != null && plan.entry.investor_stop !== plan.entry.initial_stop
      ? '$' + num(plan.entry.investor_stop) : null],
    ['Price as of', row.quote ? when(row.quote.as_of) : null],
    ['Breakout level', breakout],
    ['50-day SMA', daily?.sma50 == null ? 'Unavailable' : '$' + num(daily.sma50)],
    ['200-day SMA', daily?.sma200 == null ? 'Unavailable' : '$' + num(daily.sma200)],
    ['Daily studies through', daily?.close == null ? null : when(daily.as_of)],
    ['Weekly volume', weeklyVolume],
    ['13-week strength vs SPY', relative == null ? null : pct(relative)],
    ['Sector ETF', row.sector],
    ['13-week strength vs sector', pct(row.relative_to_sector_pct)],
  ].filter(([, value]) => value != null)
  const chart = () => h(MarketAnalysisChart, { ticker: row.ticker, views: row.chart_views, expanded, expired: imagesExpired,
    key: row.chart_views?.['1d']?.url ?? row.chart_views?.['1w']?.url })
  return h('li', { key: row.ticker, class: ['analysis-stock', exceptional && 'analysis-exceptional'], 'data-analysis-ticker': row.ticker }, [
    h('details', { open: openRows.has(row.ticker), 'data-expanded': expanded ? '' : undefined, onToggle: event => {
      const nativeOpen = event.currentTarget.open
      if (nativeOpen === openRows.has(row.ticker)) return
      if (nativeOpen) openRows.set(row.ticker, true)
      else openRows.delete(row.ticker)
    } }, [
      h('summary', { 'aria-expanded': expanded, onClick: event => toggleAnalysisRow(event, row.ticker, openRows) }, [
        h('div', { class: 'analysis-card-title' }, [
          chartTicker(row.ticker, openChart),
          row.sector ? h('span', { class: 'analysis-sector', title: 'Sector ETF' }, row.sector) : null,
        ]),
        h(Teleport, { to: '#' + CSS.escape(chartTarget), disabled: !expanded, defer: true }, [chart()]),
        h('dl', { class: 'analysis-row-metrics' }, metrics.map(([label, value, title, tone]) =>
          h('div', { title }, [h('dt', label), h('dd', { class: tone }, value)]))),
        h('div', { class: 'analysis-card-reading' }, [
          h('span', { title: description, 'aria-label': description, class: ['analysis-recommendation', label ? (position?.action === 'sell' || exitSignal ? 'investor-exit' :
            buyingBack || (!primary && plan.entry.choice === 'long') ? 'analysis-candidate' : '') : 'analysis-' + row.status] }, label || statuses[row.status]),
          h('span', { class: 'analysis-price', 'aria-label': row.quote ? price(row.quote) : 'Price unavailable' }, price(row.quote)),
          h('span', { class: 'analysis-session-change', title: 'Change since the previous regular close' }, [
            h('span', 'Session '), h('strong', { class: moveClass(sessionMove) }, pct(sessionMove)),
          ]),
        ]),
      ]),
      h('div', { class: 'analysis-evidence' }, [
        h('div', { class: 'analysis-detail-lead' }, [
          h('div', { class: 'analysis-detail-chart' }, [
            h('div', { id: chartTarget, class: 'analysis-detail-plot' }),
          ]),
          mobile ? null : tickerParagraph(row, pending, summaryRequest),
        ]),
        plan && (position || plan.entry.choice === 'long' || plan.entry.risk_pct > 15) && h('div', { class: 'investor-plan' }, [
          h('strong', position ? (position.source === 'paper' ? 'Paper long' : 'Simulated long') + ' · ' +
            (trader ? (trader.rule === 'hybrid' ? 'Hybrid · ' : 'Trader · ') + traderLabel : exitSignal ? 'HOLD · SMA alert' : position.action.toUpperCase()) : plan.entry.choice === 'long' ? 'Entry plan' : 'Risk limit'),
          h('span', position ? position.entry_date + ' · $' + num(position.entry_price) :
            plan.entry.choice === 'long' ? '$' + num(plan.entry.pivot) + ' – $' + num(plan.entry.max_entry) : 'Maximum initial risk 15%'),
          h('strong', position?.action === 'review' ? 'Check history' : (trader ? 'Weekly stop $' : 'Stop $') + num(position?.stop ?? plan.entry.initial_stop)),
        ]),
        h('div', { class: 'analysis-chart-decision' }, [h('strong', plan ? (plan.entry.setup_label || (base ? 'Developing base' : 'New entry')) : 'Chart decision'),
          h('span', plan ? entryLabel : row.chart_decision?.choice === 'short' ? 'No long entry' :
            choices[row.chart_decision?.choice] ?? (pending && !row.chart_decision ? 'Analyzing…' : 'Unavailable'))]),
        position?.action === 'hold' && !trader && plan?.version === 'weinstein-investor-v21' &&
          h('p', { class: 'analysis-priority' }, 'Hybrid plan · Hold through unconfirmed dips. Trim half once on confirmed weakness. Keep the core under weekly and SMA 200 protection. A recovery can restore the funded portion.'),
        position?.action === 'hold' && !trader && plan?.version === 'weinstein-investor-v20' &&
          h('p', { class: 'analysis-priority' }, 'Trader plan · Hold through unconfirmed 20- or 50-day breaks. Both averages must fall over five sessions with price below SMA 20 and the broken line. The stop and SMA 200 safety exit still apply.'),
        position?.action === 'hold' && !trader && plan?.version === 'weinstein-investor-v19' &&
          h('p', { class: 'analysis-priority' }, 'Trader plan · Trim half after a close crosses below SMA 20. Exit the balance on a break of SMA 50 or 200. The protective stop stays active.'),
        !crossed && row.long_priority && row.long_priority !== plan?.entry.reason && h('p', { class: 'analysis-priority' }, [
          h('strong', 'Setup · '), row.long_priority,
        ]),
        mobile ? tickerParagraph(row, pending, summaryRequest) : null,
        expanded && row.chart_decision?.id && h(DecisionEvidence, { key: row.chart_decision.id, id: row.chart_decision.id, labels }),
        h('button', { type: 'button', onClick: () => openBacktest(row.ticker) }, 'Backtest this ticker'),
        note && !plan ? h('p', note) : null,
        plan?.entry.setup === 'daily' && h('p', 'Weekly check · ' + plan.weekly.reason),
        row.weekly_setups?.long && structureDetails(row.weekly_setups.long),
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
    const imagesExpired = ref(false)
    watch(() => state.value?.report?.chartImageDeadline, (deadline, _, onCleanup) => {
      const remaining = deadline - Date.now()
      imagesExpired.value = remaining <= 0
      if (remaining > 0) {
        const timer = setTimeout(() => { imagesExpired.value = true }, remaining)
        onCleanup(() => clearTimeout(timer))
      }
    }, { immediate: true })
    const reportCheckedAt = ref(Date.now())
    const edgeSwipe = useMobileEdgeSwipe(() => props.mobile && props.open && !editing.value ? 'analysis' : null, back)
    const alertOptions = ref(false), alertButton = ref(null)
    const alertSettings = useMarketAlerts(alertOptions)
    const summaryNotifications = useMarketAlerts(() => props.mobile && editing.value && !alertOptions.value, true)
    const openRows = ref(new Map())
    const showAllTickers = ref(false)
    const rankedList = ref(null)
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
    const settingsButton = ref(null)
    const settingsHeading = ref(null), reportHeading = ref(null), card = ref(null)
    let sequence = 0, timer, pendingTimer, timeId = 0
    let disposed = false
    function pollSoon(body, delay) {
      clearTimeout(pendingTimer)
      if (linkedReport || !props.active || !body) return
      const scheduledPending = body.due && (!body.report ||
        Date.parse(body.report.slot) < Date.parse(body.due) || body.report.analysis?.status === 'pending')
      if (body.manual_status === 'running' || scheduledPending) {
        pendingTimer = setTimeout(load, delay ?? (body.manual_status === 'running' ? 1000 : 3000))
      }
    }
    async function showMoreTickers() {
      showAllTickers.value = true
      await nextTick()
      rankedList.value?.children[initialTickerCount]?.querySelector('summary')?.focus({ preventScroll: true })
    }
    function revealTicker(ticker, report) {
      const index = report?.entries.findIndex(row => row.ticker === ticker) ?? -1
      if (index < 0) return
      if (index >= initialTickerCount) showAllTickers.value = true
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
      if (body.report && Number.isFinite(body.chart_image_ttl)) {
        const deadline = Date.now() + Math.floor(body.chart_image_ttl * 1000)
        const previous = state.value?.report
        body.report.chartImageDeadline = previous?.slot === body.report.slot && previous.chartImageDeadline != null
          ? Math.min(previous.chartImageDeadline, deadline) : deadline
        delete body.chart_image_ttl
      }
      if (!linkedReport) {
        latestState = body
        cacheLatestReport(body)
      }
      const prior = state.value
      if (!body.report || !prior?.report || body.revision !== prior.revision ||
          body.report.slot !== prior.report.slot || body.report.generated_at !== prior.report.generated_at) {
        showAllTickers.value = false
        openRows.value = new Map()
        summaryRequests.value = new Map()
        if (linkedReport) revealTicker(linkedReport.ticker, body.report)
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
        if (linkedReport?.ticker) revealTicker(linkedReport.ticker, state.value?.report)
        if (linkedReport || error.value) load()
      } else {
        showAllTickers.value = false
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
        const target = card.value
        if (props.active && !openingChart) target?.focus({ preventScroll: true })
        openingChart = false
      }
    })
    onBeforeUnmount(() => {
      disposed = true
      clearInterval(timer)
      clearTimeout(pendingTimer)
      sequence++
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
      const report = (linkedReport || canOpenReport(state.value, reportCheckedAt.value)) ? state.value?.report : null
      const emptyReport = state.value?.schedule_enabled === false ? 'Daily runs are off. Use refresh to run an analysis.' : 'Preparing report…'
      const runStatus = state.value?.manual_status
      const running = requesting.value || runStatus === 'running'
      const progress = runStatus === 'running' ? state.value.manual_progress : null
      const percent = progress?.total > 0 ? Math.floor(100 * progress.completed / progress.total) : undefined
      const failure = runError.value || (runStatus === 'failed' ? 'Market analysis failed. Try again.' : '')
      function runStatusMessage() {
        const updated = runStatus === 'ready' && report?.trigger === 'manual' && report.analysis?.error_code !== API_LIMIT_REACHED
        const message = running ? 'Running fresh market analysis…' : failure || (updated ? 'Market analysis updated.' : '')
        if (!message) return null
        return h('div', { class: 'analysis-run' }, [
          h('p', { role: !running && failure ? 'alert' : 'status' }, message),
          running ? h('span', { class: 'sr-only', role: 'progressbar', 'aria-label': 'Market analysis progress',
            'aria-valuenow': percent, 'aria-valuetext': percent === undefined ? undefined :
              `${progress.completed} of ${progress.total} tasks complete` }) : null,
        ])
      }
      function previewCard() {
        const preview = report && marketOverview(report)
        const highlights = report ? previewSetups(report) : []
        const stamp = report?.generated_at || report?.slot
        const description = [preview && 'market-preview-recommendation', 'market-preview-summary',
          stamp && 'market-preview-date'].filter(Boolean).join(' ')
        return h('div', { class: 'market-analysis-card',
          'data-opening-pending': props.active && !state.value && !error.value || undefined }, [
          h('button', { class: 'market-preview-open',
            ref: card, type: 'button', 'aria-labelledby': 'market-preview-title', 'aria-describedby': description,
            'aria-controls': 'market-analysis-view', onClick: () => {
              reportCheckedAt.value = Date.now()
              emit('open')
            },
          }, [
            h('span', { class: 'market-preview-heading' }, [
              h('span', { class: 'market-preview-label' }, [
                h('span', { id: 'market-preview-title' }, 'Market analysis'),
                stamp ? h('time', { class: 'ai-briefing-date', id: 'market-preview-date', datetime: stamp },
                  'As of ' + inlineDate(when(stamp))) : null,
              ]),
              h('span', { class: 'market-preview-arrow' }, controlIcon('forward')),
            ]),
            preview ? h('span', { class: 'market-preview-recommendation', id: 'market-preview-recommendation' }, recommendations[preview.action]) : null,
            h('span', { class: 'market-preview-summary', id: 'market-preview-summary' }, preview?.summary ||
              (error.value ? 'Report unavailable' : state.value ? emptyReport : 'Loading report…')),
          ]),
          report?.analysis?.error_code === API_LIMIT_REACHED
            ? h('p', { role: 'alert', class: 'market-preview-summary', style: { margin: '0 12px 10px' } },
              apiErrorText(report.analysis.error_code)) : null,
          highlights.length ? h('ul', { class: 'market-preview-setups', role: 'list', 'aria-label': 'Market setups and alerts' },
            highlights.map(item => h('li', { key: `${item.ticker}/${item.side}` }, [
              item.alert ? h('span', 'Alert · ') : null,
              chartTicker(item.ticker, openChart),
              h('button', { type: 'button', class: 'market-preview-setup', 'aria-controls': 'market-analysis-view',
                'aria-label': `${item.alert ? 'Alert · ' : ''}${item.ticker} · ${item.label}`,
                onClick: () => openTicker(item.ticker) }, ' · ' + item.label),
            ]))) : null,
          running || failure ? runStatusMessage() : null,
        ])
      }
      function reportPanel() {
        const rows = report?.entries ?? []
        const visibleRows = showAllTickers.value ? rows : rows.slice(0, initialTickerCount)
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
            !editing.value ? h('button', { type: 'button', class: 'analysis-icon ai-refresh',
              title: 'Refresh market analysis', 'aria-label': 'Refresh market analysis', 'aria-busy': running,
              disabled: !state.value || running, onClick: runNow }, controlIcon('twinRefresh')) : null,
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
              runStatusMessage(),
              error.value ? h('p', { role: 'alert', class: 'analysis-message' }, [error.value, ' ', h('button', { onClick: load }, 'Refresh')]) : null,
              !report ? (running ? null : h('p', { role: 'status', class: 'analysis-message' }, state.value ? emptyReport : 'Loading market analysis…')) :
                [overview(report), h('ol', { ref: rankedList, id: 'analysis-ranked-tickers', class: 'analysis-list', role: 'list', 'aria-label': 'Ranked tickers' },
                  visibleRows.map(row => entry(row, state.value.labels, imagesExpired.value,
                    report.analysis?.status === 'pending', openRows.value, props.mobile, summaryRequests.value.get(row.ticker),
                    ticker => emit('backtest', { ticker, cutoff: report.slot }), openChart))),
                  visibleRows.length < rows.length ? h('button', { type: 'button', class: 'analysis-see-more',
                    'aria-controls': 'analysis-ranked-tickers', onClick: showMoreTickers }, 'See more') : null],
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
