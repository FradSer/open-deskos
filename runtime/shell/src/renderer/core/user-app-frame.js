;(function (root) {
  'use strict'

  function nonce() {
    if (root.crypto?.randomUUID) return root.crypto.randomUUID()
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`
  }

  // The Shell owns the appearance; a package only receives it. Every frame is told
  // which theme it is rendering under, and told again when that changes, so a package
  // needs no release and no theme detection of its own.
  function activeTheme() {
    return root.odkTheme?.get?.() || root.document?.documentElement?.dataset?.theme || 'instrument'
  }

  // The tile radius is a grid value, not a cell ratio, so the package is handed the
  // measured one and can match the frame it renders inside.
  function hostRadius(container) {
    try {
      const value = root.getComputedStyle?.(container)?.borderTopLeftRadius
      return typeof value === 'string' && value.endsWith('px') ? value : ''
    } catch {
      return ''
    }
  }

  function mount(container, { id, name, revision, url, timeoutMs = 8000, onError, onReturnHome } = {}) {
    if (!container || typeof container.appendChild !== 'function') throw new TypeError('container is required')
    if (!url) throw new TypeError('user app URL is required')
    const token = nonce()
    const frame = container.ownerDocument.createElement('iframe')
    frame.title = name || id || 'User application'
    frame.className = 'user-app-frame'
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.dataset.appId = id || ''
    frame.dataset.revision = revision || ''
    const target = new URL(url, root.location?.href || 'http://localhost/')
    target.searchParams.set('token', token)
    target.searchParams.set('theme', activeTheme())
    // Widgets already have a card. An App needs a non-iframe card for its theme edge.
    const card = container.classList?.contains('installed-app') ? container.ownerDocument.createElement('div') : null
    if (card) {
      card.className = 'installed-app-card'
      container.appendChild(card)
    }
    const surface = card || container
    const removeSurface = () => (card || frame).remove()
    const radius = hostRadius(surface)
    if (radius) target.searchParams.set('radius', radius)
    const publishTheme = (theme) => {
      // The host and the package both see the appearance this frame renders under; the
      // message keeps a loading frame's copy in step with the URL it was served with.
      frame.dataset.theme = theme
      try { frame.contentWindow?.postMessage({ type: 'odk-user-app-theme', token, theme, radius: hostRadius(surface), ...(typeof onReturnHome === 'function' ? { returnHome: true } : {}) }, '*') } catch {}
    }
    let resolveReady
    let rejectReady
    let settled = false
    let disposed = false
    const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
    let timer
    const observer = observerFor(publishTheme)
    const resizeListener = () => publishTheme(activeTheme())
    // Readiness is settled once; the appearance subscription lives as long as the frame,
    // and so does the data channel a package publishes through, so stopping the
    // readiness watch must not disconnect either.
    const stopReadyWatch = () => {
      if (timer) { clearTimeout(timer); timer = null }
    }
    const teardown = () => {
      disposed = true
      stopReadyWatch()
      root.removeEventListener('message', onMessage)
      root.removeEventListener('resize', resizeListener)
      observer?.disconnect()
    }
    const fail = (message) => {
      if (settled) return
      settled = true
      teardown()
      const error = new Error(message)
      removeSurface()
      rejectReady(error)
      if (typeof onError === 'function') onError(error)
    }
    // A package publishes the data its manifest declared. The frame only carries it,
    // from this package's own token-carrying document, and the Shell decides what of
    // it is a reading.
    const publishData = (data) => {
      if (!data || typeof data !== 'object' || Array.isArray(data)) return
      try { root.odkUserApps?.publishData?.(frame.dataset.appId, data) } catch {}
    }
    const onMessage = (event) => {
      const data = event.data
      if (event.source !== frame.contentWindow || !data || data.token !== token) return
      if (data.type === 'odk-user-app-return-home') {
        if (settled && !disposed && typeof onReturnHome === 'function' && Object.keys(data).length === 2) onReturnHome()
        return
      }
      if (data.type === 'odk-user-app-api-read') {
        if (disposed || !Number.isSafeInteger(data.requestId) || typeof data.sourceId !== 'string' || data.sourceId.length > 64) return
        void Promise.resolve().then(() => {
          if (data.invocation !== undefined) {
            if (container.ownerDocument.activeElement !== frame || !onReturnHome) return { ok: false, state: 'unavailable', error: 'app-not-focused' }
            return root.odkUserApps?.readApi?.(id, revision, data.sourceId, token, data.invocation)
          }
          return root.odkUserApps?.readApi?.(id, revision, data.sourceId, token)
        }).then(
          result => { if (!disposed) frame.contentWindow?.postMessage({ type: 'odk-user-app-api-result', token, requestId: data.requestId, result: result || { ok: false, state: 'unavailable', error: 'api-unavailable' } }, '*') },
          () => { if (!disposed) frame.contentWindow?.postMessage({ type: 'odk-user-app-api-result', token, requestId: data.requestId, result: { ok: false, state: 'unavailable', error: 'api-unavailable' } }, '*') },
        ).catch(() => {})
        return
      }
      if (data.type === 'odk-user-app-data-read') {
        if (disposed || !Number.isSafeInteger(data.requestId) || data.requestId < 1 || typeof data.readingId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(data.readingId)) return
        void Promise.resolve().then(() => root.odkUserApps?.readData?.(id, revision, token, data.readingId)).then(
          result => { if (!disposed) frame.contentWindow?.postMessage({ type: 'odk-user-app-data-result', token, requestId: data.requestId, result: result || { ok: false, state: 'unavailable', error: 'data-unavailable' } }, '*') },
          () => { if (!disposed) frame.contentWindow?.postMessage({ type: 'odk-user-app-data-result', token, requestId: data.requestId, result: { ok: false, state: 'unavailable', error: 'data-unavailable' } }, '*') },
        ).catch(() => {})
        return
      }
      if (data.type === 'odk-user-app-device') {
        if (disposed || !Number.isSafeInteger(data.requestId) || data.requestId < 1 || !data.request || typeof data.request !== 'object' || Array.isArray(data.request)) return
        void Promise.resolve().then(() => root.odkUserApps?.deviceRequest?.(id, revision, token, data.request)).then(
          result => { if (!disposed) frame.contentWindow?.postMessage({ type: 'odk-user-app-device-result', token, requestId: data.requestId, result: result || { ok: false, error: 'device-unavailable' } }, '*') },
          () => { if (!disposed) frame.contentWindow?.postMessage({ type: 'odk-user-app-device-result', token, requestId: data.requestId, result: { ok: false, error: 'device-unavailable' } }, '*') },
        ).catch(() => {})
        return
      }
      if (data.type === 'odk-user-app-data') { publishData(data.data); return }
      if (data.type === 'odk-user-app-error') { fail(data.error || 'user app failed during startup'); return }
      if (data.type !== 'odk-user-app-ready') return
      if (!settled) { settled = true; stopReadyWatch(); resolveReady(frame) }
    }
    root.addEventListener('message', onMessage)
    publishTheme(activeTheme())
    frame.addEventListener('load', () => publishTheme(activeTheme()))
    // A collapsed grid changes the tile radius; the package follows it without a reload.
    root.addEventListener('resize', resizeListener)
    timer = setTimeout(() => fail('user app readiness timed out'), timeoutMs)
    frame.src = target.href
    surface.appendChild(frame)
    return {
      frame,
      ready,
      dispose() {
        // A settled frame still holds the theme observer and the resize listener; both
        // belong to the frame's lifetime, not to readiness.
        if (!settled) fail('user app disposed')
        else {
          teardown()
          removeSurface()
        }
      },
    }
  }

  /*
   * Watches the Shell's own theme attribute. A test or a host without a MutationObserver
   * simply gets the theme captured at mount.
   */
  function observerFor(publish) {
    const documentElement = root.document?.documentElement
    if (!documentElement || typeof root.MutationObserver !== 'function') return null
    const observer = new root.MutationObserver(() => publish(activeTheme()))
    observer.observe(documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return observer
  }

  const api = { mount }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.odkUserAppFrame = api
})(typeof window !== 'undefined' ? window : globalThis)
