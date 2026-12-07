import ChatBubble from './ChatBubble.js'
import VoicePanel from './VoicePanel.js'
import { aiDiamond } from './ai-diamond.js'
import { controlIcon } from './control-icon.js'
import { h, nextTick, reactive, ref } from 'vue'
import { decisionDetails, postDeskQuestion, strategyReading } from './desk-agent.js'

function sendIcon() {
  return h('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, [
    h('path', { fill: 'currentColor', d: 'M2 10.4 21.5 3l-3.6 18-6.2-4.8-3.3 3 .5-5.2 9-8.1-11 7.1z' }),
  ])
}

export default {
  props: { showVoice: Boolean, market: Object, decisionBusy: Boolean, presentAssessment: Function, strategy: Object,
    sessionLabel: String, chartLabel: String, decisionId: String, idPrefix: { type: String, default: 'desk-chat' } },
  emits: ['busy', 'new-chat', 'pin', 'voice', 'voice-session'],
  setup(props, { emit, expose }) {
    const question = ref('')
    const busy = ref(false)
    const transcript = ref(null)
    const messages = reactive([])
    const voice = ref(null)
    expose({
      selectVoiceDecision: (id, reveal) => voice.value?.selectDecision(id, reveal),
      focusVoice: () => voice.value?.focusVoice(),
    })
    let conversationId

    function newChat() {
      conversationId = undefined
      messages.splice(0)
      question.value = ''
      busy.value = false
      emit('busy', false)
      emit('new-chat')
    }

    async function send(event) {
      event.preventDefault()
      const text = question.value.trim()
      if (!text || busy.value || props.decisionBusy) return
      const m = props.market
      const revision = m.chartRevision
      const id = conversationId ??= crypto.randomUUID()
      if (props.decisionId) emit('pin', props.decisionId)
      const message = reactive({ question: text, revision, session: props.sessionLabel, pending: true })
      messages.push(message)
      question.value = ''
      busy.value = true
      emit('busy', true)
      let capture
      try {
        const captureChart = async () => {
          if (!m.waiting && m.candles.length) capture = await m.captureVisibleChart()
          return capture
        }
        const response = props.decisionId
          ? await postDeskQuestion({ question: text, conversation_id: id, decision_id: props.decisionId })
          : await m.askDeskAgent(text, { conversationId: id, strategy: props.strategy, capture: captureChart })
        if (id !== conversationId) return
        message.answer = response.answer
        message.tools = response.tool_results
        message.reading = message.tools?.find(tool => tool.name === 'read_strategy_facts')?.result.strategy_facts
        if (response.httpStatus >= 400 || response.status !== 'ok') message.error = response.error_code || `HTTP ${response.httpStatus}`
        const assessment = message.tools?.find(tool => tool.name === 'assess_visible_chart')?.result
        if (assessment?.context) {
          message.assessment = assessment
          if (assessment.status === 'valid') message.previousAssessment = response.previous_assessment
          message.detached = !props.presentAssessment(assessment, capture, revision)
        }
      } catch (error) {
        message.error = error.message
      } finally {
        if (id === conversationId) {
          message.pending = false
          busy.value = false
          emit('busy', false)
          await nextTick()
          const log = transcript.value
          if (log?.lastElementChild) {
            log.scrollTop += log.lastElementChild.getBoundingClientRect().top - log.getBoundingClientRect().top
          }
        }
      }
    }

    function turn(message) {
      const facts = message.assessment && decisionDetails(message.assessment)
      const prior = message.previousAssessment && decisionDetails(message.previousAssessment)
      return h('article', { class: 'desk-chat-turn' }, [
        message.session && !props.decisionId ? h('p', { class: 'fine-print' }, message.session) : null,
        h(ChatBubble, { class: 'desk-chat-question', speaker: 'You', text: message.question }),
        message.pending ? h('p', { role: 'status' }, 'Waiting for the assistant…') : null,
        message.answer ? h(ChatBubble, { class: 'desk-chat-answer', speaker: 'Assistant', text: message.answer }) : null,
        message.error ? h('p', { role: 'alert' }, `Assistant request failed · ${message.error}`) : null,
        message.reading ? h('p', { class: 'desk-chat-assessment' }, strategyReading(message.reading)) : null,
        facts ? h('div', { class: 'desk-chat-assessment' }, [
          prior ? h('p', { class: 'desk-chat-previous' }, [`Earlier · ${prior.chart}`,
            prior.choice, prior.probability && `Returned probability · ${prior.probability}`].filter(Boolean).join(' · ')) : null,
          message.assessment.strategy_facts ? h('p', strategyReading(message.assessment.strategy_facts)) : null,
          message.assessment.agrees_with_strategy === false ? h('p', 'Model choice differs from the rule action.') : null,
          h('p', facts.chart),
          h('p', [facts.choice || 'Chart decision unavailable', facts.probability && `Returned probability · ${facts.probability}`].filter(Boolean).join(' · ')),
          message.detached || message.revision !== props.market.chartRevision
            ? h('p', { class: 'fine-print' }, 'Result for an earlier chart snapshot.') : null,
        ]) : null,
        message.tools?.length ? h('details', { class: 'desk-chat-tools' }, [
          h('summary', 'Tools and results'),
          ...message.tools.map(tool => h('div', [
            h('p', [h('code', tool.name), ` · ${tool.result.status}`]),
            tool.result.error_code ? h('p', { role: 'status' }, tool.result.error_code) : null,
            h('pre', JSON.stringify(tool.result, null, 2)),
          ])),
        ]) : null,
      ])
    }

    function composer(call) {
      return h('form', { onSubmit: send }, [
        h('label', { for: props.idPrefix + '-question', class: 'sr-only' }, 'Message for Desk Assistant'),
        h('textarea', { id: props.idPrefix + '-question', rows: props.showVoice ? 1 : 3, maxlength: 2000,
          placeholder: props.showVoice ? 'Ask anything…' : props.decisionId ? (messages.length ? 'Ask a follow-up…' : 'Ask a question…')
            : props.sessionLabel ? 'Ask why the strategy acted on this signal' : 'Ask about a rule or request a chart assessment', value: question.value,
          onKeydown: event => {
            if ((props.decisionId || props.showVoice) && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
              event.preventDefault(); event.currentTarget.form.requestSubmit()
            }
          },
          onFocus: () => { if (props.decisionId) emit('pin', props.decisionId) },
          onInput: event => { question.value = event.target.value } }),
        h('button', { class: 'composer-icon', 'aria-label': 'Send', title: 'Send', type: 'submit', disabled: busy.value || props.decisionBusy || !question.value.trim() }, sendIcon()),
        call || (props.decisionId ? h('button', { class: 'composer-icon', 'aria-label': 'Voice', title: 'Voice chat', type: 'button', onClick: () => {
          emit('pin', props.decisionId)
          emit('voice', props.decisionId)
        } }, controlIcon('voice')) : null),
      ])
    }

    return () => h('section', { class: ['desk-chat', props.showVoice && 'chart-chat', props.decisionId && 'paper-chat'], 'data-decision-id': props.decisionId, 'aria-labelledby': props.idPrefix + '-title' }, [
      h('div', { class: 'desk-chat-heading' }, [
        props.showVoice ? h('span', { class: 'chat-diamond' }, aiDiamond(22)) : null,
        props.chartLabel ? h('div', [
          h('h2', { id: props.idPrefix + '-title' }, 'Desk Assistant'),
          h('p', { class: 'desk-session' }, props.chartLabel),
        ]) : h('h2', { id: props.idPrefix + '-title' }, 'Desk Assistant'),
        messages.length ? h('button', { type: 'button', class: 'control-icon', title: 'New chat', 'aria-label': 'New chat', onClick: newChat }, controlIcon('compose')) : null,
      ]),
      props.sessionLabel ? h('p', { class: 'desk-session' }, props.sessionLabel) : null,
      messages.length ? h('div', { class: 'desk-chat-log', ref: transcript, role: 'log', 'aria-label': 'Desk Assistant messages' },
        messages.map(turn)) : null,
      props.showVoice ? h(VoicePanel, { ref: voice, onSession: value => emit('voice-session', value) }, {
        default: ({ details, call }) => [details, composer(call)],
      }) : composer(),
    ])
  },
}
