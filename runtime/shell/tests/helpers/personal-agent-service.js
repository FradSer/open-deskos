'use strict'

const { PassThrough } = require('node:stream')
const { createInterface } = require('node:readline')
const { setTimeout: pause } = require('node:timers/promises')
const { createServiceBridge } = require('../../src/service-bridge')
const { createPluginHost } = require('../../src/plugin-host')
const { createMainPlugins } = require('../../src/plugins/main-composition')

async function until(check, message, timeout = 10000) {
  const deadline = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await pause(25)
  } while (Date.now() < deadline)
  throw Error(typeof message === 'function' ? message() : message)
}

// Drive the same private request and event protocol as the native Shell.
// Each suite supplies its own resident endpoint and any required providers.
function personalAgentService(client, { openExternal, capabilities, pluginIds = new Set(['odk.system.personal-agent']) } = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const bridge = createServiceBridge({ input, output })
  const host = createPluginHost({ capabilities: {
    ...capabilities, ipc: bridge.ipc, broadcast: bridge.send,
    'system.personal-agent': { create: () => client, options: {}, smokeMode: false, isClient: bridge.isClient, openExternal },
  } })
  for (const plugin of createMainPlugins()) if (pluginIds.has(plugin.manifest.id)) host.register(plugin)
  const pending = new Map()
  const subscribers = new Set()
  let current, serial = 0
  createInterface({ input: output }).on('line', line => {
    const { id, result, error, event, args } = JSON.parse(line)
    if (event === 'odk-personal-agent-status') {
      current = args[0]
      for (const subscriber of subscribers) subscriber(current)
    }
    const request = pending.get(id)
    if (request) {
      pending.delete(id)
      if (error) request.reject(Error(error))
      else request.resolve(result)
    }
  })
  function call(name, ...args) {
    if (bridge.signal.aborted) return Promise.reject(Error('Service closed'))
    const id = ++serial
    const request = Promise.withResolvers()
    pending.set(id, request)
    input.write(JSON.stringify({ id, method: 'odk-personal-agent-' + name, args }) + '\n')
    return request.promise
  }
  return {
    call,
    snapshot: () => current,
    subscribe(callback) { subscribers.add(callback); return () => subscribers.delete(callback) },
    async start() {
      await host.start()
      bridge.ready()
      current ??= await call('status')
    },
    async close() {
      bridge.close()
      for (const request of pending.values()) request.reject(Error('Service closed'))
      pending.clear()
      subscribers.clear()
      input.end()
      output.end()
      await host.stop()
    },
  }
}

module.exports = { personalAgentService, until }
