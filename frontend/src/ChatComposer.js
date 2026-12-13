import { h, ref, Transition } from 'vue'
import { controlIcon } from './control-icon.js'
import { useDictation } from './dictation.js'
import { useSlashSkillMenu } from './SlashSkillMenu.js'

const maxDraftLength = 2000
const caretOffset = input => input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd

function sendIcon() {
  return h('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, [
    h('path', { fill: 'currentColor', d: 'M2 10.4 21.5 3l-3.6 18-6.2-4.8-3.3 3 .5-5.2 9-8.1-11 7.1z' }),
  ])
}

export default {
  props: {
    modelValue: { type: String, default: '' }, inputId: String, label: String, multiline: Boolean,
    placeholder: { type: String, default: 'Ask anything…' },
    disabled: Boolean, sendDisabled: Boolean, voiceActive: Boolean, dictationContext: Object,
  },
  emits: ['update:modelValue', 'submit', 'focus'],
  setup(props, { emit, slots }) {
    const skills = useSlashSkillMenu(() => props.modelValue, value => emit('update:modelValue', value),
      () => props.disabled)
    const form = ref(null)
    let lastCaret
    const canSubmit = () => !props.disabled && !props.sendDisabled && !props.voiceActive

    function rememberCaret(input) {
      lastCaret = { value: input.value, offset: caretOffset(input), context: props.dictationContext }
    }

    function insertDictation(text, send) {
      const input = form.value?.querySelector('.chat-composer-field')
      const value = props.modelValue
      let offset = value.length
      if (input && input === document.activeElement) offset = caretOffset(input)
      else if (lastCaret?.value === value && lastCaret.context === props.dictationContext) offset = lastCaret.offset
      const before = value.slice(0, offset)
      const after = value.slice(offset)
      const leftSpace = before && !/\s$/.test(before) ? ' ' : ''
      const rightSpace = after && !/^[\s,.;:!?…)\]}，。！？、：；]/.test(after) ? ' ' : ''
      const remaining = maxDraftLength - value.length - leftSpace.length - rightSpace.length
      if (remaining <= 0) return 'The draft is full.'
      const spoken = text.slice(0, remaining).replace(/[\ud800-\udbff]$/, '')
      if (!spoken) return 'The draft is full.'
      const insertion = leftSpace + spoken + rightSpace
      const updated = before + insertion + after
      if (input?.value === value) {
        input.setRangeText(insertion, offset, offset, 'end')
        rememberCaret(input)
      }
      emit('update:modelValue', updated)
      if (send && spoken !== text) return 'Draft limit reached. Review before sending.'
      if (send && canSubmit() && updated.trim() !== '/') {
        emit('submit')
        return ''
      }
      return 'Dictation added'
    }

    const dictation = useDictation(form, () => !props.disabled && !props.voiceActive,
      () => props.dictationContext, insertDictation)
    const draft = () => props.modelValue.trim()
    const canSend = () => canSubmit() && (dictation.phase.value === 'recording' ||
      (!dictation.busy.value && !!draft() && draft() !== '/'))

    function submit(event) {
      event.preventDefault()
      if (!canSend()) return
      if (dictation.phase.value === 'recording') dictation.stopAndSend()
      else emit('submit')
    }

    return () => {
      const field = skills.fieldAttrs()
      const recording = dictation.phase.value === 'recording'
      const micLabel = recording ? 'Stop dictation' : 'Start dictation'
      return [h('form', { ref: form, class: 'chat-composer', onSubmit: submit }, [
        h(props.multiline ? 'textarea' : 'input', {
          class: 'chat-composer-field', id: props.inputId, 'aria-label': props.label,
          rows: props.multiline ? 1 : undefined, maxlength: maxDraftLength, value: props.modelValue,
          placeholder: props.placeholder, disabled: props.disabled,
          ...field,
          onFocus: () => { field.onFocus(); emit('focus') },
          onBlur: event => { rememberCaret(event.target); field.onBlur(event) },
          onKeydown: event => {
            if (skills.keydown(event)) return
            if (props.multiline && event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
              event.preventDefault()
              event.currentTarget.form.requestSubmit()
            }
          },
        }),
        dictation.mobile.value ? h('button', { type: 'button', class: ['composer-icon', 'dictation-mic', recording && 'recording'],
          title: micLabel, 'aria-label': micLabel, disabled: dictation.disabled.value, onClick: dictation.toggle,
        }, controlIcon(recording ? 'stop' : 'mic')) : null,
        h('div', { class: 'chat-composer-action' }, [h(Transition, {
          name: 'composer-pop',
          onBeforeLeave: button => {
            button.inert = true
            button.setAttribute('aria-hidden', 'true')
          },
          onBeforeEnter: button => {
            button.inert = false
            button.removeAttribute('aria-hidden')
          },
        }, { default: () => props.voiceActive || (!dictation.busy.value && !draft())
          ? slots.voice?.()
          : h('button', { key: 'send', class: 'composer-icon', 'aria-label': 'Send', title: 'Send', type: 'submit',
            disabled: !canSend() }, sendIcon()) })]),
        skills.menu(),
      ]), dictation.mobile.value ? h('div', { class: 'dictation-status', hidden: !dictation.status.value }, [
        h('span', { role: 'status', 'aria-live': 'polite' }, dictation.status.value),
        dictation.retry.value ? h('button', { type: 'button', class: 'text-button', disabled: dictation.disabled.value,
          onClick: dictation.retryRecording }, 'Retry dictation') : null,
      ]) : null]
    }
  },
}
