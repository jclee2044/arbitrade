import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { buildCancelRequest, buildOrderRequest, createOrderDraft, orderFields } from './paper-order-draft.js'

// A single account snapshot serves the ticket, portfolio, order list and chart.
export function usePaperTrading(accountId, symbol, mobile) {
  const state = shallowRef(null), last = shallowRef(null)
  const draft = reactive(createOrderDraft())
  const error = ref(''), connectionError = ref(''), message = ref(''), busy = ref(false)
  const protocol = computed(() => state.value?.order_protocol_version || 1)
  const advanced = computed(() => protocol.value >= 2)
  const tradeable = computed(() => /^[A-Z][A-Z0-9-]{0,15}$/.test(symbol()))
  const fields = computed(() => orderFields(draft))
  let accountGeneration = 0, mutation = 0, timer, resultId

  function outcome(order, action) {
    if (order.rejection_reason || order.cancellation_reason) return order.cancellation_reason || order.rejection_reason
    if (order.status === 'no_order') return `${action}: no order created.`
    if (order.status !== 'pending') return `${order.symbol} order ${order.id} · ${order.status}`
    if (action === 'protect') return `${order.symbol} protection active for ${order.quantity} shares.`
    if (order.triggered_at) return `${order.symbol} order ${order.id} · triggered, awaiting limit price.`
    if (order.order_type === 'limit') return `${order.symbol} order accepted · pending limit price.`
    if (order.order_type === 'stop' || order.order_type === 'stop_limit') return `${order.symbol} order accepted · awaiting trigger.`
    return `${order.symbol} order accepted · pending next eligible observed price.`
  }

  async function poll(token) {
    const account = accountId(), serial = mutation
    try {
      if (!account || busy.value) return
      const query = new URLSearchParams({ account_id: account })
      if (mobile()) query.set('include_pnl_history', 'false')
      const response = await fetch('/api/paper/account?' + query,
        { signal: AbortSignal.timeout(10000) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.detail || 'Could not load paper account')
      if (token !== accountGeneration || serial !== mutation || result.account.id !== account) return
      state.value = result
      connectionError.value = ''
      if (last.value?.symbol === symbol()) {
        const order = result.orders.find(item => item.id === resultId || item.request_id === last.value.body.request_id)
        if (order) message.value = outcome(order, last.value.body.action)
      }
    } catch (failure) {
      if (token === accountGeneration && serial === mutation) connectionError.value = failure.message
    } finally {
      if (token === accountGeneration && account) timer = setTimeout(() => poll(token), 700)
    }
  }

  async function deliver(command) {
    const token = accountGeneration
    if (!command || busy.value || command.body.account_id !== accountId()) return
    if (command.advanced && !advanced.value) {
      error.value = 'This account requires an updated paper trading backend for advanced orders.'
      return
    }
    mutation++
    last.value = command
    resultId = null
    busy.value = true
    error.value = message.value = ''
    try {
      const response = await fetch(command.path + (mobile() ? '?include_pnl_history=false' : ''), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command.body), signal: AbortSignal.timeout(15000),
      })
      const result = await response.json().catch(() => null)
      if (token !== accountGeneration) return
      if (!response.ok && response.status < 500) {
        const detail = result?.detail
        error.value = typeof detail === 'string' ? detail :
          Array.isArray(detail) ? detail.map(item => item.msg).join('. ') : `Paper request declined (HTTP ${response.status}).`
        return
      }
      if (!response.ok || result?.state?.account?.id !== command.body.account_id || !result?.result) {
        throw new Error('The backend did not confirm the request')
      }
      state.value = result.state
      connectionError.value = ''
      resultId = result.result.id
      if (command.symbol === symbol()) message.value = outcome(result.result, command.body.action)
    } catch (failure) {
      if (token === accountGeneration) error.value = `${failure.message}. Use Retry last request to check the original request ID.`
    } finally {
      if (token === accountGeneration) busy.value = false
    }
  }

  function send(action) {
    if (!state.value || !tradeable.value || busy.value) return
    try {
      const body = buildOrderRequest(draft, {
        accountId: accountId(), symbol: symbol(), action, protocolVersion: protocol.value, requestId: crypto.randomUUID(),
      })
      const needsV2 = Boolean(body.protection || action === 'protect' || (body.order_type && body.order_type !== 'market'))
      return deliver({ body, symbol: body.symbol, advanced: needsV2, path: needsV2 ? '/api/paper/v2/actions' : '/api/paper/actions' })
    } catch (failure) {
      error.value = failure.message
      message.value = ''
    }
  }

  function cancel(order) {
    if (busy.value || order.account_id !== accountId() || order.status !== 'pending') return
    try {
      const body = buildCancelRequest({ accountId: accountId(), orderId: order.id,
        protocolVersion: protocol.value, requestId: crypto.randomUUID() })
      return deliver({ body, symbol: order.symbol, advanced: true, path: `/api/paper/orders/${order.id}/cancel` })
    } catch (failure) {
      error.value = failure.message
      message.value = ''
    }
  }

  watch(accountId, () => {
    clearTimeout(timer)
    accountGeneration++
    busy.value = false
    state.value = last.value = resultId = null
    error.value = connectionError.value = message.value = ''
    Object.assign(draft, createOrderDraft())
    poll(accountGeneration)
  }, { immediate: true, flush: 'sync' })
  watch(symbol, () => {
    error.value = message.value = ''
    Object.assign(draft, createOrderDraft())
  }, { flush: 'sync' })
  onBeforeUnmount(() => { accountGeneration++; clearTimeout(timer) })
  return reactive({ state, draft, fields, advanced, tradeable, last, error, message, busy, connectionError,
    send, cancel, retry: () => deliver(last.value) })
}
