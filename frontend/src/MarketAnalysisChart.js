import { h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CandlestickSeries, createChart, LineSeries, LineStyle } from 'lightweight-charts'
import { movingAverageStyle } from './chart-studies.js'

export const chartImageStyle = 'sma-strokes-v3'
export const smaOverlays = [
  { key: 'sma50', label: '50-day SMA', style: movingAverageStyle('sma', 50) },
  { key: 'sma200', label: '200-day SMA', style: { ...movingAverageStyle('sma', 200), lineStyle: LineStyle.Dashed } },
]

export function createPreviewRenderer() {
  const host = document.createElement('div')
  host.className = 'analysis-chart-renderer'
  host.setAttribute('aria-hidden', 'true')
  document.body.append(host)
  const chart = createChart(host, {
    width: 320, height: 180, handleScroll: false, handleScale: false,
    layout: { background: { color: '#f6f4ed' }, attributionLogo: false },
    timeScale: { visible: false }, rightPriceScale: { visible: false, scaleMargins: { top: .08, bottom: .08 } },
    grid: { vertLines: { visible: false }, horzLines: { color: '#e3e1d7' } },
  })
  const candles = chart.addSeries(CandlestickSeries, {
    upColor: '#197d66', downColor: '#a54955', borderVisible: false,
    wickUpColor: '#197d66', wickDownColor: '#a54955', priceLineVisible: false, lastValueVisible: false,
  })
  const averages = smaOverlays.toReversed().map(({ key, style }) => ({
    key, series: chart.addSeries(LineSeries, { ...style,
      priceLineVisible: false, lastValueVisible: false, pointMarkersVisible: true, pointMarkersRadius: 1 }),
  }))
  let level
  return {
    screenshot(bars, resistance) {
      if (level) { candles.removePriceLine(level); level = null }
      candles.setData(bars)
      for (const { key, series } of averages) {
        series.setData(bars.map(bar => bar[key] == null ? { time: bar.time } : { time: bar.time, value: bar[key] }))
      }
      if (resistance != null) level = candles.createPriceLine({ price: resistance, color: '#8a7660',
        lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false })
      chart.timeScale().fitContent()
      return chart.takeScreenshot().toDataURL('image/png')
    },
    remove() { chart.remove(); host.remove() },
  }
}

export default {
  props: { ticker: String, bars: Array, resistance: Number, reviewedSrc: String, capture: Function },
  setup(props) {
    const frame = ref(null)
    const image = ref('')
    const reviewedFailed = ref(false)
    let observer, visible = false
    function render() {
      if (!props.reviewedSrc || reviewedFailed.value) {
        image.value = props.bars?.length ? props.capture(props.bars, props.resistance) : ''
      }
    }
    onMounted(() => {
      // The viewport sees previews inside both the fixed drawer and the phone scroller.
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        visible = true
        observer.disconnect()
        render()
      })
      observer.observe(frame.value)
    })
    watch(() => [props.bars, props.resistance], () => { if (visible) render() })
    watch(() => props.reviewedSrc, () => { reviewedFailed.value = false; if (visible) render() })
    onBeforeUnmount(() => observer?.disconnect())
    return () => {
      const src = !reviewedFailed.value && props.reviewedSrc || image.value
      const labels = smaOverlays.filter(({ key }) => props.bars?.some(bar => bar[key] != null)).map(({ label }) => label)
      const alt = props.ticker + ' weekly candlestick chart' + (labels.length ? ' with ' + labels.join(' and ') : '')
      return h('div', { ref: frame, class: 'analysis-chart' }, src
        ? h('img', { src, alt, width: 320, height: 180, loading: 'lazy',
          onError: () => { if (src === props.reviewedSrc) { reviewedFailed.value = true; render() } } })
        : props.bars?.length ? null : h('span', 'Chart unavailable'))
    }
  },
}
