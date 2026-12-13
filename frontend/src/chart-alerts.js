import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const frames = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '1d': '1D', '1w': '1W' }
const alertFrames = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1hr', '1d': 'D', '1w': 'W' }
const deviceKey = 'arbitrade.chart-alert-device'
const periods = [10, 20, 30, 50, 100, 200]
const empty = () => ({ above: { price: '' }, below: { price: '' }, cross: { selection: '', direction: 'either' } })

export function readAlertLink() {
  const query = new URLSearchParams(location.search)
  const symbol = query.get('chart-alert')
  const frame = query.get('interval')
  if (symbol && /^(?:[A-Z][A-Z0-9.-]{0,15}|\^[A-Z0-9]{1,16})$/.test(symbol) && Object.hasOwn(frames, frame)) {
    return { symbol, frame }
  }
}

export function installation() {
  let id = localStorage.getItem(deviceKey)
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) {
    id = crypto.randomUUID()
    localStorage.setItem(deviceKey, id)
  }
  return id
}

export function applicationKey(key) {
  return Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0))
}

export function pushUnavailable() {
  if (!window.isSecureContext) return 'Open Arbitrade over HTTPS to enable notifications.'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return 'On iPhone, add Arbitrade to the Home Screen and open it there.'
  }
  if (Notification.permission === 'denied') return 'Allow Arbitrade notifications in device settings.'
  return ''
}

export async function alertRequest(url, device, data, signal) {
  const headers = { 'X-Alert-Device': device }
  if (data) headers['Content-Type'] = 'application/json'
  const response = await fetch(url, { method: data ? 'PUT' : 'GET', headers, body: data && JSON.stringify(data),
    cache: 'no-store', signal })
  if (!response.ok) {
    const result = await response.json().catch(() => null)
    throw Error(typeof result?.detail === 'string' ? result.detail : 'Notification settings could not be saved or loaded.')
  }
  return response.json()
}

export function registerAlertWorker() {
  return navigator.serviceWorker.register('/chart-alerts-sw.js').then(() => navigator.serviceWorker.ready)
}

const averageKey = (frame, type, window) => [frame, type, window].join(':')
function fromRules(rules) {
  const draft = empty()
  for (const rule of rules) {
    const item = draft[rule.kind]
    item.enabled = !rule.fired
    item.id = rule.fired ? undefined : rule.id
    item.price = rule.price ?? ''
    if (rule.kind === 'cross') {
      item.selection = averageKey(rule.average_frame, rule.average, rule.window)
      item.direction = rule.direction
    }
  }
  return draft
}

export function useChartAlerts(market, mobile) {
  const open = ref(false)
  const saving = ref(false)
  const error = ref('')
  const draft = ref(empty())
  const root = ref(null)
  const bell = ref(null)
  const panel = ref(null)
  const chartFrame = () => Object.hasOwn(alertFrames, market.timeframe) ? market.timeframe : '1d'
  const selectedFrame = ref(chartFrame())
  const activeFrames = ref([])
  const savedRules = new Map()
  const drafts = new Map()
  let edited = new Set()
  let controller, pendingRules, pendingPush, registration, subscription, key, device, abort

  const choices = computed(() => {
    const options = new Map()
    const add = (frame, type, window) => {
      if (!['sma', 'ema'].includes(type) || !Object.hasOwn(frames, frame) || !window || window > 200) return
      const label = type.toUpperCase() + ' ' + window + (frame === selectedFrame.value ? '' : ' · ' + frames[frame])
      options.set(averageKey(frame, type, window), label)
    }
    const presets = market.presets ?? []
    for (const study of presets.filter(study => study.timeframe === selectedFrame.value)) add(study.timeframe, study.type, study.settings?.window)
    for (const type of ['sma', 'ema']) for (const period of periods) add(selectedFrame.value, type, period)
    for (const study of presets) add(study.timeframe, study.type, study.settings?.window)
    if (draft.value.cross.selection && !options.has(draft.value.cross.selection)) add(...draft.value.cross.selection.split(':'))
    return options
  })

  const address = () => '/api/chart-alerts/' + encodeURIComponent(market.symbol) + '/' + selectedFrame.value

  function close(restoreFocus = false) {
    if (!open.value) return
    open.value = false
    if (restoreFocus) bell.value?.focus({ preventScroll: true })
  }

  function refreshDraft() {
    const next = fromRules(savedRules.get(selectedFrame.value) ?? [])
    for (const edit of edited) {
      const [kind, field] = edit.split('.')
      next[kind][field] = draft.value[kind][field]
    }
    next.cross.selection ||= choices.value.keys().next().value
    draft.value = next
  }

  function readRules() {
    if (pendingRules) return pendingRules
    const url = address()
    const request = new AbortController()
    controller = request
    pendingRules = Promise.resolve().then(async () => {
      try {
        if (!window.isSecureContext) throw Error(pushUnavailable())
        device ||= installation()
        const result = await alertRequest(url, device, null, request.signal)
        if (request.signal.aborted || address() !== url) return false
        key = applicationKey(result.public_key)
        rememberRules(result)
        if (open.value) refreshDraft()
        return true
      } catch (problem) {
        if (!request.signal.aborted && open.value) error.value = problem.message || 'Could not load chart alerts.'
        return false
      }
    }).finally(() => {
      if (controller === request) pendingRules = null
    })
    return pendingRules
  }

  function rememberRules(result) {
    savedRules.set(selectedFrame.value, result.rules)
    activeFrames.value = (result.active_frames ?? []).filter(frame => Object.hasOwn(alertFrames, frame))
  }

  function stopReading() {
    controller?.abort()
    pendingRules = null
  }

  function showFrame(frame) {
    if (selectedFrame.value !== frame) stopReading()
    selectedFrame.value = frame
    const cached = drafts.get(frame)
    edited = cached?.edited ?? new Set()
    draft.value = cached?.draft ?? empty()
    error.value = ''
    refreshDraft()
  }

  function selectFrame(frame) {
    if (frame === selectedFrame.value || saving.value) return
    if (edited.size) drafts.set(selectedFrame.value, { edited, draft: draft.value })
    showFrame(frame)
    readRules()
  }

  function preparePush() {
    if (registration || pendingPush || pushUnavailable()) return
    pendingPush = registerAlertWorker()
      .then(async ready => {
        subscription = await ready.pushManager.getSubscription()
        registration = ready
      }).catch(() => { /* Save can retry setup and report a problem without locking the panel. */ })
      .finally(() => { pendingPush = null })
  }

  function preload() {
    if (!mobile.value || market.mode !== 'live') return
    preparePush()
    if (market.chartVerified && !savedRules.has(selectedFrame.value)) readRules()
  }

  async function toggle() {
    if (open.value) return close()
    if (saving.value) return
    drafts.clear()
    showFrame(chartFrame())
    open.value = true
    readRules()
    preparePush()
    await nextTick()
    if (open.value && !panel.value?.contains(document.activeElement)) panel.value?.focus({ preventScroll: true })
  }

  function editRule(kind, field, value) {
    edited.add(kind + '.' + field)
    draft.value[kind][field] = value
  }

  function setEnabled(kind, enabled) {
    editRule(kind, 'enabled', enabled)
    if (!enabled) editRule(kind, 'id', undefined)
  }

  function serializeRules() {
    const rules = []
    for (const kind of ['above', 'below']) {
      const item = draft.value[kind]
      if (!item.enabled) continue
      const price = item.price.trim().replace(',', '.')
      if (!/^\d*(?:\.\d{1,8})?$/.test(price) || !(Number(price) > 0)) {
        throw Error('Enter a positive price for each selected rule.')
      }
      rules.push({ kind, id: item.id, price })
    }
    const cross = draft.value.cross
    if (cross.enabled) {
      const [average_frame, average, window] = cross.selection.split(':')
      rules.push({ kind: 'cross', id: cross.id, average_frame, average, window: Number(window), direction: cross.direction })
    }
    return rules
  }

  async function save(event) {
    event.preventDefault()
    if (saving.value) return
    if (edited.size === 0) {
      if (!drafts.size) close(true)
      return
    }
    const url = address()
    error.value = ''
    saving.value = true
    try {
      const readiness = pendingRules ?? (!savedRules.has(selectedFrame.value) ? readRules() : null)
      if (serializeRules().length && !subscription) {
        const unavailable = pushUnavailable()
        if (unavailable) throw Error(unavailable)
        if (!registration || !key) {
          preparePush()
          throw Error('Notifications are getting ready. Tap Save alerts again in a moment.')
        }
        // A new subscription must be requested directly within this Save gesture on iOS.
        try {
          subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
        } catch {
          throw Error(pushUnavailable() || 'Could not enable notifications. Try again from the Home Screen app.')
        }
      }
      if (readiness && !await readiness) throw Error('Could not check your saved rules. Tap Save alerts to retry.')
      if (!open.value || address() !== url) return
      const rules = serializeRules()
      const request = new AbortController()
      abort = request
      const result = await alertRequest(url, device, { rules, subscription: rules.length ? subscription?.toJSON() : null }, request.signal)
      if (!request.signal.aborted && address() === url) {
        rememberRules(result)
        drafts.delete(selectedFrame.value)
        edited.clear()
        if (drafts.size) refreshDraft()
        else close(true)
      }
    } catch (problem) {
      if (address() === url && problem.name !== 'AbortError') error.value = problem.message
    } finally {
      saving.value = false
    }
  }

  function outside(event) {
    if (open.value && !root.value?.contains(event.target)) close()
  }
  function escape(event) {
    if (event.key === 'Escape' && open.value) {
      event.stopPropagation()
      close(true)
    }
  }
  watch([() => market.symbol, () => market.timeframe, () => market.mode, mobile], () => {
    close()
    stopReading()
    savedRules.clear()
    drafts.clear()
    activeFrames.value = []
    showFrame(chartFrame())
    preload()
  })
  watch(() => market.chartVerified, ready => { if (ready) preload() })
  onMounted(() => {
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    preload()
    if (readAlertLink()) {
      const url = new URL(location.href)
      url.searchParams.delete('chart-alert')
      url.searchParams.delete('interval')
      history.replaceState(history.state, '', url)
    }
  })
  onBeforeUnmount(() => {
    controller?.abort()
    abort?.abort()
    document.removeEventListener('pointerdown', outside, true)
    document.removeEventListener('keydown', escape, true)
  })

  function check(kind, text) {
    return h('label', { class: 'chart-alert-check' }, [
      h('input', { type: 'checkbox', checked: Boolean(draft.value[kind].enabled), onChange: event => setEnabled(kind, event.target.checked) }),
      h('span', text),
    ])
  }

  function price(kind, label) {
    return h('div', { class: 'chart-alert-row' }, [
      check(kind, label),
      h('label', { class: ['chart-alert-price', !draft.value[kind].enabled && 'muted'] }, [
        h('span', { 'aria-hidden': 'true' }, '$'),
        h('input', { 'aria-label': label + ' price', inputmode: 'decimal', autocomplete: 'off',
          placeholder: '0.00', value: draft.value[kind].price,
          onInput: event => {
            editRule(kind, 'price', event.target.value)
            if (event.target.value.trim()) setEnabled(kind, true)
          } }),
      ]),
    ])
  }

  function average() {
    const rule = draft.value.cross
    return h('div', { class: 'chart-alert-row' }, [
      check('cross', ['MA cross', h('small', 'at close')]),
      h('div', { class: 'chart-alert-averages' }, [
        h('select', { 'aria-label': 'Moving average', title: choices.value.get(rule.selection), value: rule.selection,
          onChange: event => { editRule('cross', 'selection', event.target.value); setEnabled('cross', true) } },
        [...choices.value].map(([value, label]) => h('option', { value }, label))),
        h('select', { 'aria-label': 'Cross direction', value: rule.direction,
          onChange: event => { editRule('cross', 'direction', event.target.value); setEnabled('cross', true) } },
        [['either', 'Either'], ['above', 'Above'], ['below', 'Below']].map(([value, label]) => h('option', { value }, label))),
      ]),
    ])
  }

  return icon => h('div', { ref: root, class: 'chart-alert-anchor' }, [
    h('button', { ref: bell, type: 'button', 'aria-label': 'Chart alerts for ' + market.symbol,
      'aria-expanded': open.value, 'aria-controls': 'chart-alerts-popover',
      class: ['chart-alert-bell', activeFrames.value.length > 0 && 'armed'], onClick: toggle }, icon),
    open.value ? h('div', { id: 'chart-alerts-popover', class: 'chart-alert-popover', ref: panel, tabindex: -1,
      role: 'dialog', 'aria-label': 'Chart alerts' }, [
      h('form', { class: 'chart-alert-form', onSubmit: save }, [
        h('div', { class: 'chart-alert-frames', role: 'group', 'aria-label': 'Alert timeframe' }, [
          h('span', { id: 'chart-alert-frame-enabled', class: 'sr-only' }, 'Alerts enabled'),
          ...Object.entries(alertFrames).map(([frame, label]) => {
            const armed = activeFrames.value.includes(frame)
            return h('button', { key: frame, type: 'button', 'aria-pressed': selectedFrame.value === frame,
              'data-armed': armed || undefined, 'aria-describedby': armed ? 'chart-alert-frame-enabled' : undefined,
              disabled: saving.value, onClick: () => selectFrame(frame) }, [h('span', label)])
          }),
        ]),
        h('fieldset', { disabled: saving.value, 'aria-label': 'Alert rules' }, [
          price('above', 'Closes above'), price('below', 'Closes below'), average(),
        ]),
        error.value ? h('p', { class: 'chart-alert-error', role: 'alert' }, error.value) : null,
        h('button', { class: 'primary chart-alert-save', type: 'submit',
          disabled: saving.value }, saving.value ? 'Saving…' : 'Save alerts'),
      ]),
    ]) : null,
  ])
}
