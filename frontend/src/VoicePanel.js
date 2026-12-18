import { computed, h, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import ChatBubble from './ChatBubble.js'
import { controlIcon } from './control-icon.js'
import { VoiceConnection } from './voice-connection.js'
import { microphoneUse } from './microphone.js'
import { formatVoiceCaption } from './voice-caption.js'
import { formatEastern, formatEasternTimestamp } from './chart-data.js'
import { API_LIMIT_REACHED, apiErrorText } from './api-billing.js'

const sessionPhases = new Set(['requesting', 'connecting', 'active', 'ending'])

function chartContext(market) {
  const bounds = market.visibleRange()
  if (!market.chartVerified || market.waiting || !bounds) return null
  const visible = market.candles.filter(candle => candle.time >= bounds.from && candle.time <= bounds.to)
  if (!visible.length) return null
  const first = visible[0], last = visible.at(-1)
  const capturedAt = Date.now()
  const sourceTime = market.feed.source_time_utc ?? null
  const fresh = market.feed.status === 'live' && capturedAt - Date.parse(sourceTime) <= 30000
  const selected = market.selected
  const studyAt = selected && selected.time >= first.time && selected.time <= last.time ? selected.timestamp : null
  return {
    ticker: market.symbol, interval: market.timeframe, mode: market.mode,
    captured_at: new Date(capturedAt).toISOString(), last_source_at: sourceTime,
    feed_status: market.mode === 'replay' ? 'historical' : fresh ? 'live' : 'delayed_or_unavailable',
    start: first.timestamp, visible_candles: visible.length,
    range: {
      open: first.open, close: last.close,
      high: visible.reduce((high, candle) => Math.max(high, candle.high), first.high),
      low: visible.reduce((low, candle) => Math.min(low, candle.low), first.low),
    },
    recent_candles: visible.slice(-12).map(({ timestamp, time, open, high, low, close, volume }) => ({
      timestamp, open, high, low, close, volume, ended: market.coverage[time]?.ended ?? null,
    })),
    study_at: studyAt,
    studies: market.chartStudies.slice(0, 24).map(({ name, value }) => ({
      name: name.slice(0, 80), value: studyAt && Number.isFinite(value) ? value : null,
    })),
  }
}

export default {
  props: { market: Object, conversationContext: Function, idPrefix: { type: String, default: 'voice' },
    disabled: Boolean, research: Boolean, strategist: Boolean, orchestrator: Boolean, voiceDesk: Function },
  emits: ['session', 'transcript'],
  setup(props, { emit, expose, slots }) {
    const choices = ref([])
    const selected = ref('')
    const record = ref(null)
    const snapshot = ref(null)
    const researchTicker = ref('')
    const researchEvidence = ref([])
    const phase = ref('idle')
    const message = ref('')
    const mic = ref(false)
    const audio = ref(null)
    const callButton = ref(null)
    const panel = ref(null), transcript = ref(null)
    const phoneWidth = window.matchMedia('(max-width: 700px)')
    const mobile = ref(phoneWidth.matches)
    const syncWidth = () => { mobile.value = phoneWidth.matches }
    phoneWidth.addEventListener('change', syncWidth)
    const transcriptOpen = ref(false)
    const viewport = ref(null)
    const paused = ref(false)
    let lastScrollTop = 0
    let readingPosition = null

    async function toggleTranscript() {
      if (transcriptOpen.value) {
        readingPosition = paused.value ? viewport.value.scrollTop : null
        transcriptOpen.value = false
        return
      }
      transcriptOpen.value = true
      await nextTick()
      if (readingPosition !== null && viewport.value) {
        const el = viewport.value
        el.scrollTop = readingPosition
        lastScrollTop = el.scrollTop
        paused.value = el.scrollHeight - el.clientHeight - el.scrollTop > 1
        readingPosition = null
      }
    }

    function trackScroll() {
      const el = viewport.value
      if (!el) return
      if (el.scrollHeight - el.clientHeight - el.scrollTop <= 1) paused.value = false
      else if (el.scrollTop < lastScrollTop) paused.value = true
      lastScrollTop = el.scrollTop
    }

    function jumpToLatest() {
      const el = viewport.value
      if (!el) return
      paused.value = false
      el.scrollTop = el.scrollHeight
      lastScrollTop = el.scrollTop
    }

    watch(viewport, (el, previous, onCleanup) => {
      paused.value = false
      lastScrollTop = 0
      readingPosition = null
      if (!el) return
      // Follow both streaming text and viewport resizes while the reader is at the end.
      const observer = new ResizeObserver(() => {
        trackScroll()
        if (!paused.value) jumpToLatest()
      })
      observer.observe(el)
      observer.observe(el.firstElementChild)
      onCleanup(() => observer.disconnect())
    }, { flush: 'post' })
    const captions = ref([])
    const mode = ref('')
    const error = ref('')
    const visible = ref(false)
    const chooser = ref(false)
    const playbackBlocked = ref(false)
    const loading = ref(false)
    const busy = computed(() => sessionPhases.has(phase.value))
    let connection, retry, callCount = 0, selectionVersion = 0, disposed = false

    async function load() {
      if (disposed || loading.value) return
      clearTimeout(retry)
      loading.value = true
      try {
        const response = await fetch('/api/voice/decisions', { signal: AbortSignal.timeout(10000) })
        if (!response.ok) throw Error('Cannot load saved decisions')
        const items = await response.json()
        if (disposed) return
        choices.value = items
        error.value = ''
        if (selected.value && !record.value) await choose()
      } catch (failure) {
        if (!disposed) {
          error.value = failure.message
          retry = setTimeout(load, 3000)
        }
      } finally {
        loading.value = false
      }
    }

    async function choose() {
      const version = ++selectionVersion
      connection?.cleanup('')
      record.value = null
      snapshot.value = null
      captions.value = []
      mode.value = ''
      error.value = ''
      if (!selected.value) return
      try {
        const response = await fetch('/api/voice/decisions/' + encodeURIComponent(selected.value), { signal: AbortSignal.timeout(10000) })
        const decision = await response.json()
        if (!response.ok) throw Error(typeof decision.detail === 'string' ? decision.detail : 'Cannot load decision')
        if (!disposed && version === selectionVersion) record.value = decision
      } catch (failure) {
        if (!disposed && version === selectionVersion) {
          error.value = failure.message
          clearTimeout(retry)
          retry = setTimeout(load, 3000)
        }
      }
    }

    let archiveVoice
    function finishVoice() {
      const save = archiveVoice
      archiveVoice = undefined
      if (!save || (!captions.value.length && !researchEvidence.value.length)) return
      save(captions.value.map(({ speaker, text }) => ({ speaker, text })), researchEvidence.value.slice(),
        busy.value ? '' : message.value)
      captions.value = []
      researchEvidence.value = []
      visible.value = false
    }

    async function start() {
      finishVoice()
      transcriptOpen.value = false
      paused.value = false
      readingPosition = null
      chooser.value = false
      playbackBlocked.value = false
      error.value = ''
      const conversation = props.conversationContext?.()
      if (props.conversationContext && !conversation) return
      if (!conversation) captions.value = []
      const research = props.research ? { ticker: props.market.symbol } : null
      researchTicker.value = research?.ticker ?? ''
      researchEvidence.value = []
      const version = ++selectionVersion
      const orchestrator = props.orchestrator
      const desk = props.voiceDesk && (orchestrator || props.strategist || props.research || !selected.value)
        ? await props.voiceDesk() : null
      if (disposed || version !== selectionVersion) return
      const strategist = props.strategist
      const decisionId = research || strategist || orchestrator ? null : selected.value || null
      snapshot.value = conversation || decisionId || research || strategist || orchestrator ? null : chartContext(props.market)
      if (!conversation && !decisionId && !research && !strategist && !orchestrator && !snapshot.value) {
        phase.value = 'idle'
        message.value = 'Wait for the chart to load, then start voice again.'
        return
      }
      archiveVoice = desk?.saveVoice
      const call = ++callCount
      connection = new VoiceConnection(audio.value, state => {
        if (disposed) return
        if (state.playbackBlocked !== undefined) playbackBlocked.value = state.playbackBlocked
        if (state.phase !== undefined) phase.value = state.phase
        if (state.message !== undefined) message.value = state.message
        if (state.microphone !== undefined) mic.value = state.microphone
        if (state.record) record.value = state.record
        if (state.providerMode) mode.value = state.providerMode
        if (state.researchEvidence) researchEvidence.value.push(state.researchEvidence)
      }, fragment => {
        if (disposed || !fragment.delta) return
        const desktop = !mobile.value
        const last = captions.value.at(-1)
        const matches = item => item.call === call && item.itemId === fragment.itemId && item.speaker === fragment.speaker
        const turn = fragment.itemId
          ? captions.value.find(matches)
          : last?.call === call && last.speaker === fragment.speaker ? last : null
        const text = turn ? fragment.delta : fragment.delta.trimStart()
        if (!text) return
        const scroller = panel.value
        // Check the old bottom before the new text can make the transcript taller.
        const follow = desktop && scroller && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1
        if (turn) turn.text += text
        else captions.value.push({ call, speaker: fragment.speaker, itemId: fragment.itemId, text })
        if (conversation) {
          emit('transcript', captions.value.slice(-12)
            .map(({ speaker, text }) => ({ speaker, text: text.trim().slice(0, 2000) })).filter(turn => turn.text))
        }
        if (follow) nextTick(() => {
          if (transcript.value?.open && scroller && !scroller.hidden) scroller.scrollTop = scroller.scrollHeight
        })
      })
      const context = orchestrator ? { orchestrator: { ticker: desk.ticker } } : strategist ? { strategist }
        : research ? { research } : conversation || (decisionId ? { decision_id: decisionId } : { chart: snapshot.value })
      if (desk && !orchestrator) context.allow_handoff = true
      return connection.start(context, desk?.ask)
    }

    function toggleCall() {
      visible.value = true
      if (busy.value) return connection.end()
      if (props.orchestrator || props.research || props.strategist || !selected.value || record.value) return start()
      chooser.value = true
      load()
    }

    async function selectDecision(id, reveal = true) {
      if (reveal) {
        visible.value = true
        chooser.value = false
      }
      if (selected.value !== id || !record.value) {
        selected.value = id
        await choose()
      }
    }

    function focusVoice() {
      const button = callButton.value
      if (!button) return false
      button.scrollIntoView({ block: 'nearest' })
      button.focus({ preventScroll: true })
      return true
    }

    expose({ selectDecision, focusVoice })
    watch(busy, active => {
      if (!active) finishVoice()
      emit('session', active)
    })
    watch([() => props.research, () => props.strategist, () => props.orchestrator, () => props.voiceDesk], () => {
      finishVoice()
      selectionVersion++
      connection?.disconnect()
      connection = null
      visible.value = false
      chooser.value = false
      captions.value = []
      researchTicker.value = ''
      researchEvidence.value = []
      snapshot.value = null
      error.value = ''
    })
    onBeforeUnmount(() => {
      phoneWidth.removeEventListener('change', syncWidth)
      finishVoice()
      disposed = true
      clearTimeout(retry)
      if (props.orchestrator || props.research || props.strategist || props.conversationContext) connection?.disconnect()
      else connection?.cleanup()
      if (busy.value || props.conversationContext || props.strategist) emit('session', false)
    })

    return () => {
      const callLabel = busy.value ? 'End voice' : 'Start voice'
      const scoped = Boolean(props.conversationContext)
      const prefix = props.idPrefix
      const specialist = Boolean(props.orchestrator || props.research || props.strategist)
      const status = phase.value === 'active' ? (mobile.value ? 'Connected' : 'Voice connected') : message.value
      const chart = snapshot.value
      const contextLabel = record.value ? record.value.symbol + ' · ' + formatEasternTimestamp(record.value.cutoff)
        : selected.value ? 'Saved decision' : chart ? `${chart.ticker} · ${chart.interval} · Chart snapshot` : 'Current chart'
      const historyInPanel = mobile.value && visible.value && busy.value && !!slots.history
      const micState = h('span', { id: prefix + '-microphone',
        class: mic.value ? 'mic-active' : 'sr-only' }, mic.value ? 'Mic on' : 'Mic off')
      const statusLine = h(mobile.value ? 'span' : 'p', { id: prefix + '-status', role: status === API_LIMIT_REACHED ? 'alert' : 'status',
        class: !mobile.value && !scoped && !specialist && phase.value === 'active' ? 'sr-only' : undefined }, apiErrorText(status))
      const bubbles = captions.value.map((turn, index) => h(ChatBubble, {
        key: index, speaker: turn.speaker, text: formatVoiceCaption(turn.text, turn.speaker,
          index < captions.value.length - 1 || !busy.value || turn.call !== callCount),
      }))
      const evidence = (specialist || scoped || props.voiceDesk) && researchEvidence.value.length
        ? slots.evidence?.({ tools: researchEvidence.value }) : null
      const transcriptLabel = mode.value === 'mocked' ? 'Transcript · Demo' : 'Transcript'
      const transcriptId = prefix + '-transcript'
      const details = h('div', { ref: panel, class: ['voice-panel', historyInPanel && 'voice-with-history'], 'data-research-voice': specialist || undefined,
        hidden: !visible.value }, [
        h('div', { class: 'voice-context' }, [
          props.orchestrator ? null
            : props.research ? h('span', { class: 'record-toggle' }, `${researchTicker.value || props.market.symbol} · Company Reporter`)
            : props.strategist ? h('span', { class: 'record-toggle' }, 'Trade Strategist')
            : scoped ? null : h('button', { id: 'voice-selected', type: 'button', class: 'record-toggle', 'data-decision-id': record.value?.decision_id,
            title: record.value ? formatEasternTimestamp(record.value.cutoff)
              : chart ? formatEasternTimestamp(chart.captured_at) : 'Choose voice context',
            'aria-label': chooser.value ? 'Close voice context list' : 'Choose voice context', 'aria-expanded': chooser.value,
            'aria-controls': 'voice-chooser', disabled: busy.value, onClick: async () => {
              chooser.value = !chooser.value
              if (!chooser.value) return
              load()
              await nextTick()
              document.getElementById('voice-decision')?.focus()
            } }, [
            contextLabel,
            controlIcon('chevron'),
          ]),
          mobile.value ? null : micState,
        ]),
        scoped || specialist ? null : h('div', { id: 'voice-chooser', hidden: !chooser.value }, [
          h('div', { class: 'decision-list-heading' }, [
            h('label', { for: 'voice-decision' }, 'Voice context'),
            h('button', { type: 'button', class: 'control-icon', title: 'Reload saved decisions', 'aria-label': 'Reload saved decisions',
              'aria-busy': loading.value, disabled: busy.value || loading.value, onClick: load }, controlIcon('refresh')),
          ]),
          h('select', { id: 'voice-decision', value: selected.value, onChange: async event => {
            await selectDecision(event.target.value)
            focusVoice()
          } }, [
            h('option', { value: '' }, 'Current chart'),
            selected.value && !choices.value.some(item => item.id === selected.value)
              ? h('option', { value: selected.value }, contextLabel) : null,
            ...choices.value.map(d => h('option', { value: d.id }, `${d.symbol} · ${formatEastern(Date.parse(d.created_at) / 1000)} · ${d.proposal || d.status}`)),
          ]),
          loading.value ? h('p', { role: 'status' }, 'Loading saved decisions…') : null,
        ]),
        mobile.value ? h('div', { class: 'voice-toolbar' }, [
          h('div', { class: 'voice-indicators' }, [
            statusLine, status && mic.value ? h('span', { 'aria-hidden': 'true' }, '•') : null, micState,
          ]),
          busy.value || captions.value.length ? h('button', {
            class: 'voice-transcript-toggle', type: 'button', 'aria-expanded': transcriptOpen.value,
            'aria-controls': transcriptId, onClick: toggleTranscript,
          }, [transcriptLabel, controlIcon('chevron')]) : null,
        ]) : statusLine,
        researchEvidence.value.some(item => (item.result ?? item).error_code === API_LIMIT_REACHED)
          && status !== API_LIMIT_REACHED ? h('p', { role: 'alert' }, apiErrorText(API_LIMIT_REACHED)) : null,
        error.value ? h('p', { role: 'alert' }, error.value) : null,
        h('audio', { ref: audio, autoplay: true, controls: playbackBlocked.value, hidden: !playbackBlocked.value || !busy.value,
          onPlaying: () => { playbackBlocked.value = false }, 'aria-label': 'Voice assistant audio' }),
        mobile.value ? h('div', { class: 'voice-reading-area' }, [
          h('div', { class: 'voice-scroll', ref: viewport, tabindex: 0, role: 'region',
            'aria-label': 'Voice conversation', onScroll: trackScroll }, [
            h('div', { class: 'voice-scroll-content' }, [
              historyInPanel ? slots.history() : null,
              h('div', { id: transcriptId, hidden: !transcriptOpen.value }, bubbles),
              evidence,
            ]),
          ]),
          paused.value ? h('button', { class: 'voice-jump', type: 'button',
            'aria-label': 'Jump to latest message', title: 'Jump to latest message', onClick: () => {
              readingPosition = null
              jumpToLatest()
              viewport.value.focus({ preventScroll: true })
            },
          }, controlIcon('chevron')) : null,
        ]) : h('details', { ref: transcript, id: transcriptId,
          key: props.research ? 'research' : props.strategist ? 'strategist' : selected.value,
          open: scoped || specialist || undefined,
          hidden: !captions.value.length }, [
          h('summary', transcriptLabel),
          ...bubbles,
        ]),
        mobile.value ? null : evidence,
      ])
      const call = h('button', { ref: callButton, type: 'button',
        class: ['composer-icon', 'voice-call', busy.value && 'in-call'],
        title: callLabel, 'aria-label': callLabel,
        disabled: phase.value === 'ending' || (!busy.value && (props.disabled || microphoneUse.value === 'dictation')),
        onClick: toggleCall,
      }, controlIcon(busy.value ? 'stop' : 'voice'))
      return slots.default({ details, call, active: busy.value && phase.value !== 'ending', historyInPanel })
    }
  },
}
