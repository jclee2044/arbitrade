import { computed, h, nextTick, ref, Teleport, watch } from 'vue'
import { refreshSkills, skillList, skillLoadFailed } from './skill-list.js'

const commandDraft = /^\/([a-z0-9_-]*)$/i
let nextListId = 0

export function useSlashSkillMenu(draft, insert, disabled = () => false) {
  const field = ref(null)
  const popup = ref(null)
  const list = ref(null)
  const focused = ref(false)
  const dismissed = ref(false)
  const active = ref(0)
  const listId = 'slash-skills-' + ++nextListId
  const query = computed(() => draft().match(commandDraft)?.[1].toLowerCase())
  const open = computed(() => focused.value && !dismissed.value && !disabled() && query.value !== undefined)
  const matches = computed(() => open.value
    ? (skillList.value ?? []).filter(skill => (skill.command !== '/check-earnings' || skill.fixed) &&
        skill.command.includes(query.value)) : [])

  function dismiss() {
    dismissed.value = true
  }

  function placeMenu() {
    if (!field.value || !popup.value) return
    const anchor = (field.value.closest('.chat-composer') || field.value).getBoundingClientRect()
    const viewport = window.visualViewport
    const top = (viewport?.offsetTop ?? 0) + 8
    const bottom = top + (viewport?.height ?? window.innerHeight) - 16
    const above = anchor.top - top - 6
    const below = bottom - anchor.bottom - 6
    const showAbove = above >= Math.min(268, below)
    const style = popup.value.style
    style.visibility = !anchor.width || anchor.bottom <= top || anchor.top >= bottom ? 'hidden' : 'visible'
    style.left = anchor.left + 'px'
    style.width = anchor.width + 'px'
    style.maxHeight = Math.max(0, showAbove ? above : below) + 'px'
    style.top = (showAbove ? anchor.top - 6 : anchor.bottom + 6) + 'px'
    style.translate = showAbove ? '0 -100%' : ''
  }

  watch(open, (opened, _, onCleanup) => {
    if (!opened) return
    const controller = new AbortController()
    let frame
    const followComposer = () => {
      placeMenu()
      frame = requestAnimationFrame(followComposer)
    }
    const outside = event => {
      if (event.target !== field.value && !popup.value?.contains(event.target)) dismiss()
    }
    document.addEventListener('pointerdown', outside, { capture: true, signal: controller.signal })
    void refreshSkills()
    frame = requestAnimationFrame(followComposer)
    onCleanup(() => {
      controller.abort()
      cancelAnimationFrame(frame)
    })
  }, { flush: 'post' })

  watch(matches, () => {
    active.value = 0
    if (list.value) list.value.scrollTop = 0
  })

  async function select(skill) {
    dismiss()
    const input = field.value
    const value = skill.command + ' '
    insert(value)
    await nextTick()
    if (!input?.isConnected) return
    if (document.activeElement !== input) input.focus({ preventScroll: true })
    input.setSelectionRange(value.length, value.length)
  }

  function keydown(event) {
    if (event.key === 'Tab') dismiss()
    if (!open.value || event.isComposing || event.keyCode === 229) return false
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (matches.value.length) void select(matches.value[active.value])
    } else if (matches.value.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault()
      const offset = event.key === 'ArrowDown' ? 1 : -1
      active.value = Math.max(0, Math.min(matches.value.length - 1, active.value + offset))
      const option = list.value?.children[active.value]
      if (option) {
        const row = option.getBoundingClientRect()
        const bounds = list.value.getBoundingClientRect()
        if (row.bottom > bounds.bottom) list.value.scrollTop += row.bottom - bounds.bottom
        if (row.top < bounds.top) list.value.scrollTop += row.top - bounds.top
      }
    } else {
      return false
    }
    return true
  }

  const optionId = skill => listId + '-' + skill.id
  const fieldAttrs = () => ({
    ref: field,
    'aria-autocomplete': 'list',
    'aria-controls': open.value ? listId : undefined,
    'aria-activedescendant': matches.value[active.value] ? optionId(matches.value[active.value]) : undefined,
    onFocus: () => { focused.value = true; dismissed.value = false },
    onBlur: event => {
      if (!popup.value?.contains(event.relatedTarget)) focused.value = false
    },
    onClick: () => { dismissed.value = false },
    onInput: event => { dismissed.value = false; insert(event.target.value) },
  })

  function menu() {
    if (!open.value) return null
    const count = matches.value.length
    return h(Teleport, { to: 'body' }, h('div', { ref: popup, class: 'slash-skill-menu' }, [
      h('header', { class: 'slash-skill-header' }, [
        h('strong', 'Skills'),
        count ? h('span', count + (count === 1 ? ' skill' : ' skills')) : null,
      ]),
      h('div', { ref: list, id: listId, class: 'slash-skill-list', role: 'listbox',
        'aria-label': 'Skills', hidden: !count }, matches.value.map((skill, index) =>
        h('button', { key: skill.id, id: optionId(skill), type: 'button', tabindex: -1, role: 'option',
          'aria-selected': active.value === index, onMousedown: event => event.preventDefault(),
          onClick: () => select(skill) }, [
          h('code', { title: skill.command }, skill.command),
          h('span', { class: 'slash-skill-description', title: skill.description }, skill.description),
        ]))),
      count ? null : h('p', { class: 'slash-skill-status', role: 'status' }, skillList.value
        ? 'No matching skills' : skillLoadFailed.value ? 'Skills could not be loaded' : 'Loading skills…'),
    ]))
  }

  return { fieldAttrs, keydown, menu }
}
