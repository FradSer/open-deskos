'use strict'

// This bootstrap runs alone in an opaque frame. Receive the inspector port
// before parsing any package markup. Never place it on the document or window.
function verifyDocument(probe) {
  window.addEventListener('message', function start(event) {
    if (event.source !== parent || event.ports.length !== 1 || typeof event.data !== 'string') return
    window.removeEventListener('message', start)
    const report = event.ports[0].postMessage.bind(event.ports[0])
    const html = event.data
    const later = window.setTimeout.bind(window)
    const body = Object.getOwnPropertyDescriptor(Document.prototype, 'body').get.bind(document)
    const innerText = Function.call.bind(Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText').get)
    const style = window.getComputedStyle.bind(window)
    const trim = Function.call.bind(String.prototype.trim)
    const fail = reason => report({ error: String(reason || 'script error').slice(0, 512) })

    // Leave the transfer event before any package script can run.
    later(() => {
      document.open()
      const logError = console.error.bind(console)
      console.error = (...args) => {
        fail(args[0] || 'console error')
        logError(...args)
      }
      // Hidden WebViews suspend animation frames even with active timers.
      // Give callbacks one shared timestamp per tick in the verifier only.
      if (document.hidden) {
        let next = 0, scheduled = false
        const callbacks = new Map()
        const tick = () => {
          scheduled = false
          const time = performance.now()
          for (const id of [...callbacks.keys()]) {
            const callback = callbacks.get(id)
            callbacks.delete(id)
            if (callback) callback(time)
          }
        }
        window.requestAnimationFrame = callback => {
          if (!scheduled) later(tick, 1000 / 60)
          scheduled = true
          callbacks.set(++next, callback)
          return next
        }
        window.cancelAnimationFrame = id => callbacks.delete(id)
      }
      window.addEventListener('error', event => fail(event.message))
      window.addEventListener('unhandledrejection', event => fail(event.reason))
      document.addEventListener('securitypolicyviolation', () => fail('Content Security Policy blocked a request'))
      document.addEventListener('DOMContentLoaded', async event => {
        if (!event.isTrusted) return
        try {
          const preview = probe && await probe()
          later(() => {
            try {
              if (window.__odkUserAppError) return fail(window.__odkUserAppError)
              const root = body()
              const css = root && style(root)
              const visible = !!(css && css.display !== 'none' && css.visibility !== 'hidden' &&
                css.opacity !== '0' && trim(innerText(root)))
              report({ visible, preview })
            } catch (error) { fail(error) }
          }, 100)
        } catch (error) { fail(error) }
      }, { once: true })
      document.write(html)
      document.close()
    }, 0)
  })
}

module.exports = function inspector(script) {
  const probe = script ? 'async () => (' + script.replace(/<\/script/gi, '<\\/script') + ')' : 'null'
  return '<!doctype html><meta charset="utf-8"><script>(' + verifyDocument.toString() + ')(' + probe + ')</script>'
}
