'use strict'

const fs = require('node:fs/promises')
const net = require('node:net')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { boundedJson } = require('./user-app-local-source')

const ID = /^[a-z][a-z0-9-]{0,63}$/
const ACTION = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const REVISION = /^[a-f0-9]{32}$/
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const named = (value, regex) => typeof value === 'string' && value.length <= 64 && regex.test(value)

function parseServiceActions(actions = []) {
  if (!Array.isArray(actions) || actions.length > 8 || new Set(actions).size !== actions.length
    || actions.some(action => !named(action, ACTION) || action === 'read')) throw Error('invalid-service-actions')
  return [...actions]
}

async function grantedService(stateDir, key) {
  if (typeof process.getuid !== 'function' || !path.isAbsolute(stateDir || '')) return null
  try {
    const config = await boundedJson(path.join(stateDir, 'package-service-grants.json'), 16384, true)
    if (Object.keys(config).length !== 2 || config.schemaVersion !== 1 || !Array.isArray(config.grants)
      || config.grants.length > 64) return null
    const grants = new Map()
    for (const grant of config.grants) {
      if (!object(grant) || Object.keys(grant).length !== 5 || !named(grant.appId, ID) || !named(grant.revision, REVISION)
        || !named(grant.sourceId, ID) || !named(grant.service, ID) || !Object.hasOwn(grant, 'actions')) return null
      const identity = `${grant.appId}:${grant.revision}:${grant.sourceId}`
      if (grants.has(identity)) return null
      grants.set(identity, { service: grant.service, actions: parseServiceActions(grant.actions) })
    }
    return grants.get(key) || null
  } catch { return null }
}

async function requestPackageService(runtimeDir, service, view, command, input, { signal, timeoutMs }) {
  if (!path.isAbsolute(runtimeDir || '') || !named(service, ID)) throw Error('service-unavailable')
  const directory = path.join(runtimeDir, 'odk-package-services')
  const endpoint = path.join(directory, service + '.sock')
  const [folder, socket] = await Promise.all([fs.lstat(directory), fs.lstat(endpoint)])
  if (!folder.isDirectory() || folder.uid !== process.getuid() || folder.mode & 0o077
    || await fs.realpath(directory) !== directory || !socket.isSocket() || socket.uid !== process.getuid() || socket.mode & 0o077
    || signal.aborted) throw Error('service-unavailable')
  const id = randomUUID()
  const encoded = JSON.stringify({ v: 1, id, command, view, ...(input === undefined ? {} : { input }) }) + '\n'
  if (Buffer.byteLength(encoded) > 4096) throw Error('invalid-api-request')
  return new Promise((resolve, reject) => {
    const client = net.createConnection(endpoint)
    const abort = () => client.destroy(Error('service-unavailable'))
    const timer = setTimeout(abort, timeoutMs)
    signal.addEventListener('abort', abort, { once: true })
    let size = 0
    const chunks = []
    client.once('connect', () => client.write(encoded))
    client.on('data', chunk => {
      size += chunk.length
      if (size > 65536) return abort()
      chunks.push(chunk)
      if (!chunk.includes(10)) return
      try {
        const line = Buffer.concat(chunks).toString('utf8')
        if (!line.endsWith('\n') || line.indexOf('\n') !== line.length - 1) throw Error()
        const reply = JSON.parse(line)
        if (!object(reply) || reply.v !== 1 || reply.id !== id || Object.keys(reply).length !== 4) throw Error()
        if (reply.ok === true && object(reply.body)) resolve({ ok: true, body: reply.body })
        else if (reply.ok === false && named(reply.error, ACTION)) resolve({ ok: false, error: reply.error })
        else throw Error()
        client.destroy()
      } catch { abort() }
    })
    client.once('error', reject)
    client.once('close', () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      reject(Error('service-unavailable'))
    })
  })
}

module.exports = { parseServiceActions, grantedService, requestPackageService }
