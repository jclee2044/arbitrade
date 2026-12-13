import { h, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { controlIcon } from './control-icon.js'
import { ReportResizeHandle } from './ReportResizeHandle.js'
import ChatBubble, { ChatTypingIndicator } from './ChatBubble.js'
import ChatComposer from './ChatComposer.js'
import VoicePanel from './VoicePanel.js'
import { formatEasternTimestamp, inlineDate } from './display-time.js'
import { API_LIMIT_REACHED, apiErrorText } from './api-billing.js'

function renderSpecialistSources(specialists) {
  if (!specialists?.length) return null
  const statusLabels = { unavailable: 'Unavailable', empty: 'No matching sources',
    partial: 'Partial results', stale: 'Cached results', tool_error: 'Lookup failed' }
  return h('details', { class: 'desk-research-evidence' }, [
    h('summary', 'Sources'),
    ...specialists.map(item => h('div', [
      h('strong', [item.specialist, item.ticker].filter(Boolean).join(' · ')),
      item.looked_up_at ? h('small', `Looked up ${inlineDate(formatEasternTimestamp(item.looked_up_at))}`) : null,
      statusLabels[item.status] ? h('p', statusLabels[item.status]) : null,
      item.sources?.length ? h('ul', item.sources.map(source => h('li', [
        source.url ? h('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer' }, source.title) : source.title,
        source.detail ? h('small', /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(source.detail)
          ? formatEasternTimestamp(source.detail) : source.detail) : null,
      ]))) : null,
    ])),
  ])
}

export function useReportChat(state, deskVoiceActive) {
  const question = ref(''), turns = ref([]), pending = ref(''), failure = ref('')
  const voiceActive = ref(false), voiceCaptions = ref([])
  const frame = ref(null)
  const expanded = ref(false), log = ref(null), replies = ref(null)
  const replyHeight = ref(null), frameChrome = ref(null)
  let conversation, request, lastReplyHeight = null
  function resizeReplies(height) {
    expanded.value = height > 0
    replyHeight.value = height || null
  }
  function commitReplyHeight() {
    if (expanded.value) lastReplyHeight = replyHeight.value
    scrollLog()
  }
  function reportKey() {
    const report = state.value?.report
    return report && [state.value.revision, report.slot, report.generated_at].join('/')
  }
  watch(reportKey, () => {
    request?.abort()
    request = conversation = undefined
    question.value = pending.value = failure.value = ''
    turns.value = []
    voiceCaptions.value = []
    voiceActive.value = false
    expanded.value = false
    replyHeight.value = null
    lastReplyHeight = null
  }, { flush: 'sync' })
  onBeforeUnmount(() => request?.abort())

  watch([expanded, frame], ([open, panel], _, onCleanup) => {
    if (!open || !panel) return
    const mobile = window.matchMedia('(max-width: 700px)')
    function collapseOnOutsideClick(event) {
      if (mobile.matches && event.detail > 0 && !event.composedPath().includes(panel)) expanded.value = false
    }
    document.addEventListener('click', collapseOnOutsideClick, true)
    onCleanup(() => document.removeEventListener('click', collapseOnOutsideClick, true))
  }, { flush: 'post' })

  async function scrollLog() {
    await nextTick()
    if (log.value) log.value.scrollTop = log.value.scrollHeight
  }

  function expandReplies() {
    if (expanded.value) return
    const panel = replies.value
    if (panel) {
      const container = panel.parentElement
      const style = getComputedStyle(container)
      frameChrome.value = container.clientHeight - panel.offsetHeight
        - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    }
    replyHeight.value = lastReplyHeight
    expanded.value = true
  }

  function toggleReplies() {
    if (expanded.value) expanded.value = false
    else {
      expandReplies()
      scrollLog()
    }
  }

  function conversationContext() {
    const { revision, report } = state.value
    if (!report || report.analysis?.status === 'pending') return null
    conversation ??= crypto.randomUUID()
    return { revision, slot: report.slot, generated_at: report.generated_at,
      conversation_id: conversation, voice_captions: voiceCaptions.value }
  }

  async function send() {
    const text = question.value.trim()
    if (!text || request || voiceActive.value) return
    const context = conversationContext()
    if (!context) return
    const current = request = new AbortController()
    question.value = failure.value = ''
    pending.value = text
    try {
      await nextTick()
      if (request !== current) return
      expandReplies()
      scrollLog()
      const response = await fetch('/api/market-analysis/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: current.signal,
        body: JSON.stringify({ ...context, question: text }),
      })
      const body = await response.json()
      if (!response.ok || !body.answer) throw new Error(typeof body.detail === 'string' ? body.detail : '')
      if (request === current) turns.value.push({ question: text, answer: body.answer, specialists: body.specialists })
    } catch (error) {
      if (request === current && !current.signal.aborted) {
        question.value = text
        failure.value = error.message === 'Failed to fetch' || !error.message
          ? 'Could not reach the report assistant. Try again.' : error.message
      }
    } finally {
      if (request === current) {
        request = undefined
        pending.value = ''
        if (!turns.value.length) expanded.value = false
        scrollLog()
      }
    }
  }

  return function renderReportChat(report) {
    const waiting = report.analysis?.status === 'pending'
    const hasMessages = Boolean(turns.value.length || pending.value)
    const open = expanded.value && hasMessages
    const toggleLabel = open ? 'Collapse replies' : 'Expand replies'
    return h('section', { ref: frame, class: 'analysis-chat', 'aria-label': 'Report chat',
      style: {
        '--report-reply-height': replyHeight.value ? replyHeight.value + 'px' : undefined,
        '--report-chat-chrome': frameChrome.value === null ? undefined : frameChrome.value + 'px',
      } }, [
      hasMessages ? h(ReportResizeHandle, { class: 'analysis-height-grip', axis: 'height',
        label: 'Resize chat height', controls: 'report-chat-replies',
        target: grip => grip.parentElement.querySelector('.analysis-chat-replies'),
        bounds: () => [0, Math.max(0, Math.floor(Math.min(innerHeight * .55, innerHeight - 250)))],
        resize: resizeReplies, commit: commitReplyHeight, activate: toggleReplies,
      }) : null,
      hasMessages ? h('button', { type: 'button', class: 'analysis-replies-toggle',
        'aria-expanded': open, 'aria-label': toggleLabel, title: toggleLabel, 'aria-controls': 'report-chat-replies',
        onClick: toggleReplies }, controlIcon('chevron')) : null,
      h('div', { ref: replies, id: 'report-chat-replies', class: 'analysis-chat-replies', 'data-expanded': open || undefined,
        inert: !open, 'aria-hidden': !open }, [
        h('div', { class: 'analysis-chat-clip' }, [
          h('div', { ref: log, class: 'analysis-chat-log', role: hasMessages ? 'log' : undefined,
            'aria-label': hasMessages ? 'Report conversation' : undefined }, [
            ...turns.value.flatMap((turn, index) => [
              h(ChatBubble, { key: index + '-q', speaker: 'You', text: turn.question }),
              h(ChatBubble, { key: index + '-a', speaker: 'Assistant', text: turn.answer, markdown: true }),
              turn.specialists?.some(item => item.error_code === API_LIMIT_REACHED)
                ? h('p', { key: index + '-billing', role: 'alert' }, apiErrorText(API_LIMIT_REACHED)) : null,
              renderSpecialistSources(turn.specialists),
            ]),
            pending.value ? h(ChatBubble, { key: 'pending', speaker: 'You', text: pending.value }) : null,
            pending.value ? h(ChatTypingIndicator, { key: 'report-typing' }) : null,
          ]),
        ]),
      ]),
      failure.value ? h('p', { role: 'alert' }, apiErrorText(failure.value)) : null,
      h(VoicePanel, { key: reportKey(), idPrefix: 'report-voice', conversationContext: () => {
        const report = conversationContext()
        return report && { report }
      },
        disabled: waiting || !!pending.value || deskVoiceActive(),
        onSession: value => { voiceActive.value = value },
        onTranscript: value => { voiceCaptions.value = value },
      }, { evidence: ({ tools }) => renderSpecialistSources(tools), default: ({ details, call, active }) => [
        details,
        h(ChatComposer, { label: 'Question about this report', modelValue: question.value,
          'onUpdate:modelValue': value => { question.value = value }, onSubmit: send,
          disabled: waiting || !!pending.value || voiceActive.value, voiceActive: active,
          placeholder: waiting ? 'Waiting for report findings…' : undefined }, { voice: () => call }),
      ] }),
    ])
  }
}
