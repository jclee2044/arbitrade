import { h } from 'vue'

export function aiDiamond(size) {
  return h('picture', { class: 'ai-diamond' }, [
    h('source', {
      media: '(prefers-reduced-motion: no-preference)',
      srcset: '/brand/arbitrade-diamond-spin.png',
    }),
    h('img', { src: '/brand/arbitrade-diamond.svg', alt: '', width: size, height: size }),
  ])
}
