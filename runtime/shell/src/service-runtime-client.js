'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { shellLayout, isPackagedIntegration } = require('./shell-layout')
const execute = promisify(execFile)

function serviceRuntimeLauncher(shell = path.resolve(__dirname, '..')) {
  const packaged = shellLayout(shell) === 'release'
  const roots = packaged ? [shell] : [path.resolve(shell, '../..'), shell, path.dirname(shell)]
  return roots.map(root => path.join(root, 'integrations/service-runtime/service_runtime.py'))
    .find(file => packaged ? isPackagedIntegration(shell, file) : fs.existsSync(file))
}

function createServiceRuntimeClient({ stateDir, env = process.env, run = execute, launcher = serviceRuntimeLauncher() } = {}) {
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir)) throw Error('invalid-service-state-directory')
  const environment = Object.fromEntries(['HOME', 'XDG_STATE_HOME', 'PATH', 'LANG', 'LC_ALL', 'TZ'].filter(key => typeof env[key] === 'string').map(key => [key, env[key]]))
  async function call(args, timeout = 2000) {
    if (!launcher) throw Error('service-runtime-unavailable')
    try {
      const { stdout } = await run(env.ODK_SERVICE_RUNTIME_PYTHON || 'python3', [launcher, '--state-dir', stateDir, ...args],
        { env: environment, shell: false, timeout, maxBuffer: 65536, encoding: 'utf8', windowsHide: true })
      return JSON.parse(stdout)
    } catch { throw Error('service-runtime-unavailable') }
  }
  return {
    async prepare(source, configFile, revision) {
      if (!path.isAbsolute(source || '') || !path.isAbsolute(configFile || '') || !/^[a-f0-9]{64}$/.test(revision || '')) throw Error('invalid-service-preparation')
      return call(['prepare', source, '--config', configFile, '--trust', '--expected-revision', revision], 60000)
    },
    async activate(id, revision, expectedCurrentRevision) {
      if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(id || '') || !/^[a-f0-9]{64}$/.test(revision || '')
        || (expectedCurrentRevision !== 'none' && !/^[a-f0-9]{64}$/.test(expectedCurrentRevision || ''))) throw Error('invalid-service-activation')
      return call(['activate-prepared', id, '--revision', revision, '--expected-current-revision', expectedCurrentRevision], 120000)
    },
    async inspect(id) {
      if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(id || '')) throw Error('invalid-service-id')
      return call(['inspect', id, '--allow-missing'])
    },
    async disable(id, expectedRevision) {
      if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(id || '') || !/^[a-f0-9]{64}$/.test(expectedRevision || '')) throw Error('invalid-service-id')
      return call(['disable', id, '--expected-revision', expectedRevision], 120000)
    },
    async authorization({ serviceId, revision }) {
      if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(serviceId || '') || !/^[a-f0-9]{64}$/.test(revision || '')) throw Error('invalid-service-id')
      const result = await call(['authorize', serviceId, '--revision', revision])
      if (result?.approved !== true || result.id !== serviceId || result.revision !== revision || !/^[A-Za-z0-9_-]{16,128}$/.test(result.generation || '')) throw Error('service-not-authorized')
      return result
    },
    async authorize({ serviceId, revision, generation }) {
      if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(serviceId || '') || !/^[a-f0-9]{64}$/.test(revision || '')
        || !/^[A-Za-z0-9_-]{16,128}$/.test(generation || '')) return false
      try {
        const result = await call(['authorize', serviceId, '--revision', revision, '--generation', generation])
        return result?.approved === true && result.id === serviceId && result.revision === revision && result.generation === generation
      } catch { return false }
    },
    async candidate(directory) {
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw Error('invalid-candidate-directory')
      return call(['candidate', directory])
    },
  }
}

module.exports = { createServiceRuntimeClient, serviceRuntimeLauncher }
