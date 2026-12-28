'use strict'

const { sanitizeRuntimePlugins } = require('./plugin-runtime-report')
const { createUiRequests } = require('./ui-requests')

const RENDERER_RUNTIME_PORT = 'odk:plugin-runtime/shell-ui/v1'

function createRendererDiagnosticsPlugin() {
  return {
    manifest: { schemaVersion: 1, id: 'odk.system.renderer-diagnostics', name: 'UI lifecycle diagnosis',
      version: '1.0.0', kind: 'system', host: 'shell-service', provides: [{ interface: RENDERER_RUNTIME_PORT }],
      requires: [], permissions: ['system.renderer-diagnostics'] },
    create(ctx) {
      const config = ctx.capability('system.renderer-diagnostics')
      const requests = createUiRequests({ ...config, signal: ctx.signal }, 'odk-plugin-runtime')
      ctx.onCleanup(requests.close)
      const runtime = { host: 'shell-ui', instance: 'shell' }
      return { ports: { [RENDERER_RUNTIME_PORT]: { async snapshot() {
        try {
          const report = await requests.request({}, config.timeoutMs ?? 500)
          return [{ ...runtime, state: 'available', plugins: sanitizeRuntimePlugins(report, runtime.host) }]
        } catch (error) {
          const reason = ['busy', 'timeout', 'send-failed', 'stopped'].includes(error.message) ? error.message : 'invalid-report'
          return [{ ...runtime, state: 'unavailable', reason, plugins: [] }]
        }
      } } } }
    },
  }
}

module.exports = { createRendererDiagnosticsPlugin, RENDERER_RUNTIME_PORT, sanitizeRuntimePlugins }
