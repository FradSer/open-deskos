'use strict'

const { listenOdkData } = require('./odk-data-control')
const { createUiRequests } = require('./ui-requests')

const ID = 'odk.system.renderer-control'
const SCOPE = 'shell-ui'
const PLUGIN_ID = /^odk\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/

function validateReply(reply, command) {
  if (Object.keys(reply).some(key => !['requestId', 'result'].includes(key))
    || Buffer.byteLength(JSON.stringify(reply)) > 16384) throw Error('invalid report')
  const { result } = reply
  if (result?.ok === false && Object.keys(result).every(key => ['ok', 'error'].includes(key))
    && ['invalid-command', 'unknown-plugin', 'runtime-unavailable', 'lifecycle-failed'].includes(result.error)) return result
  if (result?.ok !== true || result.scope !== SCOPE) throw Error('invalid result')
  if (command.command === 'inventory') {
    if (Object.keys(result).some(key => !['ok', 'scope', 'plugins'].includes(key))
      || !Array.isArray(result.plugins) || !result.plugins.length || result.plugins.length > 128) throw Error('invalid inventory')
    const identities = new Set()
    for (const plugin of result.plugins) {
      if (!plugin || Object.keys(plugin).some(key => !['pluginId', 'host'].includes(key))
        || typeof plugin.pluginId !== 'string' || !PLUGIN_ID.test(plugin.pluginId) || plugin.host !== SCOPE || identities.has(plugin.pluginId)) throw Error('invalid inventory')
      identities.add(plugin.pluginId)
    }
  } else if (Object.keys(result).some(key => !['ok', 'scope', 'pluginId', 'enabled', 'state'].includes(key))
    || result.pluginId !== command.pluginId || result.enabled !== (command.command === 'enable')
    || result.state !== (result.enabled ? 'running' : 'disabled')) throw Error('invalid receipt')
  return result
}

function createRendererManagement(config) {
  const requests = createUiRequests(config, 'odk-renderer-control')
  return {
    close: requests.close,
    async dispatch(request) {
      const inventory = request?.command === 'inventory'
      if (!request || !['inventory', 'enable', 'disable'].includes(request.command)
        || Object.keys(request).some(key => !['v', 'id', 'command', ...(inventory ? [] : ['pluginId'])].includes(key))) {
        return { ok: false, error: 'invalid-command' }
      }
      if (!inventory && (typeof request.pluginId !== 'string' || !PLUGIN_ID.test(request.pluginId))) {
        return { ok: false, error: 'unknown-plugin' }
      }
      const command = { command: request.command, ...(inventory ? {} : { pluginId: request.pluginId }) }
      try {
        const reply = await requests.request(command, config.timeoutMs ?? (inventory ? 500 : 25000))
        return validateReply(reply, command)
      } catch (error) {
        if (error.message === 'busy') return { ok: false, error: 'runtime-busy' }
        if (inventory) return { ok: false, error: 'inventory-unavailable' }
        const reason = ['stopped', 'timeout', 'send-failed'].includes(error.message) ? error.message : 'invalid-response'
        return { ok: false, error: 'ui-' + reason + '; operation outcome unknown' }
      }
    },
  }
}

function createRendererControlPlugin() {
  return {
    manifest: { schemaVersion: 1, id: ID, name: 'UI runtime control', version: '1.0.0',
      kind: 'system', host: 'shell-service', provides: [], requires: [], permissions: ['system.renderer-control'] },
    create(ctx) {
      const config = ctx.capability('system.renderer-control')
      const control = createRendererManagement({ ...config, signal: ctx.signal })
      let server
      ctx.onCleanup(async () => {
        control.close()
        if (server) { await server.close(); server = null }
      })
      return { async start() {
        if (ctx.signal.aborted) return
        if (config.smokeMode || !config.endpoint) throw Error('UI control channel unavailable')
        server = await listenOdkData({ ...config, requestTimeoutMs: 30000, control })
      } }
    },
  }
}

module.exports = { createRendererManagement, createRendererControlPlugin }
