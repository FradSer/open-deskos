'use strict'

const { createUiRequests } = require('../../src/ui-requests')
const { sanitizeRuntimePlugins } = require('../../src/plugin-runtime-report')
const port = 'odk:plugin-runtime/shell-ui/v1'

function independentRendererDiagnostics() {
  return {
    manifest: { schemaVersion: 1, id: 'odk.system.renderer-diagnostics', name: 'Selected UI diagnosis',
      version: '2.0.0', kind: 'system', host: 'shell-service', provides: [{ interface: port }],
      requires: [], permissions: ['system.renderer-diagnostics'] },
    create(ctx) {
      const options = ctx.capability('system.renderer-diagnostics')
      const requests = createUiRequests({ ...options, signal: ctx.signal }, 'odk-plugin-runtime')
      ctx.onCleanup(requests.close)
      return { ports: { [port]: { async snapshot() {
        const result = { host: 'shell-ui', instance: 'shell', state: 'unavailable', plugins: [] }
        try {
          const report = await requests.request({}, options.timeoutMs ?? 500)
          result.plugins = sanitizeRuntimePlugins(report, result.host)
          result.state = 'available'
        } catch (error) {
          result.reason = ['timeout', 'busy', 'stopped', 'send-failed'].includes(error.message) ? error.message : 'invalid-report'
        }
        return [result]
      } } } }
    },
  }
}

module.exports = { independentRendererDiagnostics }
