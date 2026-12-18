// Store individual turns so two open tabs cannot replace each other's transcript.
import { onBeforeUnmount, reactive, ref } from 'vue'

const week = 7 * 24 * 60 * 60 * 1000
let connection

function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open('arbitrade-desk-chats', 1)
    request.onupgradeneeded = () => {
      const turns = request.result.createObjectStore('turns', { keyPath: 'id' })
      turns.createIndex('time', 'createdAt')
      request.result.createObjectStore('active')
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); connection = undefined }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  }).catch(error => { connection = undefined; throw error })
  return connection
}

async function transact(stores, run) {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite')
    const read = run(tx)
    tx.oncomplete = () => resolve(read?.())
    tx.onabort = () => reject(tx.error || new Error('Chat history transaction interrupted'))
  })
}

function readHistory() {
  return transact(['turns', 'active'], tx => {
    const times = tx.objectStore('turns').index('time')
    const cutoff = Date.now() - week
    const expired = times.openCursor(IDBKeyRange.upperBound(cutoff))
    expired.onsuccess = () => {
      const cursor = expired.result
      if (cursor) { cursor.delete(); cursor.continue() }
    }
    const turns = times.getAll(IDBKeyRange.lowerBound(cutoff, true))
    const active = tx.objectStore('active').getAll()
    return () => ({ turns: turns.result, active: active.result })
  })
}

export const createConversation = () => ({ question: '', busy: false, messages: [], id: null })

export function useDeskHistory(agents, enabled) {
  const active = reactive(Object.fromEntries(agents.map(owner => [owner, createConversation()])))
  const threads = reactive(new Map())
  const warning = ref('')
  let timer, disposed = false
  const unavailable = () => { warning.value = 'Chat history could not be saved or loaded in this browser.' }

  function thread(owner, id) {
    if (!threads.has(id)) threads.set(id, { ...createConversation(), id, owner })
    return threads.get(id)
  }

  function scheduleExpiry() {
    if (disposed) return
    clearTimeout(timer)
    let next = Infinity
    for (const chat of threads.values()) {
      for (const message of chat.messages) next = Math.min(next, message.createdAt + week)
    }
    if (Number.isFinite(next)) timer = setTimeout(() => refresh(), Math.max(1, next - Date.now()))
  }

  async function refresh(initial = false) {
    const cutoff = Date.now() - week
    for (const chat of threads.values()) {
      if (!chat.messages.length) continue
      chat.messages = chat.messages.filter(message => message.createdAt > cutoff)
      if (!chat.messages.length && !chat.busy) {
        if (active[chat.owner] === chat) active[chat.owner] = { ...createConversation(), question: chat.question }
        threads.delete(chat.id)
      }
    }
    try {
      const saved = await readHistory()
      if (disposed) return
      const seen = new Map()
      for (const row of saved.turns) {
        if (!agents.includes(row.owner) || row.createdAt <= Date.now() - week) continue
        const chat = thread(row.owner, row.thread)
        if (!seen.has(chat.id)) seen.set(chat.id, new Map(chat.messages.map(msg => [msg.id, msg])))
        const existing = seen.get(chat.id).get(row.id)
        if (existing && !existing.interrupted) continue
        const restored = { ...row.message, id: row.id, createdAt: row.createdAt, detached: true, pending: false,
          interrupted: Boolean(row.message.pending) }
        if (restored.kind === 'voice') {
          restored.captions = restored.captions
            .map(caption => ({ ...caption, text: caption.text.trimStart() }))
            .filter(caption => caption.text)
        }
        if (existing) Object.assign(existing, restored)
        else chat.messages.push(restored)
      }
      for (const id of seen.keys()) threads.get(id).messages.sort((a, b) => a.createdAt - b.createdAt)
      if (initial) for (const owner of agents) {
        let id = saved.active.find(row => row.owner === owner)?.id
        try { id = sessionStorage.getItem('arbitrade-desk-thread.' + owner) ?? id } catch {}
        const chat = threads.get(id)
        if (chat?.owner === owner && !active[owner].id) {
          chat.question = active[owner].question
          active[owner] = chat
        }
      }
    } catch { unavailable() }
    scheduleExpiry()
  }

  const ready = enabled ? refresh(true) : Promise.resolve()
  function resume() { if (!document.hidden) ready.then(() => refresh()) }
  if (enabled) document.addEventListener('visibilitychange', resume)
  onBeforeUnmount(() => { disposed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', resume) })

  function select(owner, chat) {
    active[owner] = chat
    try { sessionStorage.setItem('arbitrade-desk-thread.' + owner, chat.id || '') } catch {}
    void transact(['active'], tx => {
      tx.objectStore('active').put({ owner, id: chat.id }, owner)
    }).catch(unavailable)
  }

  function identify(owner, chat) {
    if (!chat.id) {
      chat.id = crypto.randomUUID()
      chat.owner = owner
      threads.set(chat.id, chat)
      select(owner, chat)
    }
    return chat.id
  }

  function save(owner, chat, message) {
    const row = { owner, thread: chat.id, id: message.id, createdAt: message.createdAt,
      message: JSON.parse(JSON.stringify(message)) }
    void transact(['turns'], tx => { tx.objectStore('turns').put(row) }).catch(unavailable)
    scheduleExpiry()
  }

  function older(owner) {
    return Array.from(threads.values()).filter(chat => chat.owner === owner && chat !== active[owner] && chat.messages.length)
      .sort((a, b) => b.messages.at(-1).createdAt - a.messages.at(-1).createdAt)
  }

  return { active, ready, select, identify, save, older, warning }
}
