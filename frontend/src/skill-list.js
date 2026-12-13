import { shallowRef } from 'vue'

const cacheKey = 'arbitrade.skills.v1'
function savedSkills() {
  try {
    const rows = JSON.parse(sessionStorage.getItem(cacheKey))
    if (Array.isArray(rows) && rows.every(row => row && Number.isInteger(row.id) &&
      ['command', 'description', 'prompt'].every(key => typeof row[key] === 'string'))) return rows
  } catch { /* The in-memory list also works when browser storage is unavailable. */ }
  return null
}

export const skillList = shallowRef(savedSkills())
export const skillLoadFailed = shallowRef(false)
let pending
let revision = 0
let lastRead = 0

function rememberSkills(rows) {
  skillList.value = rows
  try { sessionStorage.setItem(cacheKey, JSON.stringify(rows)) } catch { /* Keep the in-memory copy. */ }
}

export function refreshSkills(force = false) {
  if (pending || (!force && Date.now() - lastRead < 60_000)) return pending
  const startedAt = revision
  pending = fetch('/api/skills', { cache: 'no-store' })
    .then(async response => {
      if (!response.ok) throw new Error('Skills unavailable')
      const rows = await response.json()
      if (startedAt === revision) {
        rememberSkills(rows)
        lastRead = Date.now()
      }
      skillLoadFailed.value = false
    })
    .catch(() => { skillLoadFailed.value = true })
    .finally(() => { pending = null })
  return pending
}

export function updateSavedSkill(id, updated) {
  revision++
  const rows = skillList.value.filter(item => item.id !== id)
  if (updated) rows.push(updated)
  rememberSkills(rows.sort((left, right) => left.command.localeCompare(right.command)))
}

void refreshSkills()
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshSkills(true)
})
