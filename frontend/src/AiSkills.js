import { h, nextTick, ref } from 'vue'
import { refreshSkills, skillList, skillLoadFailed, updateSavedSkill } from './skill-list.js'

const icons = {
  next: 'M9 18l6-6-6-6',
  back: 'M19 12H5m7-7-7 7 7 7',
  add: 'M12 5v14M5 12h14',
  edit: 'M14 6l4 4M4 20l5-1L20 8l-4-4L5 15z',
  delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5',
}

function icon(name) {
  return h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.65, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  h('path', { d: icons[name] }))
}

async function requestSkills(path = '', method = 'GET', skill) {
  const response = await fetch('/api/skills' + path, {
    method, ...(skill ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(skill) } : {}),
    cache: 'no-store',
  })
  if (!response.ok) {
    const messages = { 409: 'This command already exists.', 404: 'This skill no longer exists.',
      422: 'Enter a valid command and a prompt.' }
    throw new Error(messages[response.status] || 'Skills could not be saved. Try again.')
  }
  return response.status === 204 ? null : response.json()
}

export default {
  props: { slide: Function },
  setup(props) {
    const open = ref(false)
    const entry = ref(null)
    const back = ref(null)
    const add = ref(null)
    const dialog = ref(null)
    const editor = ref(null)
    const command = ref('')
    const prompt = ref('')
    const saving = ref(false)
    const error = ref('')
    let homeScroll = []

    function navigate(toSkills) {
      return props.slide(toSkills ? -1 : 1, () => showPage(toSkills))
    }

    async function showPage(toSkills) {
      if (toSkills) {
        homeScroll = [entry.value.closest('#rail-content'), entry.value.closest('#desk')]
          .filter(Boolean).map(element => [element, element.scrollTop])
        open.value = true
        void refreshSkills()
      } else {
        open.value = false
      }
      await nextTick()
      for (const [element, top] of homeScroll) element.scrollTop = toSkills ? 0 : top
      const target = toSkills ? back.value : entry.value
      target?.focus({ preventScroll: true })
    }

    async function showEditor(action, skill) {
      error.value = ''
      editor.value = { action, skill }
      command.value = skill?.command ?? ''
      prompt.value = skill?.prompt ?? ''
      await nextTick()
      dialog.value?.showModal()
      // Cancel receives initial focus for deletion.
      dialog.value?.querySelector(action === 'delete' ? 'button' : skill?.builtin ? 'textarea' : 'input')?.focus()
    }

    async function save() {
      if (saving.value) return
      const { action, skill } = editor.value
      const deleting = action === 'delete'
      const raw = command.value.trim().toLowerCase().replace(/^\//, '')
      if (!deleting && (!/^[a-z0-9][a-z0-9_-]{0,30}$/.test(raw) || !prompt.value.trim())) {
        error.value = 'Enter a command using letters, numbers, hyphens or underscores, and a prompt.'
        return
      }
      saving.value = true
      error.value = ''
      try {
        const updated = await requestSkills(skill ? '/' + skill.id : '', deleting ? 'DELETE' : skill ? 'PUT' : 'POST',
          deleting ? undefined : { command: '/' + raw, prompt: prompt.value })
        updateSavedSkill(updated?.id ?? skill.id, updated)
        dialog.value.close()
        if (deleting) add.value?.focus({ preventScroll: true })
      } catch (failure) {
        error.value = failure.message
      } finally {
        saving.value = false
      }
    }

    function button(action, label, run, options = {}) {
      return h('button', { type: 'button', 'aria-label': label, title: label, onClick: run, ...options }, icon(action))
    }

    function editDialog() {
      const deleting = editor.value?.action === 'delete'
      const title = deleting ? 'Delete skill?' : editor.value?.skill ? 'Edit skill' : 'Add skill'
      return h('dialog', { ref: dialog, class: 'ai-skill-dialog', 'aria-labelledby': 'ai-skill-dialog-title',
        onCancel: event => { if (saving.value) event.preventDefault() } },
      h('form', { onSubmit: event => { event.preventDefault(); void save() } }, [
        h('h3', { id: 'ai-skill-dialog-title' }, title),
        deleting ? h('p', ['Delete ', h('code', editor.value.skill.command), ' from Skills?']) : [
          h('label', ['Command', h('input', { value: command.value, maxlength: 32, placeholder: '/command',
            readonly: editor.value?.skill?.builtin,
            required: true, disabled: saving.value, onInput: event => { command.value = event.target.value } })]),
          h('label', ['Prompt', h('textarea', { value: prompt.value, rows: 5, maxlength: 20000,
            required: true, disabled: saving.value, onInput: event => { prompt.value = event.target.value } })]),
        ],
        error.value ? h('p', { role: 'alert' }, error.value) : null,
        h('div', { class: 'ai-skill-dialog-actions' }, [
          h('button', { type: 'button', disabled: saving.value, onClick: () => dialog.value.close() }, 'Cancel'),
          h('button', { type: 'submit', disabled: saving.value, class: deleting ? 'ai-skill-delete' : 'primary' },
            deleting ? 'Delete skill' : 'Save skill'),
        ]),
      ]))
    }

    return () => open.value ? h('section', { class: 'ai-skills-page', 'aria-labelledby': 'ai-skills-title' }, [
      h('header', { class: 'ai-skills-header' }, [
        h('button', { ref: back, class: 'ai-skills-back', type: 'button', 'aria-label': 'Back to AI tab',
          onClick: () => navigate(false) }, icon('back')),
        h('h2', { id: 'ai-skills-title' }, 'Skills'),
        button('add', 'Add skill', () => showEditor('add'), { ref: add, disabled: !skillList.value }),
      ]),
      h('div', { class: 'ai-skills-sheet' }, !skillList.value ? skillLoadFailed.value ? h('div', { class: 'ai-skills-error' }, [
          h('p', { role: 'alert' }, 'Skills could not be loaded.'),
          h('button', { type: 'button', onClick: () => refreshSkills(true) }, 'Retry'),
        ]) : h('p', { role: 'status' }, 'Loading skills…') : skillList.value.length ? [
          h('div', { class: 'ai-skills-columns', 'aria-hidden': 'true' }, [h('span', 'Command'), h('span', 'Prompt')]),
          h('ul', { class: 'ai-skills-list', 'aria-label': 'Saved skills' }, skillList.value.map(skill =>
            h('li', { key: skill.id, class: 'ai-skill-row' }, [
              h('code', { class: 'ai-skill-command' }, skill.command),
              h('div', { class: 'ai-skill-prompt-inset' }, h('div', {
                class: 'ai-skill-prompt', tabindex: 0, role: 'region', 'aria-label': 'Prompt for ' + skill.command,
              }, skill.prompt)),
              skill.fixed ? null : h('div', { class: 'ai-skill-actions' }, [
                button('edit', 'Edit skill ' + skill.command, () => showEditor('edit', skill)),
                button('delete', 'Delete skill ' + skill.command, () => showEditor('delete', skill)),
              ]),
            ]))),
        ] : h('p', { role: 'status' }, 'No skills yet.')),
      editDialog(),
    ]) : h('button', { ref: entry, class: 'ai-skills-entry', type: 'button', onClick: () => navigate(true) },
      [h('span', 'Skills'), icon('next')])
  },
}
