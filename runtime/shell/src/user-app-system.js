'use strict'

const path = require('node:path')
const { createUserAppStore } = require('./user-app-store')
const { createUserAppVerifier } = require('./user-app-verifier')
const { createUserAppControl, listenUserAppControl } = require('./user-app-control')
const { createUserAppResponse } = require('./user-app-protocol')
const { buildUserAppDocument, USER_APP_CSP } = require('./user-app-content')
const { resolveShellHost } = require('./platform')
const { readOrCreateToken } = require('./local-channel')
const { createUserAppApi } = require('./user-app-api')
const { createUserAppDevices } = require('./user-app-devices')
const { createUserAppData, loadFutuDisplayGrants } = require('./user-app-data')
const { FUTU_DISPLAY_READING } = require('./plugins/readings/futu')

/**
 * Where this Shell Host keeps installed Widgets and Apps, and which control
 * endpoint it provisions for an external agent. The endpoint is a link the host
 * either has or does not: a host without one states that, and Shell-side control
 * is unaffected either way.
 */
function resolveUserAppSurface({ env = process.env, host, homedir } = {}) {
  const resolved = host || (homedir === undefined ? resolveShellHost({ env }) : resolveShellHost({ env, homedir }))
  const join = resolved.isWindows ? path.win32.join : path.join
  return {
    stateDir: join(resolved.stateDir, 'user-apps'),
    controlEndpoint: resolved.provisionsUserAppControl ? resolved.endpoint('user-app-control') : null,
  }
}

// Only the native Shell can register a document. A token identifies one
// mount, not one package, so a late operation cannot regain authority when
// the same revision opens again. Openings occupy a slot until confirmed.
function createPackageFrames(store, appearancePlugins, stopping) {
  const frames = new Map()
  const refused = () => ({ ok: false, error: 'frame-inactive' })
  function isActive(frame) {
    return !stopping() && frame?.ready === true && frames.get(frame.frameToken) === frame
  }
  async function mount(client, request) {
    const { appId, revision, frameToken, theme, radius } = request || {}
    if (typeof appId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(appId)
        || typeof revision !== 'string' || !/^[a-f0-9]{32}$/.test(revision)
        || typeof frameToken !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(frameToken)
        || frames.has(frameToken) || frames.size >= 64) return refused()
    const frame = { appId, revision, frameToken, client, ready: false }
    frames.set(frameToken, frame)
    try {
      const url = new URL('odk-user-app://app/' + appId + '/' + revision)
      url.searchParams.set('token', frameToken)
      if (typeof theme === 'string') url.searchParams.set('theme', theme)
      if (typeof radius === 'number' || typeof radius === 'string') url.searchParams.set('radius', String(radius))
      const response = await createUserAppResponse(url.href, store, buildUserAppDocument, USER_APP_CSP, { appearancePlugins })
      if (!response.ok) return { ok: false, error: 'revision-unavailable' }
      const html = await response.text()
      if (stopping() || frames.get(frameToken) !== frame) return refused()
      frame.ready = true
      return { ok: true, html }
    } finally {
      if (!frame.ready && frames.get(frameToken) === frame) frames.delete(frameToken)
    }
  }
  function unmount(client, request) {
    const frame = frames.get(request?.frameToken)
    if (!frame || client !== frame.client) return refused()
    frames.delete(frame.frameToken)
    return { ok: true }
  }
  const activeOnly = handler => (client, request) => {
    const frame = frames.get(request?.frameToken)
    if (!isActive(frame) || frame.client !== client || frame.appId !== request.appId || frame.revision !== request.revision) return refused()
    return handler(frame, request)
  }
  return { mount, unmount, isActive, activeOnly, clear: () => frames.clear() }
}

async function startUserAppSystem({
  ipc, broadcast, env = process.env, host = resolveShellHost({ env }), smokeMode = false,
  odkData = null, store: selectedStore, isStopping = () => false, onCleanup, appearancePlugins,
  desktopGeometry, deviceGateway, dataGrants = async () => [], readFutuDisplay,
}) {
  let stopped = false
  let server = null
  let opening = null
  let releasing = null
  let verifier = null
  let packageApi = null
  let packageDevices = null
  let packageData = null
  const releases = new Set()
  const pending = new Set()
  const stopping = () => stopped || isStopping()
  let frames
  const execute = (action, unavailable = () => ({ ok: false, error: 'application-store-unavailable' })) => {
    if (stopping()) return unavailable()
    const value = action()
    if (!value || typeof value.then !== 'function') return value
    const operation = Promise.resolve(value)
    pending.add(operation)
    void operation.then(() => pending.delete(operation), () => pending.delete(operation))
    return operation
  }
  const stop = () => {
    stopped = true
    frames?.clear()
    packageData?.close()
    if (releasing) return releasing
    releasing = (async () => {
      // A cancelled acquisition can still return an owned listener. Keep it
      // until close succeeds, and let the Host retain dependencies on failure.
      try { await opening } catch { /* Failed acquisition owns no listener. */ }
      // Stop admission before draining accepted work, so replacement cannot race
      // an old catalog write or release a provider that work still consumes.
      await packageApi?.close()
      await packageDevices?.close()
      await Promise.allSettled([...pending])
      await selectedStore?.waitForVerification?.()
      await verifier?.close()
      const failures = []
      for (const release of [...releases].reverse()) {
        try { await release(); releases.delete(release) } catch (error) { failures.push(error) }
      }
      if (server) {
        try { await server.close(); server = null } catch (error) { failures.push(error) }
      }
      if (failures.length) throw new AggregateError(failures, 'User application runtime cleanup failed')
    })().finally(() => { releasing = null })
    return releasing
  }
  onCleanup(stop)
  const surface = resolveUserAppSurface({ host })
  if (!selectedStore && !smokeMode) verifier = createUserAppVerifier()
  const store = smokeMode
    ? { list: async () => [], getContent: async () => ({ ok: false, error: 'not-found' }) }
    : selectedStore || createUserAppStore({ workspace: env.ODK_WORKSPACE, stateDir: surface.stateDir, verify: bundle => verifier.verify(bundle),
      ...(desktopGeometry ? { getDesktopGeometry: desktopGeometry.read } : {}) })
  const hostState = host.stateDir
  frames = createPackageFrames(store, appearancePlugins, stopping)
  const { isActive, activeOnly } = frames
  packageApi = createUserAppApi({ store, publicDns: env.ODK_PACKAGE_API_PUBLIC_DNS === 'cloudflare', stateDir: hostState, runtimeDir: env.XDG_RUNTIME_DIR, isActive })
  packageDevices = createUserAppDevices({ store, gateway: deviceGateway, grantsFile: path.join(hostState, 'device-grants.json'), isActive })
  packageData = createUserAppData({ store, registry: odkData?.registry, readFutuDisplay })
  function grantRefresh(load, replace) {
    let generation = 0, latest
    return () => {
      const current = ++generation
      latest = Promise.resolve().then(load).then(records => {
        if (stopping()) return false
        if (current !== generation) return latest
        replace(records)
        return true
      }).catch(() => {
        if (stopping()) return false
        if (current !== generation) return latest
        replace([])
        return false
      })
      return latest
    }
  }
  const refreshDataGrants = grantRefresh(dataGrants, packageData.replaceGrants)
  const futuGrantsFile = env.ODK_FUTU_DISPLAY_GRANTS_FILE
  const refreshFutuGrants = grantRefresh(() => loadFutuDisplayGrants(futuGrantsFile), packageData.replaceFutuDisplayGrants)
  const control = createUserAppControl(store, () => {
    if (stopping()) return
    broadcast('odk-user-apps-changed')
    // An installed revision drives which packages may answer, so a new, replaced
    // or removed revision re-registers what those packages may publish.
    if (odkData) void Promise.resolve(execute(() => odkData.syncPackages())).catch(() => {
      console.error('User application data synchronization failed')
    })
  })
  const bind = (channel, handler) => {
    ipc.handle(channel, (...args) => execute(() => handler(...args)))
    releases.add(() => ipc.removeHandler(channel))
  }
  if (desktopGeometry) {
    bind('odk-user-apps-geometry', (_client, pages) => {
      if (desktopGeometry.update(pages)) broadcast('odk-user-apps-changed')
      return { ok: true }
    })
  }
  bind('odk-user-apps-mount', frames.mount)
  bind('odk-user-apps-unmount', frames.unmount)
  bind('odk-user-apps-api', activeOnly(async (frame, request) => {
    const result = await packageApi.read(frame.appId, frame.revision, request.sourceId, frame, request.invocation)
    return isActive(frame) ? result : { ok: false, error: 'frame-inactive' }
  }))
  bind('odk-user-apps-read-data', activeOnly((frame, request) => {
    return packageData.read(frame.appId, frame.revision, request.readingId, {
      refreshGrants: request.readingId === FUTU_DISPLAY_READING ? refreshFutuGrants : refreshDataGrants,
      isActive: () => isActive(frame),
    })
  }))
  bind('odk-user-apps-device', activeOnly((frame, { request }) => {
    if (!request || typeof request !== 'object' || Array.isArray(request)) return { ok: false, error: 'invalid-device-request' }
    if (request.type === 'read' && Object.keys(request).length === 1) return packageDevices.read(frame)
    if (request.type === 'send' && Object.keys(request).length === 3) return packageDevices.send(frame, request.peer, request.payload)
    return { ok: false, error: 'invalid-device-request' }
  }))
  bind('odk-user-apps-list', () => control.dispatch({ command: 'list' }))
  bind('odk-user-apps-dispatch', (_client, request) => control.dispatch(request))
  bind('odk-user-apps-publish', activeOnly((frame, request) => {
    if (!store.withCurrentRevision) return { ok: false, error: 'revision-unavailable' }
    return store.withCurrentRevision(frame.appId, frame.revision, () => {
      if (!isActive(frame)) return { ok: false, error: 'frame-inactive' }
      return odkData?.registry.publish(frame.appId, request.data) ?? { ok: false, error: 'unknown-reading' }
    })
  }))
  if (smokeMode || !surface.controlEndpoint) return
  try {
    if (stopping()) return
    // The endpoint's authentication is the channel's own, so the token is read
    // where this host needs one and left alone where ownership already proves it.
    const channelToken = await readOrCreateToken({ stateDir: host.stateDir })
    if (stopping()) return
    opening = listenUserAppControl({ socketPath: surface.controlEndpoint,
      control: { dispatch: request => Promise.resolve(execute(() => control.dispatch(request))) }, channelToken, platform: host.platform })
      .then(listening => { server = listening })
    await opening
  } catch {
    console.error('User application control socket unavailable; desktop controls remain available')
  }
  if (stopping()) await stop()
}

module.exports = { startUserAppSystem, resolveUserAppSurface }
