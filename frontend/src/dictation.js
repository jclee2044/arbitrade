import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { claimMicrophone, microphoneUse } from './microphone.js'

const maxRecordingMs = 30000
const requestTimeoutMs = 15000
const audioTypes = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus']

export function useDictation(form, allowed, context, insertText) {
  const phoneWidth = window.matchMedia('(max-width: 700px)')
  const mobile = ref(phoneWidth.matches)
  const phase = ref('idle')
  const status = ref('')
  const retry = ref(null)
  const busy = computed(() => phase.value !== 'idle')
  const supported = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'
  let current

  function stopTracks(attempt) {
    attempt.stream?.getTracks().forEach(track => track.stop())
    attempt.stream = null
  }

  function finish(attempt, message = '') {
    if (attempt !== current) return
    current = undefined
    clearTimeout(attempt.timer)
    attempt.observer.disconnect()
    document.removeEventListener('visibilitychange', attempt.checkVisible)
    attempt.request?.abort()
    if (attempt.recorder?.state === 'recording') attempt.recorder.stop()
    stopTracks(attempt)
    attempt.release()
    phase.value = 'idle'
    status.value = message
  }

  function reset() {
    if (current) finish(current)
    retry.value = null
    status.value = ''
  }

  function openAttempt() {
    if (!mobile.value || !allowed() || current) return null
    const release = claimMicrophone('dictation')
    if (!release) return null
    const attempt = current = { release }
    attempt.checkVisible = () => {
      if (attempt !== current) return
      const element = form.value
      if (document.hidden || !element?.getClientRects().length || element.closest('[inert], [hidden], [aria-hidden="true"]')) reset()
    }
    attempt.observer = new MutationObserver(attempt.checkVisible)
    for (let element = form.value; element; element = element.parentElement) {
      attempt.observer.observe(element, { attributes: true, attributeFilter: [
        'inert', 'hidden', 'aria-hidden', 'data-open', 'data-mobile-page', 'class',
      ] })
    }
    document.addEventListener('visibilitychange', attempt.checkVisible)
    return attempt
  }

  async function transcribe(attempt, blob) {
    if (attempt !== current) return
    stopTracks(attempt)
    clearTimeout(attempt.timer)
    if (!blob.size) return finish(attempt, 'No audio was recorded. Try again.')
    phase.value = 'transcribing'
    status.value = 'Transcribing…'
    const controller = attempt.request = new AbortController()
    attempt.timer = setTimeout(() => controller.abort(), requestTimeoutMs)
    try {
      const response = await fetch('/api/dictation', { method: 'POST', body: blob, signal: controller.signal })
      const data = await response.json()
      attempt.checkVisible()
      if (attempt !== current) return
      if (!response.ok) {
        if (response.status === 429 || response.status >= 500) retry.value = blob
        return finish(attempt, typeof data.detail === 'string' ? data.detail : 'Dictation is temporarily unavailable.')
      }
      const text = typeof data.text === 'string' ? data.text.trim() : ''
      if (!text) return finish(attempt, 'No speech detected. Try again.')
      finish(attempt, insertText(text, attempt.send))
    } catch {
      if (attempt !== current) return
      retry.value = blob
      finish(attempt, 'Could not transcribe this recording.')
    }
  }

  function stop(send = false) {
    const attempt = current
    if (attempt?.recorder?.state !== 'recording') return
    attempt.send = send
    phase.value = 'transcribing'
    status.value = 'Transcribing…'
    clearTimeout(attempt.timer)
    attempt.timer = setTimeout(() => finish(attempt, 'Could not finish this recording. Try again.'), 2500)
    attempt.recorder.stop()
    stopTracks(attempt)
  }

  async function toggle() {
    if (phase.value === 'recording') return stop()
    if (!supported) {
      status.value = 'Dictation needs microphone access in a supported browser.'
      return
    }
    const attempt = openAttempt()
    if (!attempt) return
    retry.value = null
    phase.value = 'requesting'
    status.value = 'Requesting microphone…'
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (attempt !== current) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      attempt.stream = stream
      const mimeType = audioTypes.find(type => MediaRecorder.isTypeSupported(type))
      const options = { audioBitsPerSecond: 64000 }
      if (mimeType) options.mimeType = mimeType
      const recorder = attempt.recorder = new MediaRecorder(stream, options)
      const chunks = []
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      recorder.onstop = () => {
        if (attempt !== current) return
        const type = recorder.mimeType || chunks[0]?.type
        void transcribe(attempt, new Blob(chunks, { type }))
      }
      recorder.onerror = () => finish(attempt, 'Recording interrupted. Try again.')
      recorder.start()
      attempt.timer = setTimeout(stop, maxRecordingMs)
      phase.value = 'recording'
      status.value = 'Listening…'
    } catch (error) {
      finish(attempt, error.name === 'NotAllowedError' ? 'Microphone permission denied.' : 'Could not start dictation.')
    }
  }

  function retryRecording() {
    const blob = retry.value
    if (!blob) return
    const attempt = openAttempt()
    if (!attempt) return
    retry.value = null
    void transcribe(attempt, blob)
  }

  const onResize = event => { mobile.value = event.matches }
  phoneWidth.addEventListener('change', onResize)
  watch([mobile, allowed, context], reset, { flush: 'sync' })
  onBeforeUnmount(() => {
    phoneWidth.removeEventListener('change', onResize)
    reset()
  })

  const disabled = computed(() => !allowed() || microphoneUse.value === 'voice' ||
    phase.value === 'requesting' || phase.value === 'transcribing')
  return { mobile, phase, busy, status, retry, disabled, toggle, retryRecording, stopAndSend: () => stop(true) }
}
