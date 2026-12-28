'use strict'

// This runs inside the sandbox. It receives no service handles or file paths.
function verifyDocument(token, preview) {
  const report = payload => parent.postMessage({ ...payload, token }, '*')
  let failed = false
  const fail = reason => {
    if (!failed) report({ type:'odk-user-app-error', error:String(reason || 'script error').slice(0, 512) })
    failed = true
  }
  window.addEventListener('error', event => fail(event.message || 'script error'))
  window.addEventListener('unhandledrejection', event => fail(event.reason))
  document.addEventListener('securitypolicyviolation', () => fail('Content Security Policy blocked a request'))
  window.addEventListener('DOMContentLoaded', async () => {
    try {
      const result = preview && await preview()
      await new Promise(resolve => setTimeout(resolve, 100))
      if (failed) return
      if (window.__odkUserAppError) return fail(window.__odkUserAppError)
      if (!preview && !document.body?.innerText.trim()) return fail('user app has no visible body content')
      report({ type:'odk-user-app-verified', ...(preview ? { preview: result } : {}) })
    } catch (error) { fail(error) }
  }, { once: true })
}
module.exports = verifyDocument
