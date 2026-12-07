import { createApp, h, ref, shallowRef, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import roster from './watchlist-roster.json'
import { useMarketChart } from './useMarketChart.js'
import DailyBacktest from './DailyBacktest.js'
import { strategyLabels } from './desk-agent.js'
import DeskNavigation from './DeskNavigation.js'
import CandleChart from './CandleChart.js'
import ChartSummary from './ChartSummary.js'
import IndicatorPanel from './IndicatorPanel.js'
import PaperTrading from './PaperTrading.js'
import { usePaperTrading } from './usePaperTrading.js'
import AutomationPanel from './AutomationPanel.js'
import DecisionPanel from './DecisionPanel.js'
import ClassroomDecision from './ClassroomDecision.js'
import MarketAnalysis from './MarketAnalysis.js'
import DecisionResearch from './DecisionResearch.js'
import DeskAgentChat from './DeskAgentChat.js'
import VoicePanel from './VoicePanel.js'
import { MobileNavigation, useStarredCharts, useMobileTab, usePhoneTouch, useSheetDismiss } from './MobileWorkspace.js'
import './style.css'
import './mobile.css'
import './chart-alerts.css'

const rosterNames = new Map(
  [...roster.market, ...roster.benchmarks, ...roster.chartOnly,
    ...roster.sectors.flatMap(group => [group, ...group.stocks])]
    .map(({ symbol, name }) => [symbol, name]),
)
const tickerLabel = symbol => roster.market.find(item => item.symbol === symbol)?.label || symbol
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
    const setChartHost = el => { chartHost.value = el }
    const paperSnapshot = shallowRef(null)
    const m = useMarketChart(chartHost, paperSnapshot)
    // Give the first chart priority over the two ledger reads. A disconnected
    // chart must still allow the user to inspect their account and automation.
    const paperReady = ref(false)
    const startPaper = () => { paperReady.value = true }
    const fallback = setTimeout(startPaper, 3000)
    onBeforeUnmount(() => clearTimeout(fallback))
    watch(() => m.chartVerified, ready => { if (ready) startPaper() })
    const phoneWidth = window.matchMedia('(max-width: 700px)')
    const mobile = ref(phoneWidth.matches)
    const mobilePage = ref(mobile.value ? props.initialMobileTab : 'chart')
    const tool = ref(mobilePage.value === 'backtest' ? 'backtest' : 'chart')
    const backtestOpened = ref(tool.value === 'backtest')
    watch([mobile, mobilePage], ([onPhone, page]) => {
      if (onPhone) emit('mobile-tab', page)
    }, { flush: 'sync' })
    const desk = ref(null)
    const paper = usePaperTrading(() => paperReady.value ? m.paperAccount : null, () => m.symbol, () => mobile.value)
    watch(() => paper.state, snapshot => { paperSnapshot.value = snapshot }, { flush: 'sync' })
    const menu = ref('watchlist')
    const variant = ref('')
    const isApple = computed(() => m.symbol === 'AAPL')
    const providerName = ref(null)
    const instrumentName = computed(() => rosterNames.get(m.symbol) ?? providerName.value)
    const strategy = computed(() => isApple.value && variant.value ? { variant: variant.value } : undefined)
    const tickerField = ref(null)
    const tickerDraft = ref(tickerLabel(m.symbol))
    watch(() => m.symbol, async (symbol, _, onCleanup) => {
      tickerDraft.value = tickerLabel(symbol)
      providerName.value = null
      if (rosterNames.has(symbol)) return

      const request = new AbortController()
      onCleanup(() => request.abort())
      let name
      try {
        const response = await fetch('/api/instrument-name?' + new URLSearchParams({ symbol }), { signal: request.signal })
        if (response.ok) ({ name } = await response.json())
      } catch {
        // The chart remains usable when name metadata is unavailable.
      }
      if (!request.signal.aborted) providerName.value = name || 'Name unavailable'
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
      const index = roster.market.find(item => item.label === input)
      selectInstrument(index?.symbol ?? input)
    }
    function selectInstrument(symbol, sector = false) {
      tickerDraft.value = tickerLabel(symbol)
      if (symbol !== m.symbol) proposalOpen.value = false
      m.selectInstrument(symbol, sector)
    }
    const analysisOpen = ref(false)
    watch([mobilePage, mobile, () => m.mode], () => { analysisOpen.value = false })
    const mobileTools = computed(() => mobile.value && ['indicators', 'drawing'].includes(mobilePage.value))
    const sheetOpen = computed(() => mobileTools.value || tool.value === 'paper')
    expose({ mobile, desk, sheetOpen, refreshReady: computed(() => m.chartVerified || !!m.failure || m.transport.startsWith('Disconnected')) })
    const collapsed = ref(false)
    const mobileRail = computed(() => ['watchlist', 'ai', 'drawing', 'indicators'].includes(mobilePage.value))
    const activeMenu = computed(() => mobile.value && mobileRail.value ? mobilePage.value : menu.value)
    const railClosed = computed(() => mobile.value ? !mobileRail.value : collapsed.value)
    const { favorites, controls: starControls, message: starNotice, remove: removeStar } = useStarredCharts(m, mobile)
    const sheets = useSheetDismiss(() => selectMobile('chart'))
    function selectMobile(page) {
      mobilePage.value = page
      return navigate(page === 'backtest' ? 'backtest' : 'chart', true)
    }
    function resizeWorkspace() {
      mobile.value = phoneWidth.matches
      mobilePage.value = tool.value === 'backtest' ? 'backtest' :
        tool.value === 'chart' && !collapsed.value && menu.value === 'ai' ? 'ai' : 'chart'
    }
    watch(() => m.drawingTool, selected => {
      if (mobile.value && selected && mobilePage.value === 'drawing') sheets.close()
    })
    const paperTab = ref('Orders')
    const proposalOpen = ref(false)
    const decisionPanel = ref(null)
    const classroomPanel = ref(null)
    const analysis = ref(null)
    const busy = ref(false)
    const chatBusy = ref(false)
    const notice = ref(null)
    const automation = ref(null)
    const automationOn = ref(false)
    const voice = ref(null)
    const voiceOn = ref(false)
    const selectionKey = (account, symbol, interval, time, short, long) =>
      JSON.stringify([account, symbol, interval, Date.parse(time), short, long])
    const currentKey = computed(() => selectionKey(m.paperAccount, m.symbol, m.timeframe, m.selected?.timestamp, m.appliedShort, m.appliedLong))

    const selectedAnalysis = computed(() => analysis.value?.key === currentKey.value ? analysis.value : null)
    function receiveAnalysis(outcome) {
      const { selection, decision } = outcome
      analysis.value = { ...outcome, key: selectionKey(selection.account_id, selection.symbol, selection.interval,
        selection.candle_timestamp, selection.short_window, selection.long_window) }
      notice.value = null
      if (analysis.value.key === currentKey.value && !voiceOn.value) voice.value?.selectDecision(decision.id, false)
    }
    async function analyze() {
      await classroomPanel.value.analyze()
    }
    async function toggleProposal() {
      proposalOpen.value = !proposalOpen.value
      if (!proposalOpen.value) return
      await nextTick()
      await decisionPanel.value.reviewSelection(selectedAnalysis.value)
    }
    async function navigate(destination, keepPage = false) {
      if (mobile.value && !keepPage) mobilePage.value = destination === 'backtest' ? 'backtest' : 'chart'
      if (destination === 'paper') startPaper()
      if (destination === 'backtest') backtestOpened.value = true
      tool.value = destination
      await nextTick()
      const focusTarget = mobileTools.value ? document.getElementById('mobile-close-tools')
        : destination === 'paper' ? document.getElementById('paper-workspace') : desk.value
      if (mobile.value && destination === 'paper' && focusTarget) focusTarget.scrollTop = 0
      focusTarget?.focus({ preventScroll: true })
      if (mobile.value) desk.value?.scrollTo({ top: 0 })
      else window.scrollTo({ top: 0 })
    }
    async function focusTickerShortcut(event) {
      if (event.key === 'Escape' && mobile.value && sheetOpen.value) {
        sheets.close()
        return
      }
      if (event.key !== '/' || event.defaultPrevented || event.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey || m.mode !== 'live') return
      const target = event.target
      if (target !== tickerField.value &&
        (target.isContentEditable || target.closest?.('input,textarea,select,[role="textbox"]'))) return

      event.preventDefault()
      if (tool.value !== 'chart' || mobile.value) await navigate('chart')
      tickerField.value?.focus()
      tickerField.value?.select()
    }
    // Cancel browser magnification while letting the plot handle the same input.
    const pinchEvents = ['wheel', 'gesturestart', 'gesturechange', 'gestureend']
    function preventPagePinch(event) {
      if (event.type !== 'wheel' || event.ctrlKey) event.preventDefault()
    }
    onMounted(() => {
      phoneWidth.addEventListener('change', resizeWorkspace)
      window.addEventListener('keydown', focusTickerShortcut)
      for (const type of pinchEvents) {
        window.addEventListener(type, preventPagePinch, { capture: true, passive: false })
      }
    })
    onBeforeUnmount(() => {
      phoneWidth.removeEventListener('change', resizeWorkspace)
      window.removeEventListener('keydown', focusTickerShortcut)
      for (const type of pinchEvents) window.removeEventListener(type, preventPagePinch, true)
    })
    async function openVoice(id) {
      if (window.matchMedia('(max-width: 910px)').matches) tool.value = 'chart'
      if (mobile.value) mobilePage.value = 'ai'
      else { menu.value = 'ai'; collapsed.value = false }
      proposalOpen.value = false
      if (id) await voice.value.selectDecision(id)
      else voice.value.openChooser()
      await nextTick()
      document.getElementById('voice-title')?.scrollIntoView({ block: 'nearest' })
    }
    function stopAutomation() {
      paperTab.value = 'Automation'
      navigate('paper')
      automation.value?.stop()
    }

    return () => [
      h(DeskNavigation, { mobile: mobile.value, tool: tool.value, mode: m.mode, automationOn: automationOn.value, voiceOn: voiceOn.value,
        onNavigate: navigate, onMode: value => { m.changeMode(value); if (tool.value === 'backtest') navigate('chart') }, onStop: stopAutomation, onVoice: () => openVoice() }),
      h('main', { id: 'desk', ref: desk, tabindex: -1 }, [
        backtestOpened.value ? h('div', { class: { parked: tool.value !== 'backtest' },
          inert: tool.value !== 'backtest', 'aria-hidden': tool.value !== 'backtest' ? 'true' : undefined },
        [h(DailyBacktest, { active: tool.value === 'backtest' })]) : null,
        h('div', { inert: tool.value === 'backtest', 'aria-hidden': tool.value === 'backtest' ? 'true' : undefined,
          'data-mobile-page': mobile.value ? (mobileTools.value ? 'chart' : mobilePage.value) : undefined,
          'data-tools-sheet': mobileTools.value || undefined,
          class: ['workspace', tool.value === 'backtest' && 'parked', railClosed.value && 'rail-closed', tool.value !== 'paper' && 'trade-closed'] }, [
          mobile.value && sheetOpen.value ? h('button', {
            class: 'mobile-sheet-backdrop', 'aria-label': 'Dismiss panel',
            onPointerup: event => { if (event.pointerType === 'touch' && event.isPrimary) sheets.close() },
            onClick: sheets.close,
          }) : null,
          h(IndicatorPanel, { market: m, parked: tool.value === 'backtest', collapsed: railClosed.value, menu: activeMenu.value,
            mobile: mobile.value, starred: Object.keys(favorites.value), onRemoveStar: removeStar,
            showMarketAnalysis: mobile.value && analysisOpen.value,
            onOpenInstrument: item => {
              selectInstrument(item.symbol, Boolean(item.stocks))
              if (mobile.value) selectMobile('chart')
              if (tool.value !== 'chart') navigate('chart')
            },
            onSelect: value => { menu.value = value }, onCollapse: value => { collapsed.value = value } }, {
            sheetClose: () => mobileTools.value ? sheets.handle('Close chart tools', 'mobile-close-tools') : null,
            watchlist: () => mobile.value && m.mode === 'live' ? h(MarketAnalysis, {
              open: analysisOpen.value, active: mobilePage.value === 'watchlist',
              onOpen: () => { analysisOpen.value = true }, onBack: () => { analysisOpen.value = false },
            }) : null,
            default: () => h('div', { class: 'rail-ai', 'aria-label': 'Analysis and voice' }, [
              mobile.value ? h('header', { class: 'mobile-ai-heading' }, [
                h('h2', 'AI assistant'), h('p', m.symbol + ' · ' + m.timeframe.replace(/([dw])$/, unit => unit.toUpperCase()) + ' · Visible chart'),
                h('div', { class: 'mobile-tools' }, [
                  h('button', { disabled: busy.value || chatBusy.value || !m.chartVerified, onClick: analyze }, 'Assess chart'),
                  h('button', { onClick: () => openVoice() }, 'Voice chat'),
                ]),
              ]) : null,
              isApple.value ? h('label', ['Assessment mode', h('select', { value: variant.value, onChange: event => {
                variant.value = event.target.value
                m.changeChartSnapshot()
              } }, [h('option', { value: '' }, 'Chart image'), ...Object.entries(strategyLabels).map(([key, label]) =>
                h('option', { value: key }, 'Daily · ' + label))])]) : null,
              h(DeskAgentChat, { market: m, strategy: strategy.value, decisionBusy: busy.value, onBusy: value => { chatBusy.value = value },
                onNewChat: () => classroomPanel.value?.clearChatResult(),
                presentAssessment: (decision, capture, revision) => revision === m.chartRevision &&
                  classroomPanel.value?.present(decision, capture, revision) }),
              h(ChartSummary, { market: m, decision: selectedAnalysis.value?.decision,
                busy: busy.value || chatBusy.value, message: notice.value?.key === currentKey.value ? notice.value.message : '',
                proposalOpen: proposalOpen.value, onAnalyze: analyze, onReview: toggleProposal }, {
                default: () => [h(ClassroomDecision, { ref: classroomPanel, capture: m.captureVisibleChart, dataMode: m.mode, strategy: strategy.value,
                  chartSession: m.chartSession, chartRevision: m.chartRevision,
                  onBusy: value => { busy.value = value } }), view('proposal-view', isApple.value && proposalOpen.value, [h(DecisionPanel, {
                  ref: decisionPanel, chartRange: m.visibleRange, accountId: m.paperAccount, symbol: m.symbol, interval: m.timeframe,
                  candleTimestamp: m.chartVerified ? m.selected?.timestamp : null, completed: Boolean(m.chartVerified && m.selectedCoverage?.ended),
                  shortWindow: m.appliedShort, longWindow: m.appliedLong, onOutcome: receiveAnalysis, onBusy: value => { busy.value = value },
                  onDiscuss: openVoice,
                })])],
              }),
              m.mode === 'live' ? h(DecisionResearch) : null,
              h(VoicePanel, { ref: voice, onSession: value => { voiceOn.value = value } }),
            ]),
          }),
          h('div', { class: 'market-desk', inert: mobile.value && (mobilePage.value !== 'chart' || tool.value === 'paper') }, [
            h('div', { class: 'instrument' }, [
              m.mode === 'live' ? h('form', { class: 'ticker-form', onSubmit: event => {
                event.preventDefault()
                submitTicker()
              } }, [
                h('input', { ref: tickerField, type: 'text', size: 4, value: tickerDraft.value, 'aria-label': 'Ticker',
                  'aria-keyshortcuts': '/',
                  autocomplete: 'off', autocapitalize: 'characters', spellcheck: false,
                  onClick: event => event.currentTarget.select(),
                  onInput: updateTickerDraft, onCompositionend: updateTickerDraft,
                  onBlur: submitTicker }),
              ]) : h('span', { class: 'ticker' }, tickerLabel(m.symbol)),
              instrumentName.value ? h('h2', instrumentName.value) : null,
              starControls(tickerLabel(m.symbol)),
            ]),
            h(CandleChart, { market: m, chartHost: setChartHost, mobile: mobile.value, drawingOpen: mobile.value || (menu.value === 'drawing' && !collapsed.value) }),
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
              h('h2', 'Paper trading'),
            ]),
            h('div', { class: 'subnav' }, ['Orders', 'Automation'].map(name => h('button', {
              'aria-pressed': paperTab.value === name, onClick: () => { paperTab.value = name },
            }, name))),
            view('trade-view', paperTab.value === 'Orders', [h(PaperTrading, { paper, mobile: mobile.value, visible: tool.value === 'paper' && paperTab.value === 'Orders', accountId: m.paperAccount, symbol: m.symbol })]),
            !isApple.value && paperTab.value === 'Automation' ? h('p', 'Paper automation is available for AAPL.') : null,
            view('automation-view', paperTab.value === 'Automation', [paperReady.value && h(AutomationPanel, {
              ref: automation, accountId: m.paperAccount, symbol: m.symbol, interval: m.timeframe, shortWindow: m.appliedShort,
              longWindow: m.appliedLong, completed: m.completed, onRunning: value => { automationOn.value = value },
            })]),
          ]),
        ]),
      ]),
      mobile.value && starNotice.value ? h('button', { class: 'mobile-notice', role: 'status',
        onClick: () => { starNotice.value = '' } }, starNotice.value) : null,

      mobile.value && !sheetOpen.value ? h(MobileNavigation, {
        active: ['indicators', 'drawing'].includes(mobilePage.value) ? 'chart' : mobilePage.value,
        onSelect: selectMobile,
      }) : null,
    ]
  },
}

function appAssets(page) {
  const modules = Array.from(page.querySelectorAll('script[type="module"][src]'), script => script.getAttribute('src'))
  if (!modules.length || !page.querySelector('#app')) return null
  const styles = Array.from(page.querySelectorAll('link[rel="stylesheet"][href]'), link => link.getAttribute('href'))
  return JSON.stringify([modules, styles])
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
    const workspace = ref(null)
    const generation = ref(0)
    const { tab, remember } = useMobileTab()
    const { pull, refreshing, strip } = usePhoneTouch(workspace, async () => {
      if (await appUpdateAvailable()) {
        location.reload()
        return true
      }
      generation.value++
      return false
    })
    return () => [
      workspace.value?.mobile || refreshing.value ? h('div', { class: 'pull-reveal', ref: strip,
        style: { height: pull.value * .74 + 'px' } }, pull.value || refreshing.value ? [
          h('span', { class: 'pull-wheel-fade' }, [h('span', { class: 'reload-wheel', 'aria-hidden': true })]),
          h('span', { class: 'sr-only', role: 'status' }, refreshing.value ? 'Refreshing' : pull.value >= 72 ? 'Release to refresh' : 'Pull to refresh'),
        ] : []) : null,
      h(Workspace, { ref: workspace, key: generation.value, initialMobileTab: tab.value, onMobileTab: remember }),
    ]
  },
}).mount('#app')
performance.mark('arbitrade-controls-ready')
