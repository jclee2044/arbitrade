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

export async function alertRequest(url, device, data, signal, method) {
  const headers = { 'X-Alert-Device': device }
  if (data) headers['Content-Type'] = 'application/json'
  const response = await fetch(url, { method: method ?? (data ? 'PUT' : 'GET'), headers, body: data && JSON.stringify(data),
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

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 8 })
const retestEvent = 'arbitrade-retest-changed'
const phaseLabels = { watching: 'Watching', reclaim: 'Awaiting reclaim', confirmed: 'Confirmed', invalidated: 'Invalidated' }
const sameRule = (a, b) => ['lower', 'upper', 'floor'].every(key => Number(a[key]) === Number(b[key]))
  && (a.trigger ?? 'reclaim') === (b.trigger ?? 'reclaim')
  && (a.volume_policy ?? 'lighter_prior') === (b.volume_policy ?? 'lighter_prior')

export const RetestAction = {
  props: { proposal: { type: Object, required: true } },
  setup(props) {
    const { ticker, frame, rule } = props.proposal
    const base = '/api/chart-alerts/' + encodeURIComponent(ticker) + '/' + frame
    const link = '/?' + new URLSearchParams({ 'chart-alert': ticker, interval: frame, 'show-alerts': '1' })
    const current = ref(null)
    const error = ref('')
    const ready = ref(false)
    const busy = ref(false)
    let worker, key, device
    async function prepare() {
      ready.value = false
      error.value = ''
      try {
        if (!window.isSecureContext) throw Error(pushUnavailable())
        device = installation()
        const result = await alertRequest(base, device)
        current.value = result.custom_rules?.find(item => sameRule(item.rule, rule))
        key = applicationKey(result.public_key)
        if (!pushUnavailable()) worker = await registerAlertWorker()
        ready.value = true
      } catch (problem) {
        error.value = problem.message || 'Could not load notification settings.'
      }
    }
    async function enable() {
      if (busy.value) return
      error.value = pushUnavailable()
      if (error.value) return
      if (!ready.value || !worker) return prepare()
      busy.value = true
      try {
        // subscribe() reuses a matching subscription and retains the iOS tap gesture.
        const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
        const result = await alertRequest(base + '/retest', device, { rule, subscription: subscription.toJSON() })
        current.value = result.custom_rules?.find(item => sameRule(item.rule, rule))
        window.dispatchEvent(new CustomEvent(retestEvent, { detail: { ticker, frame } }))
      } catch (problem) {
        error.value = pushUnavailable() || problem.message || 'Could not enable this alert.'
      } finally {
        busy.value = false
      }
    }
    async function removeSaved() {
      if (busy.value || !current.value) return
      busy.value = true
      error.value = ''
      try {
        const result = await alertRequest(base + '/retest/' + current.value.id, device, null, undefined, 'DELETE')
        current.value = result.custom_rules?.find(item => sameRule(item.rule, rule))
        window.dispatchEvent(new CustomEvent(retestEvent, { detail: { ticker, frame } }))
      } catch (problem) {
        error.value = problem.message || 'Could not remove the saved alert.'
      } finally {
        busy.value = false
      }
    }
    function changed(event) {
      if (!busy.value && event.detail.ticker === ticker && event.detail.frame === frame) prepare()
    }
    onMounted(() => {
      prepare()
      window.addEventListener(retestEvent, changed)
    })
    onBeforeUnmount(() => window.removeEventListener(retestEvent, changed))
    return () => {
      const saved = current.value
      return h('div', { class: 'desk-retest-action' }, [
        saved && (saved.connected || ['confirmed', 'invalidated'].includes(saved.phase))
          ? h('span', { role: 'status' }, phaseLabels[saved.phase] + ' · ' + ticker + ' ' + frames[frame])
          : h('button', { type: 'button', class: 'primary', disabled: busy.value || (!ready.value && !error.value), onClick: enable },
            busy.value ? 'Enabling…' : !ready.value && error.value ? 'Retry alert setup' : 'Enable retest alert'),
        saved ? h('button', { type: 'button', class: 'retest-desktop-remove', disabled: busy.value, onClick: removeSaved }, 'Remove saved alert') : null,
        saved ? h('a', { href: link, class: 'retest-menu-link' }, 'View chart alerts') : null,
        error.value ? h('p', { role: 'alert' }, error.value) : null,
      ])
    }
  },
}

function customSection(rules, frame, remove, busy) {
  return h('details', { class: 'custom-alerts', key: frame }, [
    h('summary', [h('strong', 'Custom'), h('span', { class: 'custom-count' }, String(rules.length))]),
    rules.length ? rules.map(({ id, rule, phase, high, connected, comparison, breakout_end }) => {
      const status = !connected && ['watching', 'reclaim'].includes(phase) ? 'Push expired' : phaseLabels[phase]
      const zone = money.format(rule.lower) + '–' + money.format(rule.upper)
      const hold = rule.trigger === 'zone_hold'
      const label = hold ? 'Zone hold' : rule.trigger === 'next_reclaim' ? 'Next-bar retest' : 'Retest'
      const timing = rule.trigger === 'next_reclaim' ? 'Next close' : 'Later close'
      const volume = { lighter_prior: 'Volume < prior bar.', lighter_breakout: 'Volume < breakout bar.' }[rule.volume_policy ?? 'lighter_prior']
      const target = high ? money.format(Math.max(high, rule.upper)) : 'zone & pullback high'
      return h('details', { class: 'custom-alert', key: id }, [
        h('summary', [
          h('span', { class: 'custom-alert-title' }, [label + ' ', h('b', zone)]),
          h('span', { class: ['custom-status', phase] }, status),
        ]),
        h('dl', [
          h('dt', 'Pullback'), h('dd', [hold ? 'Touch zone.' : 'Touch zone from above.', volume].filter(Boolean).join(' ')),
          h('dt', 'Confirm'), h('dd', hold ? 'Same close ≥ ' + money.format(rule.lower) + '.'
            : timing + ' > ' + target + '. Volume > pullback.'),
          rule.volume_policy === 'record_breakout' || comparison ? [
            h('dt', 'Volume'), h('dd', comparison ? 'Vs. breakout: ' + comparison + (breakout_end ? ' (' + breakout_end.slice(0, 10) + ').' : '.')
              : 'Report vs. breakout, even if unavailable.'),
          ] : null,
          h('dt', 'Cancel'), h('dd', 'Close < ' + money.format(rule.floor) + '.'),
        ]),
        h('button', { type: 'button', class: 'custom-remove', disabled: busy, onClick: () => remove(id) }, 'Remove alert'),
      ])
    }) : h('p', { class: 'custom-empty' }, 'Ask the Orchestrator to create an alert.'),
  ])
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
  const customRules = ref([])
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
    const next = fromRules(savedRules.get(selectedFrame.value)?.rules ?? [])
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
    customRules.value = result.custom_rules ?? []
    savedRules.set(selectedFrame.value, result)
    activeFrames.value = (result.active_frames ?? []).filter(frame => Object.hasOwn(alertFrames, frame))
  }

  function stopReading() {
    controller?.abort()
    pendingRules = null
  }

  function showFrame(frame) {
    if (selectedFrame.value !== frame) stopReading()
    customRules.value = savedRules.get(frame)?.custom_rules ?? []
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

  async function removeRetest(id) {
    if (saving.value) return
    const url = address()
    const detail = { ticker: market.symbol, frame: selectedFrame.value }
    saving.value = true
    error.value = ''
    stopReading()
    try {
      const result = await alertRequest(url + '/retest/' + id, device, null, undefined, 'DELETE')
      if (address() === url) rememberRules(result)
      window.dispatchEvent(new CustomEvent(retestEvent, { detail }))
    } catch (problem) {
      if (address() === url) error.value = problem.message
    } finally {
      saving.value = false
    }
  }
  function updated(event) {
    if (event.detail.ticker === market.symbol) {
      stopReading()
      readRules()
    }
  }
  let poll
  watch(open, shown => {
    clearInterval(poll)
    if (shown) poll = setInterval(() => {
      if (!document.hidden && !saving.value && customRules.value.some(rule => ['watching', 'reclaim'].includes(rule.phase))) readRules()
    }, 20000)
  })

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
    window.addEventListener(retestEvent, updated)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    preload()
    if (readAlertLink()) {
      const url = new URL(location.href)
      if (mobile.value && url.searchParams.get('show-alerts') === '1') toggle()
      url.searchParams.delete('show-alerts')
      url.searchParams.delete('chart-alert')
      url.searchParams.delete('interval')
      history.replaceState(history.state, '', url)
    }
  })
  onBeforeUnmount(() => {
    clearInterval(poll)
    window.removeEventListener(retestEvent, updated)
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
    open.value ? h('div', { id: 'chart-alerts-popover', class: ['chart-alert-popover', customRules.value.length > 0 && 'has-custom'], ref: panel, tabindex: -1,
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
        customSection(customRules.value, selectedFrame.value, removeRetest, saving.value),
        error.value ? h('p', { class: 'chart-alert-error', role: 'alert' }, error.value) : null,
        h('button', { class: 'primary chart-alert-save', type: 'submit',
          disabled: saving.value }, saving.value ? 'Saving…' : 'Save alerts'),
      ]),
    ]) : null,
  ])
}
