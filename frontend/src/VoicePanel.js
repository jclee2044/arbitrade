import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChatBubble from './ChatBubble.js'
import { controlIcon } from './control-icon.js'
import { VoiceConnection } from './voice-connection.js'
import { formatEastern, formatEasternTimestamp } from './chart-data.js'

const sessionPhases = new Set(['requesting', 'connecting', 'active', 'ending'])

export default {
  emits: ['session'],
  setup(_, { emit, expose, slots }) {
    const choices = ref([])
    const selected = ref('')
    const record = ref(null)
    const phase = ref('idle')
    const message = ref('')
    const mic = ref(false)
    const audio = ref(null)
    const callButton = ref(null)
    const captions = ref([])
    const mode = ref('')
    const error = ref('')
    const visible = ref(false)
    const chooser = ref(false)
    const playbackBlocked = ref(false)
    const loading = ref(false)
    const busy = computed(() => sessionPhases.has(phase.value))
    let connection, retry, selectionVersion = 0, disposed = false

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
        if (!selected.value && items.length) selected.value = items[0].id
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

    function start() {
      chooser.value = false
      playbackBlocked.value = false
      error.value = ''
      captions.value = []
      connection = new VoiceConnection(audio.value, state => {
        if (disposed) return
        if (state.playbackBlocked !== undefined) playbackBlocked.value = state.playbackBlocked
        if (state.phase !== undefined) phase.value = state.phase
        if (state.message !== undefined) message.value = state.message
        if (state.microphone !== undefined) mic.value = state.microphone
        if (state.record) record.value = state.record
        if (state.providerMode) mode.value = state.providerMode
      }, fragment => {
        if (disposed || !fragment.delta) return
        const last = captions.value.at(-1)
        const turn = fragment.itemId
          ? captions.value.find(item => item.itemId === fragment.itemId && item.speaker === fragment.speaker)
          : last?.speaker === fragment.speaker ? last : null
        if (turn) turn.text += fragment.delta
        else captions.value.push({ speaker: fragment.speaker, itemId: fragment.itemId, text: fragment.delta })
      })
      return connection.start(selected.value)
    }

    function toggleCall() {
      visible.value = true
      if (busy.value) return connection.end()
      if (record.value) return start()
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
      callButton.value?.scrollIntoView({ block: 'nearest' })
      callButton.value?.focus({ preventScroll: true })
    }

    expose({ selectDecision, focusVoice })
    watch(busy, active => emit('session', active))
    onMounted(load)
    onBeforeUnmount(() => {
      disposed = true
      clearTimeout(retry)
      connection?.cleanup()
    })

    return () => {
      const callLabel = busy.value ? 'End voice' : 'Start voice'
      const status = phase.value === 'active' ? 'Voice connected' : message.value
      const details = h('div', { class: 'voice-panel', hidden: !visible.value }, [
        h('div', { class: 'voice-context' }, [
          h('button', { id: 'voice-selected', type: 'button', class: 'record-toggle', 'data-decision-id': record.value?.decision_id,
            title: record.value ? formatEasternTimestamp(record.value.cutoff) : 'Choose decision',
            'aria-label': chooser.value ? 'Close decision list' : 'Choose decision', 'aria-expanded': chooser.value,
            'aria-controls': 'voice-chooser', disabled: busy.value, onClick: async () => {
              chooser.value = !chooser.value
              if (!chooser.value) return
              load()
              await nextTick()
              document.getElementById('voice-decision')?.focus()
            } }, [
            record.value ? record.value.symbol + ' · ' + formatEasternTimestamp(record.value.cutoff).slice(11, 16) : 'Choose decision',
            controlIcon('chevron'),
          ]),
          h('span', { id: 'voice-microphone', class: mic.value ? 'mic-active' : 'sr-only' }, mic.value ? 'Mic on' : 'Mic off'),
        ]),
        h('div', { id: 'voice-chooser', hidden: !chooser.value }, [
          h('div', { class: 'decision-list-heading' }, [
            h('label', { for: 'voice-decision' }, 'Saved decisions'),
            h('button', { type: 'button', class: 'control-icon', title: 'Reload saved decisions', 'aria-label': 'Reload saved decisions',
              'aria-busy': loading.value, disabled: busy.value || loading.value, onClick: load }, controlIcon('refresh')),
          ]),
          choices.value.length ? h('select', { id: 'voice-decision', value: selected.value, onChange: async event => {
            await selectDecision(event.target.value)
            focusVoice()
          } }, [
            h('option', { value: '', disabled: true }, 'Choose a saved decision'),
            ...choices.value.map(d => h('option', { value: d.id }, `${d.symbol} · ${formatEastern(Date.parse(d.created_at) / 1000)} · ${d.proposal || d.status}`)),
          ]) : h('p', { role: 'status' }, loading.value ? 'Loading decisions…' : error.value ? '' : 'No saved decisions. Review a paper proposal first.'),
        ]),
        h('p', { id: 'voice-status', role: 'status', class: phase.value === 'active' ? 'sr-only' : undefined }, status),
        error.value ? h('p', { role: 'alert' }, error.value) : null,
        h('audio', { ref: audio, autoplay: true, controls: playbackBlocked.value, hidden: !playbackBlocked.value || !busy.value,
          onPlaying: () => { playbackBlocked.value = false }, 'aria-label': 'Voice assistant audio' }),
        h('details', { id: 'voice-transcript', key: selected.value, hidden: !captions.value.length }, [
          h('summary', mode.value === 'mocked' ? 'Transcript · Demo' : 'Transcript'),
          ...captions.value.map((turn, index) => h(ChatBubble, { key: index, speaker: turn.speaker, text: turn.text })),
        ]),
      ])
      const call = h('button', { ref: callButton, type: 'button',
        class: ['composer-icon', 'voice-call', busy.value && 'in-call'],
        title: callLabel, 'aria-label': callLabel, disabled: phase.value === 'ending', onClick: toggleCall,
      }, controlIcon(busy.value ? 'stop' : 'voice'))
      return slots.default({ details, call })
    }
  },
}
