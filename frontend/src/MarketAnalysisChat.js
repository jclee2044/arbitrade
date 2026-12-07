import { h, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { controlIcon } from './control-icon.js'
import { readReportSize, ReportResizeHandle, saveReportSize } from './ReportResizeHandle.js'
import ChatBubble from './ChatBubble.js'

export function useReportChat(state) {
  const question = ref(''), turns = ref([]), pending = ref(''), failure = ref('')
  const expanded = ref(false), log = ref(null)
  const heightKey = 'arbitrade.analysis.replyHeight'
  const replyHeight = ref(readReportSize(heightKey))
  let conversation, request
  function resizeReplies(height) {
    expanded.value = height > 0
    if (height > 0) replyHeight.value = height
  }
  watch(() => {
    const report = state.value?.report
    return report && [state.value.revision, report.slot, report.generated_at].join('/')
  }, () => {
    request?.abort()
    request = conversation = undefined
    question.value = pending.value = failure.value = ''
    turns.value = []
    expanded.value = false
  }, { flush: 'sync' })
  onBeforeUnmount(() => request?.abort())

  async function scrollLog() {
    await nextTick()
    if (log.value) log.value.scrollTop = log.value.scrollHeight
  }

  async function send(event) {
    event.preventDefault()
    const text = question.value.trim()
    const { revision, report } = state.value
    if (!text || request || !report || report.analysis?.status === 'pending') return
    const current = request = new AbortController()
    conversation ??= crypto.randomUUID()
    question.value = failure.value = ''
    pending.value = text
    expanded.value = true
    scrollLog()
    try {
      const response = await fetch('/api/market-analysis/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: current.signal,
        body: JSON.stringify({ revision, slot: report.slot, generated_at: report.generated_at,
          conversation_id: conversation, question: text }),
      })
      const body = await response.json()
      if (!response.ok || !body.answer) throw new Error(typeof body.detail === 'string' ? body.detail : '')
      if (request === current) turns.value.push({ question: text, answer: body.answer })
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
        scrollLog()
      }
    }
  }

  return function renderReportChat(report) {
    const waiting = report.analysis?.status === 'pending'
    const hasMessages = Boolean(turns.value.length || pending.value)
    const canToggle = hasMessages || replyHeight.value !== null
    const open = expanded.value && canToggle
    const toggleLabel = open ? 'Collapse replies' : 'Expand replies'
    return h('section', { class: 'analysis-chat', 'aria-label': 'Report chat',
      style: { '--report-reply-height': replyHeight.value ? replyHeight.value + 'px' : undefined } }, [
      h(ReportResizeHandle, { class: 'analysis-height-grip', axis: 'height',
        label: 'Resize chat height', controls: 'report-chat-replies',
        target: grip => grip.parentElement.querySelector('.analysis-chat-replies'),
        bounds: () => [0, Math.max(0, Math.floor(Math.min(innerHeight * .55, innerHeight - 250)))],
        resize: resizeReplies, commit: () => { if (replyHeight.value) saveReportSize(heightKey, replyHeight.value) },
      }),
      h('div', { class: 'analysis-chat-heading' }, [
        h('h3', 'Ask about this report'),
        canToggle ? h('button', { type: 'button', class: 'analysis-replies-toggle',
          'aria-expanded': open, 'aria-label': toggleLabel, title: toggleLabel, 'aria-controls': 'report-chat-replies',
          onClick: () => { expanded.value = !expanded.value; if (expanded.value) scrollLog() } }, controlIcon('chevron')) : null,
      ]),
      h('div', { id: 'report-chat-replies', class: 'analysis-chat-replies', 'data-expanded': open || undefined,
        inert: !open, 'aria-hidden': !open }, [
        h('div', { class: 'analysis-chat-clip' }, [
          h('div', { ref: log, class: 'analysis-chat-log', role: hasMessages ? 'log' : undefined,
            'aria-label': hasMessages ? 'Report conversation' : undefined }, [
            ...turns.value.flatMap((turn, index) => [
              h(ChatBubble, { key: index + '-q', speaker: 'You', text: turn.question }),
              h(ChatBubble, { key: index + '-a', speaker: 'Assistant', text: turn.answer }),
            ]),
            pending.value ? h(ChatBubble, { key: 'pending', speaker: 'You', text: pending.value }) : null,
            pending.value ? h('p', { role: 'status' }, 'Reading the report…') : null,
          ]),
        ]),
      ]),
      failure.value ? h('p', { role: 'alert' }, failure.value) : null,
      h('form', { onSubmit: send }, [
        h('input', { type: 'text', value: question.value, maxlength: 2000, disabled: waiting || !!pending.value,
          'aria-label': 'Question about this report',
          placeholder: waiting ? 'Waiting for report findings…' : 'Ask about a ticker or finding…',
          onInput: event => { question.value = event.target.value } }),
        h('button', { type: 'submit', class: 'primary', disabled: waiting || !!pending.value || !question.value.trim() }, 'Send'),
      ]),
    ])
  }
}
