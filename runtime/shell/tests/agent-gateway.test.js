'use strict'
const { notPortedOnWindows } = require('./not-ported')
if (notPortedOnWindows(require('node:test').test, 'unix-socket')) return

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const { execFile } = require('node:child_process')
const { integrationPath } = require('./helpers/repo-root')

test('the packaged shared gateway retains its native protocol and delivery contracts', { timeout: 30000 }, async () => {
  const directory = integrationPath('agent-gateway')
  const tests = fs.readdirSync(path.join(directory, 'tests')).filter(name => name.endsWith('.test.cjs')).sort().map(name => path.join(directory, 'tests', name))
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT
  const result = await promisify(execFile)(process.execPath, ['--test', '--test-concurrency=2', ...tests], { cwd: directory, env, timeout: 25000, maxBuffer: 1024 * 1024 })
  assert.match(result.stdout, /fail 0/)
})
