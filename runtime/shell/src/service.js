'use strict'

// stdout is reserved for the parent protocol, including during module loading.
if (require.main === module) {
  const { Console } = require('node:console')
  globalThis.console = new Console(process.stderr)
}

const os = require('node:os')
const path = require('node:path')
const { createServiceBridge } = require('./service-bridge')
const { createRemoteBridgeClient, resolveRemoteBridgeSocketPath } = require('./remote-bridge-client')
const { resolveShellHost } = require('./platform')

const { resolveOpenCodeGoConfig, fetchOpenCodeGo } = require('./opencode-go')
const { createAppManagerEndpoint } = require('./app-manager-endpoint')
const { createCameraSource, createCameraCaptureProvider } = require('./camera-source')
const { createPiSessionsSource, createConfiguredPiSessionReader } = require('./pi-sessions-source')
const { createOdkLinkClient, createOdkLinkTransport } = require('./odk-link-client')
const { createPiSessionEventsSource } = require('./pi-session-events-source')
const { readAgentSessionEvents: readSessionEvents } = require('./agent-sessions-client')
const { createHydraSource, connectHydraMqtt } = require('./hydra-mqtt')
const { createPersonalAgentClient, resolvePersonalAgentSocketPath } = require('./personal-agent-client')
const { createWeReadSource } = require('./weread-source')
const { createFutuSource } = require('./futu-source')
const { createWeatherSource } = require('./weather-source')
const { startUserAppSystem, resolveUserAppSurface } = require('./user-app-system')
const { createUserAppVerifier } = require('./user-app-verifier')
const { createShellOdkData } = require('./odk-data')
const { createGeneratedServicePlatform } = require('./generated-service-platform')
const { createServiceRuntimeClient } = require('./service-runtime-client')
const { listenOdkData } = require('./odk-data-control')
const { createPluginHost } = require('./plugin-host')
const { resolveStartupDisabled, readConfig, resolveConfigPath } = require('./plugin-config')
const { loadDevelopmentPlugins, loadAppearanceReplacements } = require('./development-plugins')
const { loadNativePlugins, loadNativeAppearancePlugins } = require('./native-plugin-loader')
const { createNativeRuntimeActivator } = require('./native-runtime-activation')
const { selectAppearancePlugins } = require('./appearance-plugins')
const { createMainPlugins } = require('./plugins/main-composition')
const { createFrameReadyEvents } = require('./frame-ready')
const { resolveHostedPiSocketPath } = require('./odk-link-host-adapter')
const { SYSTEM_PORTS } = require('./plugins/system-channels')
const { READING_PORT } = require('./plugins/personal-agent-readings')
const { projectHydraForDisplay } = require('./hydra-projection')


async function runService({ bridge, smokeMode = false, env = process.env, shellHost = resolveShellHost({ env }) }) {
  const { ipc, signal, isClient, send: broadcast } = bridge
  const isStopping = () => signal.aborted
  let pluginConfig = { version: 1, plugins: {} }
  if (!smokeMode) {
    try { pluginConfig = readConfig(resolveConfigPath(env)) }
    catch (error) { console.error('Plugin configuration unavailable:', error.message) }
  }
  const disabledPlugins = resolveStartupDisabled(env, undefined, pluginConfig)
  const appearanceReplacements = []
  if (!smokeMode) {
    const report = id => console.error('Appearance selection unavailable:', id)
    appearanceReplacements.push(...loadAppearanceReplacements(pluginConfig, { disabled: disabledPlugins, report }))
    const native = await loadNativeAppearancePlugins(pluginConfig, {
      env, disabled: disabledPlugins, existingPlugins: appearanceReplacements.map(manifest => ({ manifest })), report,
    })
    appearanceReplacements.push(...native.map(entry => entry.manifest))
  }
  if (isStopping()) return
  const appearancePlugins = selectAppearancePlugins(appearanceReplacements)
  if (smokeMode || !shellHost.endpoint('plugin-diagnostics')) disabledPlugins.push('odk.system.plugin-diagnostics')
  if (smokeMode || !shellHost.endpoint('plugin-control')) disabledPlugins.push('odk.system.plugin-control')
  if (smokeMode || !shellHost.endpoint('renderer-plugin-control')) disabledPlugins.push('odk.system.renderer-control')
  if (!shellHost.supported) console.error('Unsupported Shell Host:', shellHost.id)
  let remoteSocketPath = null
  if (!smokeMode) {
    try { remoteSocketPath = resolveRemoteBridgeSocketPath(env, shellHost) }
    catch (error) { console.error('Remote Bridge disabled:', error.message) }
  }
  let lastFutuRejection = null
  const { createUserAppStore } = require('./user-app-store')
  const desktopGeometry = require('./user-app-geometry').createDesktopGeometry()
  const frames = createFrameReadyEvents()
  const servicePush = readingIds => pluginHost.get(SYSTEM_PORTS.serviceNotifications)?.publish(readingIds)
  const pluginHost = createPluginHost({
    disabled: disabledPlugins,
    onError: (id, error) => console.error(`plugin ${id} failed: ${error.message}`),
    capabilities: {
      'shell.frames': { subscribe: frames.subscribe },
      'system.renderer-diagnostics': { ipc, isClient, send: broadcast },
      'system.renderer-control': { ipc, isClient, send: broadcast, endpoint: shellHost.endpoint('renderer-plugin-control'),
        stateDir: shellHost.stateDir, platform: shellHost.platform, smokeMode },
      'system.hosted-pi-diagnostics': { endpoint: () => smokeMode ? null : resolveHostedPiSocketPath(env) },
      'plugin.diagnostics': { endpoint: shellHost.endpoint('plugin-diagnostics'), stateDir: shellHost.stateDir, platform: shellHost.platform, smokeMode, snapshot: () => pluginHost.list() },
      'plugin.control': { endpoint: shellHost.endpoint('plugin-control'), stateDir: shellHost.stateDir, platform: shellHost.platform, smokeMode,
        snapshot: () => pluginHost.list(), setEnabled: (id, enabled) => pluginHost.setEnabled(id, enabled),
        activate: (id, options) => activateNative(id, options) },
      ipc,
      broadcast,
      'desk.catalog': { create: createUserAppStore, createVerifier: createUserAppVerifier, smokeMode, options: {
        workspace: env.ODK_WORKSPACE,
        getDesktopGeometry: desktopGeometry.read,
        stateDir: resolveUserAppSurface({ host: shellHost }).stateDir,
      } },
      'desk.futu': { create: createFutuSource, env, report: message => console.error(message), options: {
        onUpdate: id => servicePush([id]),
        runtimeDir: path.join(env.XDG_RUNTIME_DIR || os.tmpdir(), 'odk'),
        stateDir: shellHost.stateDir,
        onReject: reason => {
          if (reason === lastFutuRejection) return
          lastFutuRejection = reason
          console.error(`futu service plugin refused a connection: ${reason}`)
        },
        onRefuse: (id, reason) => console.error(`futu service ${id} is not listening: ${reason}`),
      } },
      'desk.data': { create: createShellOdkData, smokeMode, onUpdate: id => servicePush([id]),
        createGenerated: ({ registry }) => createGeneratedServicePlatform({ registry,
          configFile: env.ODK_GENERATED_PLUGIN_CONFIG,
          authorize: record => createServiceRuntimeClient({ stateDir: env.ODK_SERVICE_RUNTIME_STATE
            || path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'odk-service-runtime') }).authorize(record),
          onUpdate: id => servicePush([id]), report: code => console.error(code),
        }) },
      'desk.refresh': { smokeMode, setInterval, clearInterval, report: message => console.error(message) },
      'desk.user-apps': { start: startUserAppSystem, smokeMode, isStopping, options: {
        ipc, broadcast, env, host: shellHost, smokeMode, appearancePlugins, desktopGeometry,
      } },
      'desk.link': { listen: listenOdkData, smokeMode, enabled: shellHost.provisionsOdkData, report: message => console.error(message), options: {
        endpoint: shellHost.odkDataEndpoint, stateDir: shellHost.stateDir, platform: shellHost.platform,
      } },
      'system.personal-agent': { create: createPersonalAgentClient, smokeMode, openExternal: url => broadcast('odk-open-external', url), isClient, options: {
        socketPath: smokeMode ? null : resolvePersonalAgentSocketPath(env, shellHost), host: shellHost,
      } },
      'system.remote-link': { create: createRemoteBridgeClient, smokeMode, options: { socketPath: remoteSocketPath, host: shellHost } },
      'system.app-manager': { create: createAppManagerEndpoint },
      'source.odk-link': { create: createOdkLinkClient, createTransport: createOdkLinkTransport, options: smokeMode ? { socketPath: '' } : { env, host: shellHost, onCompletion: () => servicePush(['odk.app.pi-sessions.completed']) } },
      'source.pi-sessions': { create: createPiSessionsSource, configured: createConfiguredPiSessionReader,
        options: smokeMode ? { env: {}, scanLocal: async () => ({ ok: false, error: 'offline', sessions: [], workspaces: [], summary: null, scannedAt: null }) } : { env } },
      'source.pi-events': { create: createPiSessionEventsSource, readLocal: smokeMode ? async () => ({ ok: false, reason: 'offline' }) : readSessionEvents },
      'source.camera': { create: createCameraSource, provider: createCameraCaptureProvider, options: smokeMode ? { device: '' } : {} },
      'source.device-gateway': { create: require('./device-bridge-source').createBridgeDeviceSource, options: {
        authorize: isClient,
      } },
      'source.personal-agent-readings': { endpoint: smokeMode ? null : shellHost.endpoint('personal-agent-control'), tokenFile: shellHost.localChannelTokenFile, platform: shellHost.platform },
      'source.quota': { read: options => fetchOpenCodeGo(smokeMode ? { configured: false } : resolveOpenCodeGoConfig(env), options), onUpdate: () => servicePush(['odk.page.quota']) },
      'source.hydra': { create: createHydraSource, connect: connectHydraMqtt,
        project: local => projectHydraForDisplay(local, pluginHost.get(SYSTEM_PORTS.personalAgent), pluginHost.get(READING_PORT)),
        createDefault: require('./hydra-espnow').createHydraEspNowSource, options: {
        profileFile: smokeMode ? undefined : path.join(shellHost.stateDir, 'hydra-espnow.json'),
        controlKeyFile: smokeMode ? undefined : path.join(shellHost.stateDir, 'hydra-control.key'),
        controlPlanFile: smokeMode ? undefined : path.join(shellHost.stateDir, 'hydra-control-plan-sequences.json'),
        authorize: isClient,
        source: smokeMode ? undefined : env.ODK_HYDRA_SOURCE,
        url: smokeMode ? undefined : env.ODK_HYDRA_MQTT_URL,
        topicPrefix: env.ODK_HYDRA_MQTT_TOPIC,
        onUpdate: () => servicePush(['odk.tile.hydra']),
      } },
      'source.weread': { create: createWeReadSource, options: smokeMode ? { apiKey: '' } : {
        cacheFile: path.join(shellHost.stateDir, 'weread-highlights.json'),
        onLatestUpdate: () => servicePush(['odk.tile.weread.latest']),
      } },
      'source.weather': { create: createWeatherSource, options: smokeMode ? { latitude: null, longitude: null } : {
        cacheFile: path.join(shellHost.stateDir, 'weather-reading.json'),
        onUpdate: () => servicePush(['odk.tile.weather']),
      } },
    },
  })
  let developmentPlugins = []
  if (!smokeMode) {
    try { developmentPlugins = loadDevelopmentPlugins(pluginConfig, { disabled: disabledPlugins,
      report: id => console.error(`development plugin unavailable: ${id}`) }) }
    catch (error) { console.error(`development plugins unavailable: ${error.message}`) }
    developmentPlugins.push(...await loadNativePlugins(pluginConfig, { env, disabled: disabledPlugins, existingPlugins: developmentPlugins,
      report: id => console.error(`native plugin unavailable: ${id}`) }))
    if (isStopping()) return
  }
  let plugins
  let defaults
  try {
    plugins = createMainPlugins({ developmentPlugins: developmentPlugins.filter(plugin => !plugin.replacement),
      replacementPlugins: developmentPlugins.filter(plugin => plugin.replacement), onDefaults: definitions => { defaults = definitions } })
  } catch (error) {
    console.error(`development replacements unavailable: ${error.message}`)
    plugins = createMainPlugins({ onDefaults: definitions => { defaults = definitions } })
  }
  for (const plugin of plugins) pluginHost.register(plugin)
  const activateNative = createNativeRuntimeActivator({ host: pluginHost, env, defaults })
  ipc.handle('odk-shell-config', () => ({ disabledPlugins, appearanceReplacements }))

  // stop() delivers cancellation synchronously. This must also happen when
  // the parent closes its input while a catalog or listener is starting.
  const shutdown = new Promise(resolve => {
    signal.addEventListener('abort', () => resolve(pluginHost.stop()), { once: true })
  })
  try {
    const started = await pluginHost.start()
    if (!signal.aborted) {
      // A degraded desk can still render a frame. Smoke must reject the package.
      if (smokeMode && started.some(record => ['failed', 'cleanup-failed', 'cleanup-blocked'].includes(record.state))) {
        throw Error('Shell smoke plugin startup failed')
      }
      bridge.ready()
      frames.publish({ send: broadcast })
    }
  } catch (error) {
    bridge.close()
    await shutdown
    throw error
  }
  const records = await shutdown
  if (records.some(record => ['cleanup-failed', 'cleanup-blocked'].includes(record.state))) {
    throw Error('Service shutdown retained resources')
  }
}

if (require.main === module) {
  const bridge = createServiceBridge()
  process.once('SIGINT', bridge.close)
  process.once('SIGTERM', bridge.close)
  // Keep Node alive for the verifier's eight-second deadline, child exit
  // and profile cleanup. Unref after shutdown to bound only leaked handles.
  let deadline
  bridge.signal.addEventListener('abort', () => {
    deadline = setTimeout(() => { console.error('Service shutdown timed out'); process.exit(1) }, 12_000)
  }, { once: true })
  runService({ bridge, smokeMode: process.argv.includes('--smoke') }).catch(() => {
    console.error('Shell service failed')
    process.exitCode = 1
    bridge.close()
  }).finally(() => deadline?.unref())
}

module.exports = { runService }
