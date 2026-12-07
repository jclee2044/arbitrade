import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { buildCancelRequest, buildOrderRequest, createOrderDraft, orderFields } from './paper-order-draft.js'
import fillChimeUrl from './audio/order-fill-chime.wav?url'

// A single account snapshot serves the ticket, portfolio, order list and chart.
export function usePaperTrading(accountId, symbol, mobile) {
  const state = shallowRef(null), error = shallowRef(null), confirmation = shallowRef(null)
  const draft = reactive(createOrderDraft())
  const connectionError = ref(''), message = ref(''), busy = ref(false)
  const protocol = computed(() => state.value?.order_protocol_version || 1)
  const advanced = computed(() => protocol.value >= 2)
  const tradeable = computed(() => /^[A-Z][A-Z0-9-]{0,15}$/.test(symbol()))
  const fields = computed(() => orderFields(draft))
  const submitted = new Map()
  let accountGeneration = 0, mutation = 0, timer, latestCommand, confirmationTimer, audio, fillChime

  function outcome(order) {
    if (order.rejection_reason || order.cancellation_reason) return order.cancellation_reason || order.rejection_reason
    if (order.status !== 'pending') return `${order.symbol} order ${order.id} · ${order.status}`
    if (order.triggered_at) return `${order.symbol} order ${order.id} · triggered, awaiting limit price.`
    if (order.order_type === 'limit') return `${order.symbol} order accepted · pending limit price.`
    if (order.order_type === 'stop' || order.order_type === 'stop_limit') return `${order.symbol} order accepted · awaiting trigger.`
    return `${order.symbol} order accepted · pending next eligible observed price.`
  }

  function prepareFillSound() {
    const AudioContext = window.AudioContext || window.webkitAudioContext
    if (!AudioContext) return
    try {
      audio ||= new AudioContext()
      if (audio.state !== 'running') audio.resume().catch(() => {})
      fillChime ||= fetch(fillChimeUrl, { signal: AbortSignal.timeout(5000) })
        .then(response => {
          if (!response.ok) throw new Error('Could not load the order fill chime')
          return response.arrayBuffer()
        })
        .then(bytes => audio.decodeAudioData(bytes))
        .catch(() => { fillChime = null })
    } catch {
      // Order feedback remains visible if audio is unavailable.
    }
  }

  async function playFillSound() {
    const token = accountGeneration
    try {
      const clip = await fillChime
      if (!clip || token !== accountGeneration || audio.state !== 'running') return
      const chime = audio.createBufferSource()
      chime.buffer = clip
      chime.connect(audio.destination)
      chime.onended = () => chime.disconnect()
      chime.start()
    } catch {
      // Playback failure must never change the confirmed order result.
    }
  }

  function dismissConfirmation() {
    clearTimeout(confirmationTimer)
    confirmation.value = null
  }

  function updateOrders(snapshot) {
    if (!submitted.size) return
    const filled = [], rejected = []
    for (const order of snapshot.orders) {
      const command = submitted.get(order.request_id)
      if (!command) continue
      if (error.value?.command === command) error.value = null
      if (command === latestCommand && order.symbol === symbol()) {
        message.value = ['pending', 'cancelled'].includes(order.status) ? outcome(order) : ''
      }
      if (order.status === 'pending') continue
      submitted.delete(order.request_id)
      if (order.status === 'filled') {
        const fill = snapshot.fills.find(item => item.order_id === order.id)
        const side = order.side === 'buy' ? 'Bought' : 'Sold'
        filled.push(fill ? `${side} ${fill.quantity} ${order.symbol} at $${fill.price} per share.` : outcome(order))
      }
      if (order.status === 'rejected') rejected.push(`${order.symbol} · ${outcome(order)}`)
    }
    if (rejected.length) {
      error.value = error.value
        ? { ...error.value, details: [...error.value.details, ...rejected] }
        : { title: 'Paper order rejected', details: rejected }
    }
    if (filled.length) {
      clearTimeout(confirmationTimer)
      confirmation.value = filled
      confirmationTimer = setTimeout(dismissConfirmation, 6500)
      playFillSound()
    }
  }

  function requestError(detail, command, retryable = false) {
    const action = command.action === 'cancel' ? 'cancellation' : 'order'
    error.value = {
      title: retryable ? `${command.symbol} ${action} unconfirmed` : `${command.symbol} ${action} declined`,
      details: [detail], command: retryable ? command : null,
    }
  }

  async function poll(token) {
    const account = accountId(), serial = mutation
    try {
      if (!account || busy.value) return
      const query = new URLSearchParams({ account_id: account, include_pnl_history: 'false' })
      const response = await fetch('/api/paper/account?' + query,
        { signal: AbortSignal.timeout(10000) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.detail || 'Could not load paper account')
      if (token !== accountGeneration || serial !== mutation || result.account.id !== account) return
      state.value = result
      connectionError.value = ''
      updateOrders(result)
    } catch (failure) {
      if (token === accountGeneration && serial === mutation) {
        connectionError.value = failure.name === 'TimeoutError'
          ? 'The paper account refresh timed out. Retrying…'
          : failure.message
      }
    } finally {
      if (token === accountGeneration && account) timer = setTimeout(() => poll(token), 700)
    }
  }

  async function deliver(command) {
    const token = accountGeneration
    if (!command || busy.value || command.body.account_id !== accountId()) return
    if (command.advanced && !advanced.value) {
      requestError('This account requires an updated paper trading backend for advanced orders.', command)
      return
    }
    if (command.action !== 'cancel') {
      prepareFillSound()
      submitted.set(command.body.request_id, command)
    }
    mutation++
    latestCommand = command
    busy.value = true
    error.value = null
    message.value = ''
    try {
      const response = await fetch(command.path + (mobile() ? '?include_pnl_history=false' : ''), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command.body), signal: AbortSignal.timeout(15000),
      })
      const result = await response.json().catch(() => null)
      if (token !== accountGeneration) return
      if (!response.ok) {
        const detail = result?.detail
        const explanation = typeof detail === 'string' ? detail : Array.isArray(detail) ? detail.map(item => item.msg).join('. ') : ''
        const retryable = response.status >= 500 || [408, 429].includes(response.status)
        if (!retryable) submitted.delete(command.body.request_id)
        requestError(explanation || `The paper trading server returned HTTP ${response.status}.`, command, retryable)
        return
      }
      if (result?.state?.account?.id !== command.body.account_id || !result?.result) {
        requestError('The server response did not confirm this request.', command, true)
        return
      }
      state.value = result.state
      connectionError.value = ''
      if (command.action === 'cancel' && command.symbol === symbol()) message.value = outcome(result.result)
      updateOrders(result.state)
    } catch (failure) {
      if (token !== accountGeneration) return
      const detail = failure.name === 'TimeoutError'
        ? 'The paper trading server did not respond in time.'
        : 'The connection ended before the paper trading server confirmed the request.'
      requestError(detail, command, true)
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
      const needsV2 = Boolean(body.protection || (body.order_type && body.order_type !== 'market'))
      return deliver({ action, body, symbol: body.symbol, advanced: needsV2, path: needsV2 ? '/api/paper/v2/actions' : '/api/paper/actions' })
    } catch (failure) {
      error.value = { title: 'Check order details', details: [failure.message] }
      message.value = ''
    }
  }

  function cancel(order) {
    if (busy.value || order.account_id !== accountId() || order.status !== 'pending') return
    try {
      const body = buildCancelRequest({ accountId: accountId(), orderId: order.id,
        protocolVersion: protocol.value, requestId: crypto.randomUUID() })
      return deliver({ action: 'cancel', body, symbol: order.symbol, advanced: true, path: `/api/paper/orders/${order.id}/cancel` })
    } catch (failure) {
      error.value = { title: 'Could not cancel the order', details: [failure.message] }
      message.value = ''
    }
  }

  watch(accountId, () => {
    clearTimeout(timer)
    accountGeneration++
    busy.value = false
    state.value = latestCommand = null
    submitted.clear()
    error.value = null
    connectionError.value = message.value = ''
    dismissConfirmation()
    Object.assign(draft, createOrderDraft())
    poll(accountGeneration)
  }, { immediate: true, flush: 'sync' })
  watch(symbol, () => {
    message.value = ''
    Object.assign(draft, createOrderDraft())
  }, { flush: 'sync' })
  onBeforeUnmount(() => {
    accountGeneration++
    clearTimeout(timer)
    clearTimeout(confirmationTimer)
    if (audio) audio.close().catch(() => {})
  })
  return reactive({ state, draft, fields, advanced, tradeable, error, confirmation, message, busy, connectionError,
    send, cancel, dismissConfirmation, dismissError: () => { error.value = null },
    retry: () => deliver(error.value?.command) })
}
