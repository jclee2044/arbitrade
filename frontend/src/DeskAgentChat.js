import { RetestAction } from './chart-alerts.js'
import ChatBubble, { ChatTypingIndicator } from './ChatBubble.js'
import ChatComposer from './ChatComposer.js'
import { microphoneUse } from './microphone.js'
import VoicePanel from './VoicePanel.js'
import { formatVoiceCaption } from './voice-caption.js'
import { aiDiamond } from './ai-diamond.js'
import { controlIcon } from './control-icon.js'
import { computed, h, nextTick, reactive, ref } from 'vue'
import { decisionDetails, matchesCapture, postDeskQuestion, strategyReading } from './desk-agent.js'
import { API_LIMIT_REACHED, apiErrorText } from './api-billing.js'
import { formatEasternTimestamp, inlineDate } from './display-time.js'
import { createConversation, useDeskHistory } from './desk-history.js'

const agentLabels = { orchestrator: 'Orchestrator', desk: 'Chart Evaluator', stock_research: 'Company Reporter', trade_strategist: 'Trade Strategist' }
const compactUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 })
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })

function duration(ms) {
  if (ms < 1000) return 'under a second'
  const seconds = Math.round(ms / 1000)
  return seconds === 1 ? '1 second' : `${seconds} seconds`
}

const activityStatus = {
  ok: 'Completed', valid: 'Completed', empty: 'No results', stale: 'Cached results', partial: 'Partial results',
  needs_chart: 'Waiting for a chart', needs_ticker: 'Waiting for a ticker', invalid_assignment: 'Could not route',
  tool_error: 'Tool failed', timeout: 'Timed out', provider_error: 'Provider unavailable',
}

const toolLabels = {
  get_reported_earnings: 'Look up earnings and filings', get_company_news: 'Check company news',
  search_trading_library: 'Search the trading library', inspect_chart: 'Inspect chart data',
  assess_visible_chart: 'Assess the visible chart', read_strategy_facts: 'Read strategy facts',
  lookup_trading_rules: 'Look up trading rules',
}

function activityDetails(activity, chartResults, voice = false) {
  if (!activity) return null
  const branches = activity.specialists
  const parallel = branches.filter(branch => branch.called).length > 1
  const routing = {
    command: 'Matched the slash command', question: 'Routed the question by specialty',
    clarification: 'Asked for clarification', unavailable: 'Routing unavailable',
  }
  const outcome = item => activityStatus[item.status] || item.status.replaceAll('_', ' ')
  const timing = item => item.elapsed_ms == null ? '' : ' · ' + duration(item.elapsed_ms)
  return h('details', { class: 'desk-activity' }, [
    h('summary', { title: 'Show or hide turn activity' }, 'Worked for ' + duration(activity.elapsed_ms)),
    h('div', { class: 'desk-activity-steps' }, [
      voice ? h('p', ['Voice called ', h('code', 'ask_desk')]) : null,
      h('p', routing[activity.routing]),
      parallel ? h('p', 'Consulted specialists in parallel') : null,
      ...branches.map(branch => h('section', { class: 'desk-activity-branch' }, [
        h('strong', [branch.specialist, branch.ticker].filter(Boolean).join(' · ')),
        h('small', outcome(branch) + timing(branch)),
        branch.tools.length ? h('ul', branch.tools.map(tool => h('li', [
          [toolLabels[tool.name] || tool.name, tool.ticker && tool.ticker !== branch.ticker ? tool.ticker : null].filter(Boolean).join(' · '),
          h('small', [h('code', tool.name), ' · ' + outcome(tool) + timing(tool)]),
        ]))) : null,
      ])),
      activity.synthesis ? h('p', (activity.synthesis.status === 'combined'
        ? 'Combined the specialist findings' : 'Returned the individual findings') + timing(activity.synthesis)) : null,
      chartResults,
    ]),
  ])
}

export default {
  props: { showVoice: Boolean, market: Object, decisionBusy: Boolean, presentAssessment: Function, strategy: Object,
    sessionLabel: String, chartLabel: String, decisionId: String, idPrefix: { type: String, default: 'desk-chat' } },
  emits: ['busy', 'new-chat', 'pin', 'voice', 'voice-session'],
  setup(props, { emit, expose, slots }) {
    let selectedAgent
    try { selectedAgent = sessionStorage.getItem('arbitrade-desk-agent') } catch {}
    const chosen = ref(Object.hasOwn(agentLabels, selectedAgent) ? selectedAgent : 'orchestrator')
    const history = useDeskHistory(Object.keys(agentLabels), props.showVoice && !props.decisionId)
    const conversations = history.active
    const sessionChat = ref(createConversation())
    const canResearch = computed(() => props.showVoice && !props.decisionId && props.market.mode === 'live')
    const agent = computed(() => canResearch.value ? chosen.value : 'desk')
    const current = computed(() => canResearch.value ? conversations[agent.value] : sessionChat.value)
    const research = computed(() => agent.value === 'stock_research')
    const strategist = computed(() => agent.value === 'trade_strategist')
    const expanded = ref(false)
    const frame = ref(null)
    const transcript = ref(null)
    const voice = ref(null)
    const voiceVersion = ref(0)
    const finishedVoice = ref(null)
    expose({
      selectVoiceDecision: async (id, reveal) => {
        chosen.value = 'desk'
        await nextTick()
        return voice.value?.selectDecision(id, reveal)
      },
      focusVoice: () => {
        if (!voice.value?.focusVoice()) frame.value?.querySelector('.chat-composer-field')?.focus()
      },
    })
    let slide, toolsScroll

    async function resizeChat(open, focusTarget) {
      if (expanded.value === open) return
      const card = frame.value
      const before = card.getBoundingClientRect()
      const typing = card.closest('[data-desk-chat-keyboard]')
      const desk = card.closest('.workspace[data-mobile-page="ai"]')?.closest('#desk')
      if (open && desk) {
        toolsScroll = Number(desk.dataset.deskChatScroll ?? desk.scrollTop)
        desk.scrollTop = 0
      }
      slide?.cancel()
      delete card.dataset.sliding
      if (!open && card.contains(document.activeElement) && document.activeElement.matches('.chat-composer-field')) {
        document.activeElement.blur()
      }
      expanded.value = open
      await nextTick()
      if (!open && desk && toolsScroll != null) {
        const request = new CustomEvent('desk-chat-return', { bubbles: true, cancelable: true, detail: toolsScroll })
        if (desk.dispatchEvent(request)) desk.scrollTop = toolsScroll
      }
      if (focusTarget) card.querySelector(focusTarget)?.focus({ preventScroll: open || !!typing || !!desk })
      if (typing) return
      const style = getComputedStyle(card)
      const time = style.getPropertyValue('--slide-time').trim()
      const duration = parseFloat(time) * (time.endsWith('ms') ? 1 : 1000)
      if (!duration) return
      const after = card.getBoundingClientRect()
      card.dataset.sliding = ''
      // Offset the animated height so the surrounding cards keep their final layout.
      const motion = card.animate([
        { translate: `0 ${before.top - after.top}px`, height: `${before.height}px`, marginBottom: `${after.height - before.height}px` },
        { translate: '0 0', height: `${after.height}px`, marginBottom: '0px' },
      ], { duration, easing: style.getPropertyValue('--slide-ease').trim() })
      slide = motion
      motion.onfinish = () => {
        if (slide !== motion) return
        delete card.dataset.sliding
        slide = undefined
      }
    }

    function toggleChat() {
      const open = !expanded.value
      resizeChat(open)
      if (open) {
        frame.value.querySelector('.chat-composer-field')?.focus({ preventScroll: true })
        scrollToLatest()
      }
    }

    async function scrollToLatest(bottom = false) {
      await nextTick()
      const log = transcript.value
      if (bottom && log) log.scrollTop = log.scrollHeight
      else if (log?.lastElementChild) {
        log.scrollTop += log.lastElementChild.getBoundingClientRect().top - log.getBoundingClientRect().top
      }
    }

    function newChat() {
      voiceVersion.value++
      if (canResearch.value) history.select(agent.value, createConversation())
      else sessionChat.value = createConversation()
      if (agent.value === 'desk') {
        emit('busy', false)
        emit('new-chat')
      }
      if (expanded.value) resizeChat(false, 'textarea')
    }

    function voiceSession(active) {
      if (active && canResearch.value) resizeChat(true)
      emit('voice-session', active)
    }

    async function routedContext(chat, selected, withChart = true) {
      const market = props.market
      const ticker = market.symbol
      const strategy = props.strategy
      const conversationId = history.identify(selected, chat)
      let capture
      if (withChart && !market.waiting && market.candles.length) {
        // Company and library lookups can proceed while a chart is changing.
        try { capture = await market.captureVisibleChart() } catch { /* no verified snapshot for this turn */ }
      }
      if (capture?.ticker !== ticker) capture = undefined
      return { agent: 'orchestrator', data_mode: 'live', ticker, capture, conversation_id: conversationId, strategy,
        preferred_agent: selected === 'orchestrator' ? undefined : selected }
    }

    async function voiceDesk() {
      await history.ready
      const owner = agent.value
      const chat = current.value
      const createdAt = Date.now()
      const context = await routedContext(chat, owner)
      return { ticker: context.ticker, ask: question => postDeskQuestion({ ...context, question }),
        saveVoice(captions, tools, status) {
          const message = { kind: 'voice', id: crypto.randomUUID(), createdAt, captions, tools, status }
          const nextTurn = chat.messages.findIndex(turn => turn.createdAt > createdAt)
          if (nextTurn === -1) chat.messages.push(message)
          else chat.messages.splice(nextTurn, 0, message)
          history.save(owner, chat, message)
          if (chat === current.value) {
            finishedVoice.value = message.id
            if (nextTurn === -1) scrollToLatest(true)
          }
        } }
    }

    async function send(event, retry) {
      event?.preventDefault()
      const chat = current.value
      const live = canResearch.value
      if (live) await history.ready
      if (chat !== current.value) return
      const selected = agent.value
      const stockResearch = selected === 'stock_research'
      const tradeStrategist = selected === 'trade_strategist'
      if (retry && chat.messages.at(-1) !== retry) return
      const text = retry ? retry.question : chat.question.trim()
      if (!text || text === '/' || chat.busy || (selected === 'desk' && props.decisionBusy)) return
      const m = props.market
      const revision = m.chartRevision
      const ticker = retry?.ticker || m.symbol
      const id = live ? history.identify(selected, chat) : (chat.id ??= crypto.randomUUID())
      if (props.decisionId) emit('pin', props.decisionId)
      const message = reactive({ id: retry?.id || crypto.randomUUID(), createdAt: retry?.createdAt || Date.now(), question: text, revision, session: props.sessionLabel, pending: true,
        stockResearch, tradeStrategist, ticker })
      if (retry) chat.messages.splice(-1, 1, message)
      else {
        chat.messages.push(message)
        chat.question = ''
      }
      if (live) history.save(selected, chat, message)
      chat.busy = true
      if (props.showVoice) {
        resizeChat(true)
        scrollToLatest()
      }
      if (selected === 'desk') emit('busy', true)
      let capture
      try {
        const captureChart = async () => {
          if (!m.waiting && m.candles.length) capture = await m.captureVisibleChart()
          return capture
        }
        let response
        if (live) {
          const context = await routedContext(chat, selected, ticker === m.symbol && !/^\/check-earnings(?:\s|$)/i.test(text))
          capture = context.capture
          response = await postDeskQuestion({ ...context, ticker, question: text })
        } else if (props.decisionId) {
          response = await postDeskQuestion({ question: text, conversation_id: id, decision_id: props.decisionId })
        } else {
          response = await m.askDeskAgent(text, { conversationId: id, strategy: props.strategy, capture: captureChart })
        }
        message.answer = response.answer
        message.activity = response.activity
        message.contributors = response.contributors
        if (response.contributors) {
          message.stockResearch = response.contributors.length === 1 && response.contributors[0].specialist === 'Company Reporter'
          message.tradeStrategist = response.contributors.length === 1 && response.contributors[0].specialist === 'Trade Strategist'
        }
        message.retest = response.retest
        message.citations = response.citations
        message.coverage = response.coverage
        message.tools = response.tool_results
        message.reading = message.tools?.find(tool => tool.name === 'read_strategy_facts')?.result.strategy_facts
        if (response.httpStatus >= 400 || response.status !== 'ok' || response.error_code === API_LIMIT_REACHED) {
          message.error = response.error_code || `HTTP ${response.httpStatus}`
        }
        const assessment = message.tools?.find(tool => tool.name === 'assess_visible_chart')?.result
        if (assessment?.context) {
          message.assessment = assessment
          if (assessment.status === 'valid') message.previousAssessment = response.previous_assessment
          message.detached = chat !== current.value || (props.presentAssessment
            ? !props.presentAssessment(assessment, capture, revision)
            : !matchesCapture(assessment, capture))
        }
      } catch (error) {
        message.error = error.message
      } finally {
        message.pending = false
        chat.busy = false
        if (live) history.save(selected, chat, message)
        if (chat === current.value) {
          if (selected === 'desk') emit('busy', false)
          await scrollToLatest()
        }
      }
    }

    function researchEvidence(message) {
      const tools = (message.tools || []).filter(tool => ['get_reported_earnings', 'get_company_news'].includes(tool.name))
      if (!tools.length) return null
      const sections = tools.map(({ name, result }) => {
        const label = name === 'get_company_news' ? 'Company news' : 'Earnings and filings'
        const status = { unavailable: 'Unavailable', empty: 'No results', stale: 'Cached results',
          partial: 'Some data unavailable', tool_error: 'Unavailable' }[result.status]
        const timestamp = result.fetched_at && inlineDate(formatEasternTimestamp(result.fetched_at))
        const quarter = result.quarter
        return h('section', [
          h('p', [result.ticker || message.ticker, label, status, timestamp && `Checked ${timestamp}`].filter(Boolean).join(' · ')),
          result.error_code === 'massive_key_not_configured' ? h('p', 'Massive news access is not configured.') : null,
          quarter ? h('p', [`Quarter ended ${inlineDate(formatEasternTimestamp(quarter.period_end))}`,
            quarter.revenue ? `Revenue ${compactUsd.format(quarter.revenue.value)}${quarter.revenue.basis === 'reported' ? '' : ' (derived from SEC filings)'}` : 'Revenue unavailable',
            quarter.diluted_eps ? `GAAP diluted EPS ${usd.format(quarter.diluted_eps.value)}` : 'Quarterly diluted EPS unavailable',
          ].join(' · ')) : null,
          result.sources?.length ? h('ul', result.sources.map(source => h('li', { key: source.url }, [
            h('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer' }, source.title),
            h('small', [source.publisher, (source.published_at || source.filed_on) && formatEasternTimestamp(source.published_at || source.filed_on)]
              .filter(Boolean).join(' · ')),
          ]))) : null,
        ])
      })
      return h('details', { class: 'desk-research-evidence' }, [h('summary', 'Sources'), ...sections])
    }

    function strategyEvidence({ citations = [], coverage }) {
      if (!coverage) return null
      const status = coverage.index_available
        ? `${coverage.indexed_books} of ${coverage.total_books} book PDFs indexed`
        : 'Book index temporarily unavailable'
      const kinds = { book: 'Indexed book', book_note: 'Arbitrade book notes', supplement: 'Supplemental source' }
      return h('details', { class: 'desk-research-evidence' }, [
        h('summary', `Sources · ${status}`),
        citations.length ? h('ul', citations.map(source => h('li', { key: source.number }, [
          `[${source.number}] ${source.author} · `,
          source.url ? h('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer' }, source.title) : source.title,
          h('small', `${kinds[source.kind]} · ${source.locator}`),
        ]))) : h('p', 'No sources cited for this reply.'),
      ])
    }

    function turn(message) {
      if (message.kind === 'voice') return h('details', { key: message.id, class: 'desk-saved-voice', open: message.id === finishedVoice.value }, [
        h('summary', 'Voice conversation'),
        message.status ? h('p', { class: 'fine-print' }, apiErrorText(message.status)) : null,
        ...message.captions.map(part => h(ChatBubble, { speaker: part.speaker, text: formatVoiceCaption(part.text, part.speaker) })),
        ...voiceEvidence(message.tools),
      ])

      const facts = message.assessment && decisionDetails(message.assessment)
      const context = message.assessment?.context
      const freshness = context?.market_status === 'closed' ? 'Regular session closed'
        : context?.market_status === 'closed_older_chart' ? 'Older chart'
          : context?.is_stale ? 'Stale or historical data' : 'Fresh data'
      const prior = message.previousAssessment && decisionDetails(message.previousAssessment)
      const contributors = message.contributors
      const owners = [...new Set(contributors?.map(part => part.specialist))]
      const chartTools = message.tools?.filter(tool => !['get_reported_earnings', 'get_company_news'].includes(tool.name))
      const text = message.stockResearch && !message.question.toLowerCase().startsWith('/check-earnings') ? message.answer?.replace(/\[([^\[\]\n]+)\]\([^\s()]+\)/g, '$1') : message.answer
      const chartResults = chartTools?.length && !message.tradeStrategist && !message.stockResearch ? h('details', { class: 'desk-chat-tools' }, [
        h('summary', 'Tools and results'),
        message.reading ? h('p', { class: 'desk-chat-assessment' }, strategyReading(message.reading)) : null,
        facts ? h('div', { class: 'desk-chat-assessment' }, [
          prior ? h('p', { class: 'desk-chat-previous' }, [`Earlier · ${prior.chart}`,
            prior.choice, prior.probability && `Returned probability · ${prior.probability}`].filter(Boolean).join(' · ')) : null,
          message.assessment.strategy_facts ? h('p', strategyReading(message.assessment.strategy_facts)) : null,
          message.assessment.agrees_with_strategy === false ? h('p', 'Model choice differs from the rule action.') : null,
          h('p', [facts.chart, freshness, context.volume_status === 'visible' && 'Volume visible'].filter(Boolean).join(' · ')),
          h('p', [facts.choice || 'Chart decision unavailable', facts.probability && `Returned probability · ${facts.probability}`].filter(Boolean).join(' · ')),
          message.detached || message.revision !== props.market.chartRevision
            ? h('p', { class: 'fine-print' }, 'Result for an earlier chart snapshot.') : null,
        ]) : null,
        ...chartTools.map(tool => h('div', [
          h('p', [h('code', tool.name), ` · ${tool.result.status}`]),
          tool.result.error_code && tool.result.error_code !== API_LIMIT_REACHED
            ? h('p', { role: 'status' }, tool.result.error_code) : null,
          h('pre', JSON.stringify(tool.result, null, 2)),
        ])),
      ]) : null
      return h('article', { key: message.id, class: 'desk-chat-turn' }, [
        message.session && !props.decisionId ? h('p', { class: 'fine-print' }, message.session) : null,
        h(ChatBubble, { class: 'desk-chat-question', speaker: 'You', text: message.question }),
        message.pending ? h(ChatTypingIndicator) : null,
        message.interrupted ? h('p', { class: 'fine-print' }, 'The reply was interrupted.') : null,
        message.activity ? activityDetails(message.activity, chartResults) : chartResults,
        text ? h(ChatBubble, { class: 'desk-chat-answer',
          speaker: contributors ? owners.join(' · ') || 'Orchestrator' : message.tradeStrategist ? 'Trade Strategist' : message.stockResearch ? 'Company Reporter' : 'Assistant',
          text, markdown: true }) : null,
        message.retest ? h(RetestAction, { proposal: message.retest }) : null,
        message.error ? h('p', { role: 'alert' }, apiErrorText(message.error, message.error === 'routing_unavailable'
          ? 'The assistant couldn’t route this message.'
          : `Assistant request failed · ${message.error}`)) : null,
        message.error && canResearch.value && message === current.value.messages.at(-1)
          ? h('button', { type: 'button', disabled: current.value.busy, onClick: () => send(null, message) }, 'Try again') : null,
        contributors?.length > 1 ? h('details', { class: 'desk-research-evidence' }, [
          h('summary', 'Specialist findings'),
          ...contributors.map(part => h('section', [
            h('strong', [part.specialist, part.ticker].filter(Boolean).join(' · ')),
            part.chart_cutoff ? h('small', 'Chart cutoff · ' + formatEasternTimestamp(part.chart_cutoff)) : null,
            h('p', part.answer),
          ])),
        ]) : null,
        strategyEvidence(message),
        researchEvidence(message),
      ])
    }

    function composer() {
      const chat = current.value
      return h(ChatComposer, {
        inputId: props.idPrefix + '-question', label: 'Message for Desk Assistant', multiline: true,
        placeholder: props.decisionId ? (chat.messages.length ? 'Ask a follow-up…' : 'Ask a question…')
          : props.sessionLabel ? 'Ask why the strategy acted on this signal' : 'Ask about a rule or request a chart assessment',
        modelValue: chat.question, 'onUpdate:modelValue': value => { chat.question = value },
        sendDisabled: chat.busy || props.decisionBusy, onSubmit: send, dictationContext: chat,
        onFocus: () => { if (props.decisionId) emit('pin', props.decisionId) },
      }, {
        voice: () => props.decisionId ? h('button', { class: 'composer-icon voice-call', 'aria-label': 'Voice',
          disabled: microphoneUse.value === 'dictation',
          title: 'Voice chat', type: 'button', onClick: () => {
          emit('pin', props.decisionId)
          emit('voice', props.decisionId)
        } }, controlIcon('voice')) : null,
      })
    }

    function liveComposer(call, voiceActive) {
      return h(ChatComposer, {
        inputId: props.idPrefix + '-question', label: strategist.value ? 'Message for Trade Strategist' : 'Message for Desk Assistant',
        multiline: true, placeholder: strategist.value ? 'Ask about a strategy…'
          : research.value ? `Ask about ${props.market.symbol}…` : undefined,
        modelValue: current.value.question, 'onUpdate:modelValue': value => { current.value.question = value },
        sendDisabled: current.value.busy || (agent.value === 'desk' && props.decisionBusy), voiceActive, onSubmit: send,
        dictationContext: current.value,
      }, { voice: () => call })
    }

    function agentPicker() {
      return h('select', { class: 'desk-agent-select', 'aria-label': 'Choose agent', value: agent.value, onChange: event => {
        chosen.value = event.target.value
        try { sessionStorage.setItem('arbitrade-desk-agent', chosen.value) } catch {}
        if (!window.matchMedia('(max-width: 700px)').matches) resizeChat(true, '.chat-composer-field')
        scrollToLatest()
      } }, Object.entries(agentLabels).map(([key, label]) => h('option', { value: key }, label)))
    }

    function voiceEvidence(tools) {
      return [
        researchEvidence({ tools }),
        ...tools.filter(tool => tool.name === 'ask_trade_strategist').map(tool => strategyEvidence(tool.result)),
        ...tools.filter(tool => tool.name === 'ask_desk').map(({ result }) => h('div', [
          activityDetails(result.activity, null, true),
          result.retest ? h(RetestAction, { proposal: result.retest }) : null,
          strategyEvidence(result), researchEvidence({ tools: result.tool_results }),
        ])),
      ]
    }

    function pastChats() {
      const owner = agent.value
      const past = history.older(owner)
      if (!past.length) return null
      return h('details', { key: owner + (current.value.id || ''), class: 'desk-past-chats' }, [
        h('summary', 'Past chats'),
        h('ul', past.map(chat => h('li', { key: chat.id }, [
          h('button', { type: 'button', onClick: () => {
            voiceVersion.value++
            history.select(owner, chat)
            scrollToLatest()
          } }, [
            h('span', chat.messages[0].question || 'Voice conversation'),
            h('small', formatEasternTimestamp(new Date(chat.messages.at(-1).createdAt).toISOString())),
          ]),
        ]))),
      ])
    }

    function heading() {
      if (canResearch.value) return h('div', { class: 'desk-chat-title desk-agent-title' }, [
        h('button', { type: 'button', class: 'desk-chat-toggle desk-agent-gem', 'aria-expanded': expanded.value,
          'aria-label': 'Desk Assistant', title: expanded.value ? 'Collapse chat' : 'Expand chat', onClick: toggleChat },
        h('span', { class: 'chat-diamond' }, aiDiamond(22))),
        h('div', [
          h('h2', { id: props.idPrefix + '-title', 'aria-label': expanded.value ? undefined : 'Desk Assistant' },
            expanded.value ? agentLabels[agent.value] : agentPicker()),
          props.chartLabel ? h('p', {
            class: 'desk-session', style: { visibility: strategist.value ? 'hidden' : undefined },
          }, props.chartLabel) : null,
        ]),
        h('button', { type: 'button', class: 'desk-chat-collapse', 'aria-expanded': expanded.value,
          'aria-label': expanded.value ? 'Collapse chat' : 'Expand chat',
          onClick: () => expanded.value ? resizeChat(false, '.desk-agent-gem') : toggleChat() }, controlIcon('chevron')),
      ])
      const name = h('h2', { id: props.idPrefix + '-title' }, props.showVoice
        ? h('button', { type: 'button', class: 'desk-chat-toggle', 'aria-expanded': expanded.value, onClick: toggleChat }, 'Desk Assistant')
        : 'Desk Assistant')
      const label = props.chartLabel ? h('div', [name, h('p', { class: 'desk-session' }, props.chartLabel)]) : name
      return props.showVoice ? h('div', { class: 'desk-chat-title' }, [
        expanded.value ? null : h('span', { class: 'chat-diamond' }, aiDiamond(22)),
        label,
        h('span', { class: 'desk-chat-chevron' }, controlIcon('chevron')),
      ]) : label
    }

    function messageLog() {
      return h('div', { class: 'desk-chat-log', ref: transcript, role: 'log', 'aria-label': 'Desk Assistant messages' },
        current.value.messages.map(turn))
    }

    return () => h('section', { ref: frame, class: ['desk-chat', props.showVoice && 'chart-chat', props.decisionId && 'paper-chat'],
      'data-expanded': expanded.value || undefined, 'data-decision-id': props.decisionId, 'aria-label': 'Desk Assistant' }, [
      h('div', { class: 'desk-chat-heading' }, [
        expanded.value && !canResearch.value ? h('button', { type: 'button', class: 'control-icon desk-chat-back', title: 'Back to AI tools',
          'aria-label': 'Back to AI tools', onClick: () => resizeChat(false, '.desk-chat-toggle') }, controlIcon('back')) : null,
        heading(),
        (current.value.messages.length || current.value.id && canResearch.value) ? h('button', { type: 'button', class: 'control-icon', title: 'New chat', 'aria-label': 'New chat', onClick: newChat }, controlIcon('compose')) : null,
      ]),
      expanded.value && ['desk', 'orchestrator'].includes(agent.value) ? slots.assessmentMode?.() : null,
      expanded.value && canResearch.value ? pastChats() : null,
      expanded.value && canResearch.value && history.warning.value ? h('p', { role: 'status' }, history.warning.value) : null,
      props.sessionLabel ? h('p', { class: 'desk-session' }, props.sessionLabel) : null,
      !props.showVoice && current.value.messages.length ? messageLog() : null,
      props.showVoice ? h(VoicePanel, {
        key: voiceVersion.value, ref: voice, market: props.market, research: research.value, strategist: strategist.value,
        orchestrator: agent.value === 'orchestrator', voiceDesk: canResearch.value ? voiceDesk : undefined, onSession: voiceSession,
      }, {
        history: messageLog,
        evidence: ({ tools }) => voiceEvidence(tools),
        default: ({ details, call, active, historyInPanel }) => [
          historyInPanel ? null : messageLog(), details, liveComposer(call, active),
        ],
      }) : composer(),
    ])
  },
}
