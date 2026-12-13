import { h, Transition } from 'vue'
import { renderChatMarkdown } from './chat-markdown.js'

export function ChatTypingIndicator() {
  return h('div', { class: 'chat-bubble incoming chat-typing', role: 'status' }, [
    h('span', { class: 'sr-only' }, 'Assistant is typing'),
    ...[0, 1, 2].map(dot => h('span', { key: dot, class: 'chat-typing-dot', 'aria-hidden': 'true' })),
  ])
}

export default {
  inheritAttrs: false,
  props: { speaker: String, text: String, markdown: Boolean },
  setup(props, { attrs }) {
    return () => h(Transition, { name: 'bubble', appear: true }, {
      default: () => h(props.markdown ? 'div' : 'p', {
        ...attrs,
        class: [attrs.class, 'chat-bubble', props.speaker === 'You' ? 'outgoing' : 'incoming',
          { 'chat-markdown': props.markdown }],
        'data-speaker': props.speaker, 'aria-description': props.speaker,
      }, props.markdown ? renderChatMarkdown(props.text ?? '') : props.text),
    })
  },
}
