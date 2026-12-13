import { ref } from 'vue'

export const microphoneUse = ref(null)
let held

export function claimMicrophone(mode) {
  if (held) return null
  const claim = Symbol(mode)
  held = claim
  microphoneUse.value = mode
  return () => {
    if (held !== claim) return
    held = undefined
    microphoneUse.value = null
  }
}
