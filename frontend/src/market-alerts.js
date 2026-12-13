import { h, ref, watch } from 'vue'
import { alertRequest, applicationKey, installation, pushUnavailable, registerAlertWorker } from './chart-alerts.js'

const address = '/api/chart-alerts/market-analysis'

export function readMarketAlertLink() {
  const query = new URLSearchParams(location.search)
  const ticker = query.get('market-alert'), revision = query.get('revision'), slot = query.get('slot')
  if (ticker && /^[A-Z][A-Z0-9.-]{0,15}$/.test(ticker) && /^[1-9]\d*$/.test(revision ?? '') && Number.isFinite(Date.parse(slot))) {
    return { ticker, query: new URLSearchParams({ revision, slot }) }
  }
}

export function useMarketAlerts(editing) {
  const preference = ref(null), working = ref(false), error = ref(''), ready = ref(false)
  let device, registration, subscription

  async function prepare() {
    error.value = ''
    ready.value = false
    working.value = true
    try {
      device ||= installation()
      preference.value = await alertRequest(address, device)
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
      preference.value = await alertRequest(address, device, { enabled, subscription: enabled ? subscription.toJSON() : null })
    } catch (failure) {
      error.value = pushUnavailable() || failure.message || 'Could not update notifications.'
    } finally {
      working.value = false
    }
  }

  return () => {
    const enabled = preference.value?.enabled && (!ready.value || Boolean(subscription))
    const unavailable = pushUnavailable()
    return h('div', { class: 'analysis-settings-card' }, [
      h('fieldset', [
        h('small', 'Get a notification when a scheduled report confirms a strong long setup. Once per ticker per breakout week.'),
        h('button', { type: 'button', disabled: working.value || (!enabled && !ready.value), onClick: toggle },
          enabled ? 'Turn off on this device' : 'Enable on this device'),
        h('small', { role: 'status' }, working.value ? 'Checking notifications…' : enabled ? 'Enabled on this device.' : unavailable),
        error.value ? h('p', { role: 'alert' }, error.value) : null,
        error.value && !ready.value && !unavailable ? h('button', { type: 'button', disabled: working.value, onClick: prepare }, 'Retry') : null,
      ]),
    ])
  }
}
