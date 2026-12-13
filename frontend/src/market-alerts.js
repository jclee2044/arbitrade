import { h, ref, watch } from 'vue'
import { alertRequest, applicationKey, installation, pushUnavailable, registerAlertWorker } from './chart-alerts.js'

const address = '/api/chart-alerts/market-analysis'

export function readMarketAlertLink() {
  const query = new URLSearchParams(location.search)
  const ticker = query.get('market-alert'), revision = query.get('revision'), slot = query.get('slot')
  if (!/^[1-9]\d*$/.test(revision ?? '') || !Number.isFinite(Date.parse(slot))) return
  if (ticker === 'summary') return { query: new URLSearchParams({ revision, slot }) }
  if (ticker && /^[A-Z][A-Z0-9.-]{0,15}$/.test(ticker)) {
    return { ticker, query: new URLSearchParams({ revision, slot }) }
  }
}

export function useMarketAlerts(editing, summary = false) {
  const endpoint = summary ? address + '/summary' : address
  const preference = ref(null), working = ref(false), error = ref(''), ready = ref(false)
  let device, registration, subscription

  async function prepare() {
    error.value = ''
    ready.value = false
    working.value = true
    try {
      device ||= installation()
      preference.value = await alertRequest(endpoint, device)
      if (!pushUnavailable()) {
        registration = await registerAlertWorker()
        subscription = await registration.pushManager.getSubscription()
        ready.value = true
      }
    } catch (failure) {
      error.value = failure.message || 'Could not load notification settings.'
    } finally {
      working.value = false
    }
  }

  watch(editing, open => { if (open && !working.value) prepare() })

  async function toggle() {
    const enabled = !preference.value.enabled || (ready.value && !subscription)
    error.value = ''
    working.value = true
    try {
      if (enabled) {
        // Keep subscribe in the button gesture for the iPhone Home Screen app.
        subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true,
          applicationServerKey: applicationKey(preference.value.public_key) })
      }
      preference.value = await alertRequest(endpoint, device, { enabled, subscription: enabled ? subscription.toJSON() : null })
    } catch (failure) {
      error.value = pushUnavailable() || failure.message || 'Could not update notifications.'
    } finally {
      working.value = false
    }
  }

  return () => {
    const enabled = preference.value?.enabled && (!ready.value || Boolean(subscription))
    const unavailable = pushUnavailable()
    const disabled = working.value || (!enabled && !ready.value)
    const status = working.value ? 'Checking notifications…' : unavailable || (enabled ? 'Enabled on this device.' : '')
    const retry = error.value && !ready.value && !unavailable
      ? h('button', { type: 'button', disabled: working.value, onClick: prepare }, 'Retry') : null
    if (summary) return h('div', { class: 'analysis-settings-card' }, [
      h('div', { class: 'analysis-schedule-heading' }, [
        h('label', { id: 'analysis-push-label', for: 'analysis-push-switch' }, 'Push notifications'),
        h('button', { id: 'analysis-push-switch', type: 'button', role: 'switch', class: 'analysis-schedule-switch',
          'aria-checked': enabled ? 'true' : 'false', 'aria-labelledby': 'analysis-push-label',
          disabled, onClick: toggle }),
      ]),
      h('small', 'Get a two-sentence summary when a report is ready.'),
      status ? h('small', { role: 'status' }, status) : null,
      error.value ? h('p', { role: 'alert' }, error.value) : null,
      retry,
    ])
    return h('div', { class: 'analysis-settings-card' }, [
      h('fieldset', [
        h('small', 'Get a notification when a scheduled report confirms a strong long setup. Once per ticker per breakout week.'),
        h('button', { type: 'button', disabled, onClick: toggle },
          enabled ? 'Turn off on this device' : 'Enable on this device'),
        h('small', { role: 'status' }, status),
        error.value ? h('p', { role: 'alert' }, error.value) : null,
        retry,
      ]),
    ])
  }
}
