#!/usr/bin/env node
'use strict'
const { loadGatewayModule } = require('../src/agent-sessions-client')
const { main, parseCollectorRequest } = loadGatewayModule('snapshot-cli.cjs')
if (require.main === module) main({ collector: __filename }).then(value => process.stdout.write(JSON.stringify(value) + '\n')).catch(() => { process.stderr.write('Agent gateway collection failed\n'); process.exitCode = 1 })
module.exports = { parseCollectorRequest }
