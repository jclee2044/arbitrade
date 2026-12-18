import { useDisplayClock } from './display-time.js'
import { createApp, h, ref, shallowRef, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import roster from './watchlist-roster.json'
import { useMarketChart } from './useMarketChart.js'
import DailyBacktest from './DailyBacktest.js'
import { strategyLabels } from './desk-agent.js'
import DeskNavigation from './DeskNavigation.js'
import CandleChart from './CandleChart.js'
import ChartWorkspace from './ChartWorkspace.js'
import IndicatorPanel from './IndicatorPanel.js'
import PaperTrading from './PaperTrading.js'
import PaperOrderFeedback from './PaperOrderFeedback.js'
import { usePaperTrading } from './usePaperTrading.js'
import AutomationPanel from './AutomationPanel.js'
import MarketAnalysis from './MarketAnalysis.js'
import WatchlistNews from './WatchlistNews.js'
import AiSkills from './AiSkills.js'
import { readMarketAlertLink } from './market-alerts.js'
import { requestInstrumentName } from './instrument-name.js'
import DeskAgentChat from './DeskAgentChat.js'
import { MobileNavigation, useStarredCharts, useMobileTab, usePhoneTouch, useSheetDismiss, useMobileEdgeSwipe, mobileSlideDirection } from './MobileWorkspace.js'
import { usePageSlide } from './page-motion.js'
import './style.css'
import './mobile.css'
import './page-motion.css'
import './chart-alerts.css'
import './ai-workspace.css'
import './ai-skills.css'
import './watchlist-news.css'

const rosterNames = new Map(
  [...roster.market, ...roster.benchmarks, ...roster.chartOnly,
    ...roster.sectors.flatMap(group => [group, ...group.stocks])]
    .map(({ symbol, name }) => [symbol, name]),
)
const tickerLabel = symbol => roster.market.find(item => item.symbol === symbol)?.label || symbol
const tickerSymbol = label => roster.market.find(item => item.label === label)?.symbol ?? label
const tickerLetters = text => text.replace(/[^A-Za-z]/g, '').toUpperCase()

// Park inactive panels without unmounting them. Frozen chart export needs a measured canvas.
function view(id, active, children) {
  return h('div', { id, class: ['tool-view', !active && 'parked'], inert: !active,
    'aria-hidden': active ? undefined : 'true' }, children)
}

const Workspace = {
  props: { initialMobileTab: String },
  emits: ['mobile-tab'],
  setup(props, { emit, expose }) {
    const chartHost = ref(null)
    const chartWorkspace = ref(null)
    const setChartHost = el => { chartHost.value = el }
    const paperSnapshot = shallowRef(null)
    const automationLedger = shallowRef(null)
    const automationCandle = ref(null)
    const m = useMarketChart(chartHost, paperSnapshot, automationLedger, automationCandle, undefined, selectTicker)
    // Give the first chart priority over the two ledger reads. A disconnected
    // chart must still allow the user to inspect their account and automation.
    const paperReady = ref(false)
    const startPaper = () => { paperReady.value = true }
    const fallback = setTimeout(startPaper, 3000)
    onBeforeUnmount(() => clearTimeout(fallback))
    watch(() => m.chartVerified, ready => { if (ready) startPaper() })
    const phoneWidth = window.matchMedia('(max-width: 700px)')
    const mobile = ref(phoneWidth.matches)
    const marketAlert = readMarketAlertLink()
    const mobilePage = ref(mobile.value ? marketAlert ? 'ai' : props.initialMobileTab : 'chart')
    const tool = ref(mobilePage.value === 'backtest' ? 'backtest' : 'chart')
    const backtestOpened = ref(tool.value === 'backtest')
    const backtestContext = shallowRef(null)
    watch([mobile, mobilePage], ([onPhone, page]) => {
      if (onPhone) emit('mobile-tab', page)
    }, { flush: 'sync' })
    const desk = ref(null)
    const tabScroll = new Map()
    let press
    function rememberPress(event) {
      press = { x: event.clientX, y: event.clientY, time: event.timeStamp, touch: event.pointerType === 'touch' }
    }
    function preserveTextSelection(event) {
      const start = press
      press = null
      if (!event.detail || !start) return
      const selection = window.getSelection()
      if (selection?.type !== 'Range') return
      // A drag or touch hold can produce a click on the headline underneath it.
      // A subsequent ordinary click on that headline should still open it.
      const dragged = Math.hypot(event.clientX - start.x, event.clientY - start.y) > 2
      const held = start.touch && event.timeStamp - start.time >= 350
      const control = event.target.closest('button, summary, a')
      if ((dragged || held) && control && selection.containsNode(control, true) && getComputedStyle(event.target).userSelect === 'text') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const slidePage = usePageSlide(desk)
    const paper = usePaperTrading(() => paperReady.value ? m.paperAccount : null, () => m.symbol, () => mobile.value)
    watch(() => paper.state, snapshot => { paperSnapshot.value = snapshot }, { flush: 'sync' })
    const menu = ref(marketAlert ? 'ai' : 'watchlist')
    const variant = ref('')
    const isApple = computed(() => m.symbol === 'AAPL')
    const providerName = ref(null)
    const instrumentName = computed(() => rosterNames.get(m.symbol) ?? providerName.value)
    const strategy = computed(() => isApple.value && variant.value ? { variant: variant.value } : undefined)
    const tickerField = ref(null)
    const tickerDraft = ref(tickerLabel(m.symbol))
    watch(() => m.symbol, (symbol, _, onCleanup) => {
      tickerDraft.value = tickerLabel(symbol)
      providerName.value = null
      if (rosterNames.has(symbol)) return

      requestInstrumentName(symbol, name => { providerName.value = name }, onCleanup)
    }, { immediate: true })
    function updateTickerDraft(event) {
      if (event.isComposing) return
      const field = event.currentTarget
      const entered = field.value
      const letters = tickerLetters(entered)
      if (entered !== letters) {
        const start = tickerLetters(entered.slice(0, field.selectionStart)).length
        const end = tickerLetters(entered.slice(0, field.selectionEnd)).length
        const direction = field.selectionDirection
        field.value = letters
        field.setSelectionRange(start, end, direction)
      }
      tickerDraft.value = letters
    }
    function submitTicker() {
      const current = tickerLabel(m.symbol)
      const input = tickerDraft.value
      if (input === current) return
      if (!/^[A-Z]{1,16}$/.test(input)) {
        tickerDraft.value = current
        return
      }
      selectInstrument(tickerSymbol(input))
    }
    function selectInstrument(symbol, sector = false) {
      tickerDraft.value = tickerLabel(symbol)
      m.selectInstrument(symbol, sector)
    }
    const analysisOpen = ref(Boolean(marketAlert))
    const newsOpen = ref(false)
    const reportOpen = computed(() => analysisOpen.value || newsOpen.value)
    const phoneAnalysisOpen = computed(() => mobile.value && analysisOpen.value)
    watch(() => m.mode, () => { analysisOpen.value = newsOpen.value = false })
    function openNews() {
      newsOpen.value = true
    }
    function closeNews() {
      newsOpen.value = false
    }
    function openAnalysis() {
      const open = () => {
        analysisOpen.value = true
        if (mobile.value) resetDeskScroll()
      }
      return mobile.value ? slidePage(-1, open) : open()
    }
    function closeAnalysis() {
      analysisOpen.value = false
      if (marketAlert) {
        const url = new URL(location.href)
        for (const key of ['market-alert', 'revision', 'slot']) url.searchParams.delete(key)
        history.replaceState(history.state, '', url)
      }
      if (mobile.value) resetDeskScroll()
    }
    function openAnalysisChart(ticker) {
      const open = () => {
        if (analysisOpen.value) closeAnalysis()
        selectInstrument(ticker)
        return navigate('chart')
      }
      const direction = mobile.value && mobileSlideDirection(mobilePage.value, 'chart')
      return direction ? slidePage(direction, open) : open()
    }
    function resetDeskScroll() {
      desk.value?.scrollTo({ top: 0 })
      window.scrollTo({ top: 0 })
    }
    const mobileTools = computed(() => mobile.value && ['indicators', 'drawing'].includes(mobilePage.value))
    const openingChartPending = computed(() => tool.value !== 'backtest' &&
      (!mobile.value || mobilePage.value === 'chart' || mobileTools.value) &&
      (!m.chartVerified ? m.mode === 'live' || (!m.failure && !m.transport.startsWith('Disconnected')) :
        !instrumentName.value || (m.paperAccount && !paper.state && !paper.connectionError)))
    const sheetOpen = computed(() => !reportOpen.value && (mobileTools.value || tool.value === 'paper'))
    const edgeSwipe = useMobileEdgeSwipe(() => mobilePage.value, slideToMobile)
    expose({ mobile, desk, sheetOpen, refreshReady: computed(() => m.chartVerified || !!m.failure || m.transport.startsWith('Disconnected')) })
    const collapsed = ref(false)
    const mobileRail = computed(() => ['watchlist', 'ai', 'drawing', 'indicators'].includes(mobilePage.value))
    const activeMenu = computed(() => mobile.value && mobileRail.value ? mobilePage.value : menu.value)
    const railClosed = computed(() => mobile.value ? !mobileRail.value : collapsed.value)
    const { favorites, controls: starControls, message: starNotice, ready: starsReady } = useStarredCharts(m, mobile)
    const sheets = useSheetDismiss(() => selectMobile('chart'))
    function slideToMobile(page, direction = mobileSlideDirection(mobilePage.value, page)) {
      if (page === 'ai' && analysisOpen.value) direction = 1
      return direction ? slidePage(direction, () => selectMobile(page)) : selectMobile(page)
    }
    function selectMobile(page) {
      if (page === 'ai' && analysisOpen.value) return closeAnalysis()
      if (page === 'ai' && newsOpen.value) return closeNews()
      const scroller = desk.value
      if (scroller && !reportOpen.value && !sheetOpen.value) {
        tabScroll.set(mobilePage.value, Number(scroller.dataset.deskChatScroll ?? scroller.scrollTop))
      }
      mobilePage.value = page
      return navigate(page === 'backtest' ? 'backtest' : 'chart', true, tabScroll.get(page))
    }
    function resizeWorkspace() {
      mobile.value = phoneWidth.matches
      if (reportOpen.value) {
        menu.value = 'ai'
        mobilePage.value = 'ai'
        return
      }
      mobilePage.value = tool.value === 'backtest' ? 'backtest' :
        tool.value === 'chart' && !collapsed.value && menu.value === 'ai' ? 'ai' : 'chart'
    }
    watch(() => m.drawingTool, selected => {
      if (mobile.value && selected && mobilePage.value === 'drawing') sheets.close()
    })
    const paperTab = ref('Orders')
    const automation = ref(null)
    const automationOn = ref(false)
    const chat = ref(null)
    const voiceOn = ref(false)
    async function navigate(destination, keepPage = false, scrollTop = 0) {
      analysisOpen.value = newsOpen.value = false
      if (mobile.value && !keepPage) mobilePage.value = destination === 'backtest' ? 'backtest' : 'chart'
      if (destination === 'paper') startPaper()
      if (destination === 'backtest') backtestOpened.value = true
      tool.value = destination
      await nextTick()
      const focusTarget = mobileTools.value ? document.getElementById('mobile-close-tools')
        : destination === 'paper' ? document.getElementById('paper-workspace') : desk.value
      if (mobile.value && destination === 'paper' && focusTarget) focusTarget.scrollTop = 0
      focusTarget?.focus({ preventScroll: true })
      if (mobile.value) desk.value?.scrollTo({ top: scrollTop })
      else window.scrollTo({ top: 0 })
    }
    function selectTicker(field = tickerField.value) {
      field?.focus()
      field?.select()
    }
    async function focusTickerShortcut(event) {
      if (event.key === 'Escape' && mobile.value && sheetOpen.value) {
        sheets.close()
        return
      }
      if (event.key !== '/' || event.defaultPrevented || event.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey || m.mode !== 'live') return
      const target = event.target
      if (target !== tickerField.value && target !== chartWorkspace.value?.comparisonTicker() &&
        (target.isContentEditable || target.closest?.('input,textarea,select,[role="textbox"]'))) return

      event.preventDefault()
      if (tool.value !== 'chart' || mobile.value || reportOpen.value) await navigate('chart')
      selectTicker(chartWorkspace.value?.activeTicker())
    }
    const tickerTouchEvents = ['touchstart', 'touchmove', 'touchend', 'touchcancel']
    let tickerTouch
    function dismissTickerOnTouch(event) {
      const field = tickerField.value
      if (event.type === 'touchstart') {
        tickerTouch = mobile.value && field && document.activeElement === field &&
          !field.contains(event.target) && event.touches.length === 1
          ? { field, contact: event.touches[0], time: event.timeStamp } : null
        return
      }
      if (!tickerTouch) return
      const start = tickerTouch
      const touch = event.changedTouches[0]
      if (event.type === 'touchcancel' || touch?.identifier !== start.contact.identifier ||
          Math.hypot(touch.clientX - start.contact.clientX, touch.clientY - start.contact.clientY) > 12) {
        tickerTouch = null
        return
      }
      if (event.type !== 'touchend') return
      tickerTouch = null
      if (event.touches.length || event.timeStamp - start.time > 450 || field !== start.field) return
      // Let the chart and the tapped control finish handling the touch first.
      setTimeout(() => {
        if (document.activeElement === field) field.blur()
      }, 0)
    }
    // Cancel browser magnification while letting the plot handle the same input.
    const pinchEvents = ['wheel', 'gesturestart', 'gesturechange', 'gestureend']
    function preventPagePinch(event) {
      if (event.type !== 'wheel' || event.ctrlKey) event.preventDefault()
    }
    onMounted(() => {
      phoneWidth.addEventListener('change', resizeWorkspace)
      window.addEventListener('keydown', focusTickerShortcut)
      for (const type of tickerTouchEvents) {
        document.addEventListener(type, dismissTickerOnTouch, { capture: true, passive: true })
      }
      for (const type of pinchEvents) {
        window.addEventListener(type, preventPagePinch, { capture: true, passive: false })
      }
    })
    onBeforeUnmount(() => {
      phoneWidth.removeEventListener('change', resizeWorkspace)
      window.removeEventListener('keydown', focusTickerShortcut)
      for (const type of tickerTouchEvents) document.removeEventListener(type, dismissTickerOnTouch, true)
      for (const type of pinchEvents) window.removeEventListener(type, preventPagePinch, true)
    })
    async function openVoice(id) {
      if (analysisOpen.value) closeAnalysis()
      if (newsOpen.value) closeNews()
      if (tool.value === 'backtest' || window.matchMedia('(max-width: 910px)').matches) tool.value = 'chart'
      if (mobile.value) mobilePage.value = 'ai'
      else { menu.value = 'ai'; collapsed.value = false }
      if (id && !voiceOn.value) await chat.value.selectVoiceDecision(id)
      await nextTick()
      chat.value?.focusVoice()
    }
    function stopAutomation() {
      paperTab.value = 'Automation'
      navigate('paper')
      automation.value?.stop()
    }

    function selectPaperTab(name) {
      paperTab.value = name
      document.getElementById('paper-workspace').scrollTop = 0
    }

    return () => [
      h(DeskNavigation, { mobile: mobile.value, tool: tool.value, mode: m.mode,
        automationOn: automationOn.value && !(tool.value === 'paper' && paperTab.value === 'Automation'), voiceOn: voiceOn.value,
        onNavigate: destination => mobile.value && !sheetOpen.value && destination === 'chart'
          ? slideToMobile('chart') : navigate(destination),
        onMode: value => { m.changeMode(value); if (tool.value === 'backtest') navigate('chart') }, onStop: stopAutomation, onVoice: () => openVoice() }),
      h('main', { id: 'desk', ref: desk, tabindex: -1,
        onPointerdownCapture: rememberPress, onClickCapture: preserveTextSelection,
        ...(mobile.value && !sheetOpen.value && !reportOpen.value ? edgeSwipe : {}),
      }, [
        backtestOpened.value ? h('div', { id: 'backtest-workspace', class: { parked: tool.value !== 'backtest' },
          inert: tool.value !== 'backtest', 'aria-hidden': tool.value !== 'backtest' ? 'true' : undefined },
        [h(DailyBacktest, { active: tool.value === 'backtest', context: backtestContext.value, chartSymbol: m.symbol,
          replayMode: m.mode === 'replay', replayCutoff: m.replay?.current?.received_at_utc })]) : null,
        h('div', { id: 'market-analysis-view', 'data-open': analysisOpen.value || undefined, inert: !analysisOpen.value }),
        h('div', { id: 'watchlist-news-view', 'data-open': newsOpen.value || undefined, inert: !newsOpen.value }),
        h('div', { inert: tool.value === 'backtest' || reportOpen.value,
          'aria-hidden': tool.value === 'backtest' || reportOpen.value ? 'true' : undefined,
          ...(mobile.value && sheetOpen.value ? sheets.touch : {}),
          'data-mobile-page': mobile.value ? (mobileTools.value ? 'chart' : mobilePage.value) : undefined,
          'data-tools-sheet': mobileTools.value || undefined,
          class: ['workspace', (tool.value === 'backtest' || phoneAnalysisOpen.value) && 'parked', railClosed.value && 'rail-closed', tool.value !== 'paper' && 'trade-closed'] }, [
          mobile.value && sheetOpen.value ? h('button', {
            class: 'mobile-sheet-backdrop', 'aria-label': 'Dismiss panel',
            onClick: sheets.close,
          }) : null,
          h(IndicatorPanel, { market: m, parked: tool.value === 'backtest', collapsed: railClosed.value, menu: activeMenu.value,
            starred: Object.keys(favorites.value),
            onOpenInstrument: item => {
              selectInstrument(item.symbol, Boolean(item.stocks))
              if (mobile.value) slideToMobile('chart')
              else if (tool.value !== 'chart') navigate('chart')
            },
            onSelect: value => { menu.value = value }, onCollapse: value => { collapsed.value = value } }, {
            sheetClose: () => mobileTools.value ? sheets.handle('Close chart tools', 'mobile-close-tools') : null,
            default: () => [h('div', { class: 'rail-ai' }, [
              m.mode === 'live' ? h(MarketAnalysis, {
                open: analysisOpen.value, mobile: mobile.value, starred: Object.keys(favorites.value), alertLink: marketAlert,
                deskVoiceActive: voiceOn.value,
                active: tool.value !== 'backtest' && activeMenu.value === 'ai' && !railClosed.value,
                slide: (direction, update) => slidePage(direction, update,
                  mobile.value ? desk.value : document.getElementById('market-analysis-view')),
                onBacktest: context => { backtestContext.value=context; navigate('backtest') },
                onChart: openAnalysisChart,
                onOpen: openAnalysis, onBack: () => mobile.value ? slidePage(1, closeAnalysis) : closeAnalysis(),
              }) : null,
              m.mode === 'live' ? h(WatchlistNews, {
                active: tool.value !== 'backtest' && activeMenu.value === 'ai' && !railClosed.value,
                starred: starsReady.value ? Object.keys(favorites.value).sort().join(',') : null,
                deskVoiceActive: voiceOn.value,
                open: newsOpen.value, onOpen: openNews, onBack: closeNews,
              }) : null,
              h(DeskAgentChat, { ref: chat, market: m, showVoice: true, strategy: strategy.value,
                chartLabel: m.symbol + ' · ' + m.timeframe.replace(/([dw])$/, unit => unit.toUpperCase()),
                onVoiceSession: value => { voiceOn.value = value },
              }, {
                assessmentMode: () => isApple.value ? h('label', { class: 'assessment-mode' }, ['Assessment mode',
                  h('select', { value: variant.value, onChange: event => {
                    variant.value = event.target.value
                    m.changeChartSnapshot()
                  } }, [h('option', { value: '' }, 'Chart image'), ...Object.entries(strategyLabels).map(([key, label]) =>
                    h('option', { value: key }, 'Daily · ' + label))])]) : null,
              }),
              h(AiSkills, { slide: (direction, update) => slidePage(direction, update,
                mobile.value ? desk.value : document.getElementById('rail-content')) }),
            ])],
          }),
          h('div', { class: 'market-desk', 'data-opening-pending': openingChartPending.value || undefined,
            inert: mobile.value && (mobilePage.value !== 'chart' || tool.value === 'paper') }, [
            h(ChartWorkspace, { ref: chartWorkspace, market: m, mobile: mobile.value, starControls, nameFor: symbol => rosterNames.get(symbol),
              labelFor: tickerLabel, symbolFor: tickerSymbol }, { default: () => [
              h('div', { class: 'instrument' }, [
                m.mode === 'live' ? h('form', { class: 'ticker-form', onSubmit: event => {
                  event.preventDefault()
                  // The blur handler applies the draft when editing ends.
                  if (tickerField.value?.matches(':focus')) tickerField.value.blur()
                  else submitTicker()
                } }, [
                  h('input', { ref: tickerField, type: 'text', size: 5, value: tickerDraft.value, 'aria-label': 'Ticker',
                    'aria-keyshortcuts': '/',
                    autocomplete: 'off', '^autocorrect': 'off', autocapitalize: 'characters',
                    enterkeyhint: 'go', spellcheck: false,
                    onClick: event => event.currentTarget.select(),
                    onInput: updateTickerDraft, onCompositionend: updateTickerDraft,
                    onBlur: submitTicker }),
                ]) : h('span', { class: 'ticker' }, tickerLabel(m.symbol)),
                instrumentName.value ? h('h2', instrumentName.value) : null,
                starControls(tickerLabel(m.symbol)),
              ]),
              h(CandleChart, { market: m, chartHost: setChartHost, mobile: mobile.value, drawingOpen: mobile.value || (menu.value === 'drawing' && !collapsed.value) }),
            ] }),
            h('div', { id: 'paper-outcome-slot' }),
            mobile.value ? h('div', { class: 'mobile-chart-actions' }, [
              h('div', { class: 'mobile-tools' }, [
                h('button', { onClick: () => selectMobile('indicators') }, 'Indicators'),
                h('button', { onClick: () => selectMobile('drawing') }, 'Draw'),
              ]),
              h('button', { class: 'primary', onClick: () => navigate('paper') }, 'Trade'),
            ]) : null,
          ]),

          h('aside', { id: 'paper-workspace', inert: tool.value !== 'paper', tabindex: -1,
            'aria-label': 'Paper trading account' }, [
            h('div', { class: 'paper-header' }, [
              mobile.value ? sheets.handle('Close paper trading') : null,
              h('h2', 'Paper account'),
              h('div', { class: 'subnav' }, ['Orders', 'Automation'].map(name => h('button', {
              'aria-pressed': paperTab.value === name, onClick: () => selectPaperTab(name),
            }, name))),
            ]),
            view('trade-view', paperTab.value === 'Orders', [h(PaperTrading, { paper, mobile: mobile.value, visible: tool.value === 'paper' && paperTab.value === 'Orders', accountId: m.paperAccount, symbol: m.symbol })]),
            view('automation-view', paperTab.value === 'Automation', [paperReady.value && h(AutomationPanel, {
              ref: automation, accountId: m.paperAccount, symbol: m.symbol, interval: m.timeframe, shortWindow: m.appliedShort,
              market: m, active: paperTab.value === 'Automation', mobile: mobile.value, panelOpen: tool.value === 'paper',
              onLedger: ledger => { automationLedger.value = ledger }, onVoice: openVoice,
              onSelection: stamp => { automationCandle.value = stamp },
              longWindow: m.appliedLong, completed: m.completed, onRunning: value => { automationOn.value = value },
            })]),
          ]),
        ]),
      ]),
      h(PaperOrderFeedback, { paper }),
      mobile.value && starNotice.value ? h('button', { class: 'mobile-notice', role: 'status',
        onClick: () => { starNotice.value = '' } }, starNotice.value) : null,

      mobile.value && !sheetOpen.value ? h(MobileNavigation, {
        active: ['indicators', 'drawing'].includes(mobilePage.value) ? 'chart' : mobilePage.value,
        reportOpen: reportOpen.value,
        onSelect: slideToMobile,
      }) : null,
    ]
  },
}

function appAssets(page) {
  const modules = Array.from(page.querySelectorAll('script[type="module"][src]'), script => script.getAttribute('src'))
  if (!modules.length || !page.querySelector('#app')) return null
  const deferred = Array.from(page.querySelectorAll('script[defer][src]'), script => script.getAttribute('src'))
  const styles = Array.from(page.querySelectorAll('link[rel="stylesheet"][href]'), link => link.getAttribute('href'))
  return JSON.stringify([modules, deferred, styles])
}

async function appUpdateAvailable() {
  try {
    const response = await fetch(location.href, { cache: 'no-store', signal: AbortSignal.timeout(2000) })
    if (!response.ok) return false
    const html = new DOMParser().parseFromString(await response.text(), 'text/html')
    const latest = appAssets(html)
    return Boolean(latest && latest !== appAssets(document))
  } catch {
    // Still try reconnecting the workspace if the version check is unavailable.
    return false
  }
}

createApp({
  setup() {
    useDisplayClock()
    const workspace = ref(null)
    const generation = ref(0)
    const { tab, remember } = useMobileTab()
    const { pull, refreshing } = usePhoneTouch(workspace, async () => {
      if (await appUpdateAvailable()) {
        location.reload()
        return true
      }
      generation.value++
      return false
    })
    return () => [
      workspace.value?.mobile || refreshing.value ? h('div', { class: 'pull-reveal' }, pull.value || refreshing.value ? [
          h('span', { class: 'pull-wheel-fade' }, [h('span', { class: 'reload-wheel', 'aria-hidden': true })]),
          h('span', { class: 'sr-only', role: 'status' }, refreshing.value ? 'Refreshing' : pull.value >= 72 ? 'Release to refresh' : 'Pull to refresh'),
        ] : []) : null,
      h(Workspace, { ref: workspace, key: generation.value, initialMobileTab: tab.value, onMobileTab: remember }),
    ]
  },
}).mount('#app')
performance.mark('arbitrade-controls-ready')
