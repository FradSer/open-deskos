import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../scripts/test-resident-live.mjs', import.meta.url))
const options = { encoding: 'utf8', timeout: 5000, env: { PI_CODING_AGENT_DIR: 'missing', DASHSCOPE_API_KEY: 'DO_NOT_ECHO' } }

test('resident plans require no provider and keep Mem0 opt-in', () => {
  const plan = JSON.parse(execFileSync(process.execPath, [cli, '--plan'], options))
  assert.deepEqual(plan.cases, ['text', 'stop', 'voice', 'applications', 'widget', 'intent', 'fallback', 'catalog', 'coding', 'browser', 'completion', 'disabled'])
  assert.deepEqual(plan.optionalMem0, ['memory', 'history'])
  assert.equal(plan.physicalCapture, false)
  assert.equal(plan.syntheticData, true)
  assert(Number.isSafeInteger(plan.maxPiRequestsPerCase))
  const selected = JSON.parse(execFileSync(process.execPath, [cli, '--plan', 'history', 'text', 'history'], options))
  assert.deepEqual(selected.cases, ['history', 'text'])
})

test('the live flag and exact case names are mandatory before starting any case', () => {
  for (const args of [[], ['--live', 'unknown'], ['--plan', '--live'], ['coding']]) {
    const result = spawnSync(process.execPath, [cli, ...args], options)
    assert.notEqual(result.status, 0)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.stderr, /DO_NOT_ECHO/)
  }
})
