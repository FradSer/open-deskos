import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/test-delegation-live.mjs', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: {} })

test('the delegation plan lists bounded synthetic checks offline', () => {
  const result = run('--plan')
  assert.equal(result.status, 0)
  const plan = JSON.parse(result.stdout)
  assert.deepEqual(plan.cases, ['child', 'direct', 'room', 'hosted', 'gateway'])
  assert.equal(plan.synthetic, true)
  assert.ok(plan.maxRequests >= 8 && plan.maxRequests <= 16)
  assert.deepEqual(JSON.parse(run('--plan', 'room').stdout).cases, ['room'])
})

test('no invalid delegation command can start a provider or include its arguments in diagnostics', () => {
  for (const args of [[], ['--plan', '--live'], ['--live', 'privateMarker'], ['--live', 'room', 'room']]) {
    const result = run(...args)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /^Usage:/u)
    assert.doesNotMatch(result.stderr, /privateMarker/u)
  }
})
