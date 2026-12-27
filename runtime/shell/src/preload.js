const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('odkRendererControlBridge', {
  onRequest(listener) {
    const handler = (_event, request) => listener(request)
    ipcRenderer.on('odk-renderer-control-request', handler)
    return () => ipcRenderer.removeListener('odk-renderer-control-request', handler)
  },
  report: (requestId, result) => ipcRenderer.send('odk-renderer-control-report', { requestId, result }),
})

contextBridge.exposeInMainWorld('odkRendererPluginBridge', {
  list: () => ipcRenderer.invoke('odk-renderer-development-plugins'),
})

function onDataChanged(listener) {
  const handler = (_event, readingIds) => listener(readingIds)
  ipcRenderer.on('odk-data-changed', handler)
  return () => ipcRenderer.removeListener('odk-data-changed', handler)
}

contextBridge.exposeInMainWorld('odkPlatform', {
  getOpenCodeGoStatus: request => ipcRenderer.invoke('odk-opencode-go-status', request),
  onDataChanged,
  onSubscriptionChanged(listener) {
    return onDataChanged(ids => {
      if (Array.isArray(ids) && ids.includes('odk.page.quota')) listener()
    })
  },
  getCameraFrame: () => ipcRenderer.invoke('odk-camera-frame'),
  getDeviceGateway: () => ipcRenderer.invoke('odk-device-gateway', { type: 'status' }),
  deviceGatewayAction: (request) => ipcRenderer.invoke('odk-device-gateway', request),
  getPiSessions: () => ipcRenderer.invoke('odk-pi-sessions'),
  getPiSessionEvents: (request) => ipcRenderer.invoke('odk-pi-session-events', request),
  getHydraStatus: () => ipcRenderer.invoke('odk-hydra-status'),
  getHydraDevice: () => ipcRenderer.invoke('odk-hydra-device', { type: 'status' }),
  hydraDeviceAction: (request) => ipcRenderer.invoke('odk-hydra-device', request),
  getWeReadHighlight: () => ipcRenderer.invoke('odk-weread-highlight'),
  getFutuHoldings: (request) => ipcRenderer.invoke('odk-futu-holdings', request),
  getWeatherStatus: (request) => ipcRenderer.invoke('odk-weather-status', request),
  listApps: () => ipcRenderer.invoke('odk-app-manager-list'),
  getAppState: (appId) => ipcRenderer.invoke('odk-app-manager-state', appId),
  dispatchIntent: (intent) => ipcRenderer.invoke('odk-app-manager-intent', intent),
})

contextBridge.exposeInMainWorld('odkUserApps', {
  readData: (appId, revision, frameToken, readingId) => ipcRenderer.invoke('odk-user-apps-read-data', { appId, revision, frameToken, readingId }),
  deviceRequest: (appId, revision, frameToken, request) => ipcRenderer.invoke('odk-user-apps-device', { appId, revision, frameToken, request }),
  reportGeometry: pages => ipcRenderer.send('odk-user-apps-geometry', pages),
  list: () => ipcRenderer.invoke('odk-user-apps-list'),
  readApi: (appId, revision, sourceId, frameToken, invocation) => ipcRenderer.invoke('odk-user-apps-api', { appId, revision, sourceId, frameToken,
    ...(invocation === undefined ? {} : { invocation }) }),
  dispatch: (request) => ipcRenderer.invoke('odk-user-apps-dispatch', request),
  // Declared Data: a package publishes what its manifest declared, and the Shell
  // decides what of that is a reading. Publishing is not an authority to change
  // anything, so the frame's own app id is all this needs.
  publishData: (appId, data) => ipcRenderer.invoke('odk-user-apps-publish', { appId, data }),
  subscribe(listener) {
    const handler = () => listener()
    ipcRenderer.on('odk-user-apps-changed', handler)
    return () => ipcRenderer.removeListener('odk-user-apps-changed', handler)
  },
})

contextBridge.exposeInMainWorld('odkPersonalAgent', {
  botCommand: command => ipcRenderer.invoke('odk-personal-agent-bot', command),
  openAuthUrl: url => ipcRenderer.invoke('odk-personal-agent-auth-open',url),
  configure: command => ipcRenderer.invoke('odk-personal-agent-config',command),
  onMic(listener) {
    const handler = () => listener()
    ipcRenderer.on('odk-personal-agent-mic', handler)
    return () => ipcRenderer.removeListener('odk-personal-agent-mic', handler)
  },
  toggle: () => ipcRenderer.invoke('odk-personal-agent-toggle'),
  cancelRecording: () => ipcRenderer.invoke('odk-personal-agent-cancel'),
  stopTurn: ownerTurnId => ipcRenderer.invoke('odk-personal-agent-stop-turn', ownerTurnId),
  supportsReplyTo: true,
  sendText: (text, replyTo) => replyTo === undefined ? ipcRenderer.invoke('odk-personal-agent-text', text) : ipcRenderer.invoke('odk-personal-agent-text', text, replyTo),
  replyAction: id => ipcRenderer.invoke('odk-personal-agent-reply-action', id),
  getStatus: () => ipcRenderer.invoke('odk-personal-agent-status'),
  consumerReady: (id) => ipcRenderer.invoke('odk-personal-agent-consumer-ready', id),
  openProposalGmail: (proposalId, messageId) => ipcRenderer.invoke('odk-personal-agent-gmail-open', proposalId, messageId),
  proposalCommand: (command) => ipcRenderer.invoke('odk-personal-agent-proposal', command),
  subscribe(listener) {
    const handler = (_event, update) => listener(update)
    ipcRenderer.on('odk-personal-agent-status', handler)
    return () => ipcRenderer.removeListener('odk-personal-agent-status', handler)
  },
})

contextBridge.exposeInMainWorld('odkRemote', {
  publishPageState: (state) => ipcRenderer.invoke('odk-remote-publish-page-state', state),
  subscribeLinkState(listener) {
    let active = true
    let received = false
    const handler = (_event, update) => {
      if (!active) return
      received = true
      listener(update.state)
    }
    ipcRenderer.on('odk-remote-link-state', handler)
    ipcRenderer.invoke('odk-remote-link-state').then(update => {
      if (active && !received) listener(update.state)
    }, () => {}).catch(error => console.error('Remote Link callback failed:', error))
    return () => {
      active = false
      ipcRenderer.removeListener('odk-remote-link-state', handler)
    }
  },
  subscribeNavigation(listener) {
    const handler = (_event, navigation) => listener(navigation.direction)
    ipcRenderer.on('odk-remote-navigation', handler)
    return () => ipcRenderer.removeListener('odk-remote-navigation', handler)
  },
  subscribeInput(listener) {
    const handler = (_event, payload) => {
      if (typeof payload === 'object' && payload !== null) {
        listener(payload.input, payload.action)
      } else {
        listener(payload)
      }
    }
    ipcRenderer.on('odk-remote-input', handler)
    return () => ipcRenderer.removeListener('odk-remote-input', handler)
  },
})


contextBridge.exposeInMainWorld('odkPluginDiagnosis', {
  onRequest(listener) {
    const handler = (_event, request) => listener(request)
    ipcRenderer.on('odk-plugin-runtime-request', handler)
    return () => ipcRenderer.removeListener('odk-plugin-runtime-request', handler)
  },
  report: (requestId, plugins) => ipcRenderer.send('odk-plugin-runtime-report', { requestId, plugins }),
})
