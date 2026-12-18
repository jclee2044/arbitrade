import { h } from 'vue'

const paths = {
  buy: 'M5 15l7-7 7 7',
  sell: 'M5 9l7 7 7-7',
  close: 'M10 4H4v16h6 M9 12h12 M16 7l5 5-5 5',
  cancel: 'M6 6l12 12 M18 6L6 18',
  protect: 'M12 2l8 4v6q0 6-8 10-8-4-8-10V6z M8 11h8 M12 7v8',
  chevron: 'M5 9l7 7 7-7',
  back: 'M19 12H5 M12 5l-7 7 7 7',
  forward: 'M5 12h14 M12 5l7 7-7 7',
  settings: 'M10 2h4l.6 3a7 7 0 0 1 1.9 1.1l2.9-1 2 3.5-2.3 2a7 7 0 0 1 0 2.2l2.3 2-2 3.5-2.9-1a7 7 0 0 1-1.9 1.1l-.6 3h-4l-.6-3a7 7 0 0 1-1.9-1.1l-2.9 1-2-3.5 2.3-2a7 7 0 0 1 0-2.2l-2.3-2 2-3.5 2.9 1A7 7 0 0 1 9.4 5z M15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0z',
  compose: 'M11 5H4v15h15v-8 M10 15l1-4 8-8 3 3-8 8z',
  twinRefresh: 'M3.8 9.5A8.6 8.6 0 0 1 19.9 8.5M15 7.5l5 1.3 1.1-5 M20.2 14.5A8.6 8.6 0 0 1 4.1 15.5M9 16.5l-5-1.3-1.1 5',
  refresh: 'M20 10a8 8 0 1 0-1 8 M20 4v6h-6',
  play: 'M6 3l15 9-15 9z',
  stop: 'M4 4h16v16H4z',
  voice: 'M4 10v4 M9.3 4v16 M14.7 6v12 M20 10v4',
  mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3 M9 22h6',
}

export function controlIcon(name) {
  const solid = name === 'play' || name === 'stop'
  return h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': 'true',
    fill: solid ? 'currentColor' : 'none', stroke: solid ? 'none' : 'currentColor',
    'stroke-width': name === 'voice' ? 2.7 : 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  }, [h('path', { d: paths[name] })])
}
