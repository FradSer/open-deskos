'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { plan, concurrencyFor } = require('../scripts/test-tiers.cjs')

test('host checks and native acceptance have distinct owners', () => {
  const fast = plan('fast')
  const gui = plan('acceptance')
  assert.ok(fast.files.includes('tests/shell-service.test.js'))
  assert.ok(fast.files.includes('tests/agent-task-pipeline.test.js'))
  assert.ok(gui.files.includes('tests/window.acceptance.js'))
  assert.ok(!fast.files.some(x => gui.files.includes(x)))
  assert.equal(gui.concurrency, 1)
  assert.throws(() => plan('unknown'))
})
test('keep room for the services on Linux arm64', () => {
  assert.equal(concurrencyFor('linux', 'arm64', {}).fast, 4)
  assert.equal(concurrencyFor('linux', 'amd64', {}).fast, 8)
  assert.equal(concurrencyFor('linux', 'arm64', { ODK_TEST_FAST_CONCURRENCY: '3' }).fast, 3)
})
