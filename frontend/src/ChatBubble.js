import { h, Transition } from 'vue'

export default {
  inheritAttrs: false,
  props: { speaker: String, text: String },
  setup(props, { attrs }) {
    return () => h(Transition, { name: 'bubble', appear: true }, {
      default: () => h('p', {
        ...attrs, class: [attrs.class, 'chat-bubble', props.speaker === 'You' ? 'outgoing' : 'incoming'],
        'data-speaker': props.speaker, 'aria-description': props.speaker,
      }, props.text),
    })
  },
}
