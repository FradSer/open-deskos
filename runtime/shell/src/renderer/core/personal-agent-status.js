;(function () {
  'use strict'
  const api = window.odkPersonalAgent
  if (!api) return
  let state = 'unknown'
  let pending = false
  const busy = new Set(['starting', 'sending', 'transcribing', 'thinking'])
  const update = status => { if (typeof status?.state === 'string') state = status.state }
  async function mic() {
    if (pending || busy.has(state) || api.supportsVoiceInput === false) return { accepted: false }
    pending = true
    try {
      const receipt = await api.toggle()
      return receipt === false || receipt?.accepted === false ? { accepted: false } : receipt || { accepted: true }
    } catch { return { accepted: false } }
    finally { pending = false }
  }
  const stopStatus = api.subscribe(update)
  const stopMic = api.onMic(mic)
  if (typeof api.getStatus === 'function') api.getStatus().then(update).catch(() => {})
  window.odkPersonalAgentInput = { mic }
  window.addEventListener('pagehide', () => { stopStatus?.();stopMic?.() }, { once: true })
})()
