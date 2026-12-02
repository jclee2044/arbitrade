import { computed, h, ref, shallowRef, watch } from 'vue'

// The ledger is append-only. Older pages stay anchored as new valuations arrive.
export default {
  props: { accountId: String, symbol: String, latestId: Number },
  setup(props, { slots }) {
    const cursors = ref([null])
    const before = computed(() => cursors.value.at(-1))
    const page = shallowRef(null), error = ref(''), retry = ref(0)
    const latest = computed(() => before.value == null ? props.latestId : null)
    watch([before, latest, retry], async ([cursor], _, onCleanup) => {
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      error.value = ''
      const query = new URLSearchParams({ account_id: props.accountId, symbol: props.symbol })
      if (cursor != null) query.set('before', cursor)
      try {
        const response = await fetch('/api/paper/pnl-history?' + query, { signal: controller.signal })
        if (!response.ok) throw Error('P&L history could not be loaded.')
        const next = await response.json()
        if (!controller.signal.aborted) page.value = next
      } catch {
        if (!controller.signal.aborted) error.value = 'P&L history could not be loaded.'
      }
    }, { immediate: true })
    function changePage(next) {
      page.value = null
      if (next == null) cursors.value.pop()
      else cursors.value.push(next)
    }
    return () => [
      error.value ? h('p', { role: 'alert' }, [error.value, ' ', h('button', { onClick: () => retry.value++ }, 'Retry')]) : null,
      page.value ? slots.default({ rows: page.value.rows }) :
        !error.value && h('p', { role: 'status' }, 'Loading P&L history…'),
      page.value?.next_before != null || cursors.value.length > 1 ? h('div', { class: 'paper-actions' }, [
        h('button', { disabled: cursors.value.length === 1, onClick: () => changePage(null) }, 'Newer'),
        h('button', { disabled: page.value?.next_before == null, onClick: () => changePage(page.value.next_before) }, 'Older'),
      ]) : null,
    ]
  },
}
