import { h, onBeforeUnmount, ref, watch } from 'vue'

const format = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})
const when = stamp => format.format(new Date(stamp))
const num = value => value?.toFixed(2) ?? '—'
const pct = value => value == null ? '—' : (value > 0 ? '+' : '') + num(value) + '%'
const price = quote => quote ? '$' + num(quote.price) + ' · ' + pct(quote.change_pct) : 'Price unavailable'
const statuses = { candidate: 'Weekly breakout candidate', wait: 'Wait', incomplete: 'Incomplete evidence', unavailable: 'History unavailable' }
const storageKey = 'arbitrade.analysis.lastRead'
function readMarker() {
  try { return localStorage.getItem(storageKey) } catch { return null }
}

function entry(row, labels) {
  const missed = Object.entries(row.checks).filter(([, value]) => value !== true)
  return h('details', { key: row.ticker, class: 'analysis-stock' }, [
    h('summary', [h('strong', row.ticker), h('span', statuses[row.status]), h('small', price(row.quote))]),
    row.quote ? h('p', 'Price as of ' + when(row.quote.as_of)) : null,
    h('p', row.note || row.reason || (row.status === 'candidate' ? 'All nine weekly checks passed.' :
      missed.map(([key, value]) => labels[key] + (value == null ? ' · unavailable' : ' · unmet')).join('. '))),
    row.average != null ? h('dl', [
      ['Weekly close', '$' + num(row.close)], ['30-week SMA', '$' + num(row.average)],
      ['Breakout level', '$' + num(row.resistance)], ['Sector proxy', row.sector || 'Unassigned'],
      ['13-week strength vs SPY', pct(row.relative_pct)],
      ['Volume vs prior 4 weeks', row.volume_multiple == null ? 'Unavailable' : num(row.volume_multiple) + '×'],
    ].map(([label, value]) => h('div', [h('dt', label), h('dd', value)]))) : null,
  ])
}

export default {
  props: { open: Boolean, active: Boolean },
  emits: ['open', 'back'],
  setup(props, { emit }) {
    const state = ref(null), error = ref(''), saving = ref(false), editing = ref(false)
    const draft = ref(''), saved = ref(''), marker = ref(readMarker())
    let sequence = 0, timer, pendingTimer
    const key = () => state.value?.report && state.value.report.slot + '/' + state.value.revision
    function markRead() {
      if (!props.open || !props.active || !key()) return
      marker.value = key()
      try { localStorage.setItem(storageKey, marker.value) } catch { /* Keep the session marker. */ }
    }
    async function load() {
      if (!props.active || saving.value) return
      const version = ++sequence
      try {
        const response = await fetch('/api/market-analysis', { cache: 'no-store' })
        if (!response.ok) throw new Error()
        const body = await response.json()
        if (version === sequence) {
          clearTimeout(pendingTimer)
          if (props.open && body.report?.slot !== body.due) pendingTimer = setTimeout(load, 3000)
          state.value = body
          error.value = ''
          markRead()
        }
      } catch {
        if (version === sequence) error.value = 'Could not refresh market analysis.'
      }
    }
    watch(() => props.active, active => {
      clearInterval(timer)
      if (active) {
        load()
        timer = setInterval(load, 20000)
      } else { clearTimeout(pendingTimer); sequence++ }
    }, { immediate: true })
    watch(() => props.open, open => {
      if (open) { markRead(); load() }
      else { editing.value = false; saved.value = '' }
    })
    onBeforeUnmount(() => { clearInterval(timer); clearTimeout(pendingTimer); sequence++ })
    async function save(event) {
      event.preventDefault()
      const tickers = draft.value.trim().toUpperCase().split(/[\s,]+/).filter(Boolean)
      saving.value = true
      sequence++
      error.value = ''
      try {
        const response = await fetch('/api/market-analysis/tickers', {method: 'PUT', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({ tickers })})
        if (!response.ok) throw new Error(response.status === 422 ? 'Enter 1–50 distinct tickers with valid sector ETFs.' : 'Could not save tickers.')
        state.value = await response.json()
        editing.value = false
        saved.value = 'Ticker list saved.'
        markRead()
        if (!state.value.report) pendingTimer = setTimeout(load, 800)
      } catch (failure) { error.value = failure.message }
      finally { saving.value = false }
    }
    function settings() {
      if (!state.value) return null
      return h('section', {class:'analysis-settings'}, [
        h('button', {type:'button', 'aria-expanded':editing.value, onClick:() => {
          editing.value = !editing.value
          draft.value = state.value.tickers.join(', ')
          saved.value = ''
        }}, editing.value ? 'Close settings' : 'Edit tickers'),
        editing.value ? h('form', {onSubmit:save}, [
          h('label', ['Tickers to include', h('textarea', {value:draft.value, rows:3, maxlength:1200,
            onInput:e => { draft.value = e.target.value }})]),
          h('small', 'Separate tickers with commas. To choose a sector ETF, enter a pair such as TGT/XLP.'),
          h('button', {disabled:saving.value}, saving.value ? 'Saving…' : 'Save tickers'),
        ]) : h('small', state.value.tickers.join(', ')),
        saved.value ? h('small', {role:'status'}, saved.value) : null,
      ])
    }
    return () => {
      const s = state.value, report = s?.report
      if (!props.open) return h('button', {class:'market-analysis-link', 'aria-label':'Market analysis',
        onClick:() => emit('open')}, ['Market analysis', key() && marker.value !== key()
          ? h('small', {role:'status'}, 'New report') : null, h('span', {'aria-hidden':'true'}, '›')])
      return h('section', {class:'market-analysis-page', 'aria-label':'Market analysis'}, [
        h('button', {class:'analysis-back', onClick:() => emit('back')}, '‹ Watchlist'),
        h('h2', 'Market analysis'),
        h('p', {class:'analysis-schedule'}, 'Daily at 10 am, 1 pm and 4 pm ET'),
        settings(),
        error.value ? h('p', {role:'alert'}, [error.value, ' ', h('button', {onClick:load}, 'Refresh')]) : null,
        !report ? h('p', {role:'status'}, s ? 'Preparing the latest report for this ticker list…' : 'Loading market analysis…') :
          h('article', [
            h('h3', when(report.slot)),
            report.slot !== s.due ? h('p', {role:'status'}, 'Showing the previous report while the next update runs.') : null,
            h('p', 'Weekly market filter ' + (report.market == null ? 'unavailable' : report.market ? 'favorable for longs' : 'unmet for longs') + '.'),
            h('p', 'S&P 500 proxy · SPY · ' + price(report.quote)),
            report.quote ? h('small', 'Price as of ' + when(report.quote.as_of)) : null,
            h('p', 'Weekly signals through ' + report.week + '. ' +
              report.entries.filter(r => r.status === 'candidate').length + ' breakout candidates among ' + report.entries.length + ' tickers.'),
            report.entries.some(r => r.status === 'candidate') ? h('p', 'Review candidates in order of 13-week strength versus SPY. Check the latest price against the breakout range.') :
              h('p', 'Wait for a weekly breakout with market, sector and volume confirmation.'),
            ...report.entries.map(row => entry(row, s.labels)),
            h('small', report.source + ' · ' + report.rule_version + ' · Generated ' + when(report.generated_at)),
          ]),
        s ? h('small', 'Next scheduled report · ' + when(s.next)) : null,
      ])
    }
  },
}
