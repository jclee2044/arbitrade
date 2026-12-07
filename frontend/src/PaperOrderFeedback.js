import { h, ref, watch } from 'vue'
import { controlIcon } from './control-icon.js'
import './paper-order-feedback.css'

export default {
  props: { paper: Object },
  setup(props) {
    const { paper } = props
    const dialog = ref(null)
    watch(() => paper.error, error => {
      if (error && !dialog.value.open) dialog.value.showModal()
      if (!error && dialog.value.open) dialog.value.close()
    }, { flush: 'post' })

    return () => [
      h('dialog', {
        ref: dialog, class: 'paper-order-error', 'aria-labelledby': 'paper-error-title',
        'aria-describedby': 'paper-error-details', onCancel: event => {
          event.preventDefault()
          paper.dismissError()
        },
      }, paper.error ? [
        h('h2', { id: 'paper-error-title' }, paper.error.title),
        h('div', { id: 'paper-error-details' }, [
          ...paper.error.details.map(detail => h('p', detail)),
          paper.error.command ? h('p', 'Retry checks the same request without placing a duplicate.') : null,
        ]),
        h('div', { class: 'paper-error-actions' }, [
          h('button', { type: 'button', autofocus: true, onClick: paper.dismissError }, 'Dismiss'),
          paper.error.command ? h('button', { type: 'button', class: 'primary', onClick: paper.retry }, 'Retry') : null,
        ]),
      ] : []),
      h('div', { class: 'paper-fill-region', role: 'status' }, paper.confirmation ? h('div', { class: 'paper-fill-notice' }, [
        h('div', [h('strong', paper.confirmation.length === 1 ? 'Paper order filled' : 'Paper orders filled'),
          ...paper.confirmation.map(detail => h('p', detail))]),
        h('button', { type: 'button', class: 'control-icon', 'aria-label': 'Dismiss fill confirmation',
          onClick: paper.dismissConfirmation }, controlIcon('cancel')),
      ]) : null),
    ]
  },
}
