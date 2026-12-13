import { onBeforeUnmount, onMounted, ref } from 'vue'

const zone = 'America/New_York'
const dayKey = new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
})
const monthDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const relativeDays = ['Today', 'Yesterday', '2 days ago', '3 days ago']
const labels = new Map()
export const easternDate = seconds => dayKey.format(seconds * 1000)
export const currentEasternDay = ref(dayKey.format(Date.now()))

export function useDisplayClock() {
  let timer
  function refresh() {
    clearTimeout(timer)
    const now = Date.now()
    const today = dayKey.format(now)
    if (today !== currentEasternDay.value) {
      labels.clear()
      currentEasternDay.value = today
    }
    timer = setTimeout(refresh, 60000 - now % 60000)
  }
  onMounted(() => {
    refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
  })
  onBeforeUnmount(() => {
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('pageshow', refresh)
  })
}

export function formatDay(day, today = currentEasternDay.value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '—'
  const ms = Date.parse(day)
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) return '—'
  // Subtract calendar dates expressed at UTC midnight. An Eastern day can last 23 or 25 hours.
  return relativeDays[(Date.parse(today) - ms) / 86400000] ?? monthDay.format(ms)
}

export function inlineDate(label) {
  return label.replace(/^(Today|Yesterday)\b/, day => day.toLowerCase())
}

export function formatWallClock(hour, minute) {
  return (Number(hour) % 12 || 12) + ':' + minute + (Number(hour) < 12 ? ' a.m.' : ' p.m.')
}

export function formatClock(ms) {
  const [hour, minute] = clock.format(ms).split(':')
  return formatWallClock(hour, minute)
}

export function formatEastern(seconds) {
  if (!Number.isFinite(seconds)) return '—'
  const today = currentEasternDay.value
  const ms = Math.floor(seconds / 60) * 60000
  if (!Number.isFinite(new Date(ms).getTime())) return '—'
  if (!labels.has(ms)) {
    if (labels.size >= 1024) labels.clear()
    labels.set(ms, formatDay(dayKey.format(ms), today) + ' at ' + formatClock(ms))
  }
  return labels.get(ms)
}

export function formatEasternTimestamp(value) {
  if (typeof value !== 'string') return '—'
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDay(value)
  return formatEastern(Date.parse(value) / 1000)
}
