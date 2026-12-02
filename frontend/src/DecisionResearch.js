import { h, ref } from 'vue'
import { price } from './chart-data.js'

const MAX_TICKERS = 8
const messages = {
  recapture_readable_chart_png: 'Use a readable screenshot with visible ticker labels.',
  local_screenshot_reader_unavailable: 'Screenshot reading is unavailable. You can enter tickers below.',
  screenshot_read_timed_out: 'Screenshot reading timed out. Try a smaller capture or enter the tickers below.',
  missing_latest_close: 'Latest completed close unavailable',
  insufficient_contiguous_sessions: 'Fewer than 200 consecutive daily closes',
}
const pct = value => value == null ? 'Unavailable' : new Intl.NumberFormat('en-US', {
  style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2,
}).format(value / 100)

async function fetchResult(path, body) {
  const response = await fetch('/api/decisions/' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(messages[result.detail] || 'The request could not be completed. Check the input and try again.')
  return result
}

async function screenshotPng(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 12_000_000) {
    throw new Error('Choose a PNG, JPEG or WebP screenshot up to 12 MB.')
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    const scale = Math.min(1, 2400 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(64, Math.round(width * scale))
    canvas.height = Math.max(64, Math.round(height * scale))
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, Math.round(width * scale), Math.round(height * scale))
    const data = canvas.toDataURL('image/png')
    if (data.length > 8_000_000) throw new Error('Crop the screenshot around the ticker labels and try again.')
    return data
  } finally {
    URL.revokeObjectURL(url)
  }
}

function comparisonView(result) {
  const available = result.results.filter(row => row.status !== 'unavailable').length
  return h('div', [
    h('h4', result.leader ? 'Top daily entry signal · ' + result.leader : 'No qualifying daily entry in the available data'),
    h('p', { class: 'summary-meta' }, result.session + ' close · ' + result.source),
    available < result.results.length ? h('p', `Usable history for ${available} of ${result.results.length} tickers.`) : null,
    h('ul', result.results.map(row => h('li', { key: row.ticker }, [
      h('strong', (row.rank ? `#${row.rank} ` : '') + row.ticker),
      ' · ' + (row.status === 'entry' ? `${row.confirmations} of 3 entry rules passed` :
        row.status === 'wait' ? 'Wait · No new entry' : messages[row.reason]),
      row.rules ? h('details', [
        h('summary', 'Rule results'),
        h('p', `20/50 crossover: ${row.crossover || 'none'} · SMA spread ${pct(row.spread_pct)}`),
        h('p', `Close ${price(row.close)} · SMA 20 ${price(row.sma20)} · SMA 50 ${price(row.sma50)}`),
        h('p', `SMA 200 ${price(row.sma200)} · EMA 200 ${price(row.ema200)}`),
        h('ul', Object.values(row.rules).map(rule => h('li', rule.label + ' · ' +
          (rule.action === 'buy' ? 'Entry' : rule.reason === 'entry_filter_failed' ? 'Below or at the filter' : 'Wait')))),
      ]) : null,
    ]))),
    h('p', { class: 'summary-meta' }, 'Paper research. Ranks fresh entries by rule agreement, then by the 20/50 SMA spread.'),
  ])
}

function marketView(result) {
  const label = result.status[0].toUpperCase() + result.status.slice(1)
  return h('div', [
    h('h4', 'Benchmark market · ' + label),
    h('p', { class: 'summary-meta' }, result.session + ' close · ' + result.source),
    h('ul', result.benchmarks.map(row => h('li', { key: row.ticker }, row.label + ' · ' + pct(row.change_pct)))),
    h('p', result.guidance),
  ])
}

export default {
  setup() {
    const draft = ref(''), status = ref(''), comparisonError = ref(''), marketError = ref('')
    const reading = ref(false), comparing = ref(false), loadingMarket = ref(false)
    const comparison = ref(null), market = ref(null)

    async function readFile(event) {
      const file = event.currentTarget.files[0]
      if (!file) return
      draft.value = ''
      comparison.value = null
      comparisonError.value = ''
      status.value = ''
      reading.value = true
      try {
        const result = await fetchResult('screenshot-tickers', { image: await screenshotPng(file) })
        if (result.tickers.length) {
          draft.value = result.tickers.join(', ')
          status.value = result.tickers.length > MAX_TICKERS
            ? 'Review the suggested tickers and keep up to eight.'
            : 'Review the suggested tickers before comparing.'
        } else {
          status.value = 'No registered ticker labels were found. Enter tickers below.'
        }
      } catch (error) {
        comparisonError.value = error.message
      } finally {
        reading.value = false
        event.target.value = ''
      }
    }

    async function compare(event) {
      event.preventDefault()
      if (reading.value || comparing.value) return
      comparisonError.value = ''
      comparison.value = null
      const tickers = [...new Set(draft.value.toUpperCase().split(/[\s,]+/).filter(Boolean))]
      if (tickers.length < 2 || tickers.length > MAX_TICKERS) {
        comparisonError.value = 'Enter between two and eight distinct tickers.'
        return
      }
      comparing.value = true
      try {
        comparison.value = await fetchResult('compare', { tickers })
      } catch (error) {
        comparisonError.value = error.message
      } finally {
        comparing.value = false
      }
    }

    async function overview() {
      if (loadingMarket.value) return
      marketError.value = ''
      market.value = null
      loadingMarket.value = true
      try {
        market.value = await fetchResult('market-overview')
      } catch (error) {
        marketError.value = error.message
      } finally {
        loadingMarket.value = false
      }
    }

    return () => h('details', { class: 'decision-research' }, [
      h('summary', 'Compare tickers and market'),
      h('button', { type: 'button', class: 'primary', disabled: loadingMarket.value, onClick: overview },
        loadingMarket.value ? 'Checking market…' : 'Market overview'),
      marketError.value ? h('p', { role: 'alert' }, marketError.value) : null,
      market.value ? h('div', { role: 'status' }, [marketView(market.value)]) : null,
      h('form', { onSubmit: compare }, [
        h('label', ['Watchlist screenshot', h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp',
          disabled: reading.value || comparing.value, onChange: readFile })]),
        reading.value || status.value ? h('p', { role: 'status' }, reading.value ? 'Reading ticker labels…' : status.value) : null,
        h('label', ['Tickers to compare', h('input', { type: 'text', value: draft.value, maxlength: 512,
          placeholder: 'AAPL, MSFT', autocapitalize: 'characters', autocomplete: 'off', spellcheck: false,
          disabled: reading.value || comparing.value, onInput: event => {
            draft.value = event.target.value
            comparison.value = null
          } })]),
        h('button', { type: 'submit', class: 'primary', disabled: reading.value || comparing.value },
          comparing.value ? 'Comparing…' : 'Compare tickers'),
      ]),
      comparisonError.value ? h('p', { role: 'alert' }, comparisonError.value) : null,
      comparison.value ? h('div', { role: 'status' }, [comparisonView(comparison.value)]) : null,
    ])
  },
}
