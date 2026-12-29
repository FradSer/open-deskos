import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  for (const args of [[], ['--plan', '--live'], ['--live', 'privateMarker'], ['--live', 'room', 'room'],
    ['--live', '--configured', '--configured'], ['--live', 'child', '--configured']]) {
    const result = run(...args)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /^Usage:/u)
    assert.doesNotMatch(result.stderr, /privateMarker/u)
  }
})

// Exercise Pi's real configuration parser and streaming adapter without opening a network connection.
function offlineTransport() {
  if (process.getuid) process.umask(0o022)
  globalThis.fetch = async (url, init) => {
    const { readFileSync, statSync } = await import('node:fs')
    const dir = process.env.PI_CODING_AGENT_DIR
    const settings = JSON.parse(readFileSync(dir + '/settings.json', 'utf8'))
    if ((process.getuid && (statSync(dir).mode & 0o077)) || settings.extensions || settings.skills || settings.defaultTools.length) {
      throw Error('Insecure or inherited Pi directory')
    }
    const body = JSON.parse(init.body)
    if (String(url) !== 'http://127.0.0.1:19123/v1/chat/completions' || init.redirect !== 'error'
      || body.model !== 'group/lite' || body.reasoning_effort !== 'low' || body.max_tokens !== 1024
      || new Headers(init.headers).get('authorization') !== 'Bearer private-key-canary') throw Error('Unexpected request')
    const chunk = { choices: [{ index: 0, delta: { role: 'assistant', content: 'DM_AMBER' }, finish_reason: 'stop' }] }
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  }
}

test('configured live delegation copies one selected chat model into an isolated Pi directory', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'odk-delegation-config-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const settings = { defaultProvider: 'test-provider', defaultModel: 'group/lite', defaultThinkingLevel: 'low',
    extensions: ['/invalid/extension'], skills: ['/invalid/skill'], defaultTools: ['bash'] }
  const model = { id: settings.defaultModel, reasoning: true, input: ['text', 'image'],
    thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
    compat: { supportsReasoningEffort: true, thinkingFormat: 'openai', maxTokensField: 'max_tokens' } }
  const provider = { api: 'openai-completions', apiKey: 'private-key-canary', baseUrl: 'http://127.0.0.1:19123/v1', models: [model] }
  const save = (name, value) => writeFile(join(dir, name), JSON.stringify(value), { mode: 0o600 })
  const check = async (overrides = {}) => {
    await save('models.json', { providers: { 'test-provider': { ...provider, ...overrides } } })
    const preload = 'data:text/javascript,' + encodeURIComponent('(' + offlineTransport.toString() + ')()')
    const result = spawnSync(process.execPath, ['--import', preload, script, '--live', '--configured', 'direct'], {
      encoding: 'utf8', env: { PI_CODING_AGENT_DIR: dir }, timeout: 20000,
    })
    assert.doesNotMatch(result.stdout + result.stderr, /private-key-canary|127\.0\.0\.1|invalid\/extension/u)
    return result
  }
  await save('settings.json', settings)
  const success = await check()
  assert.equal(success.status, 0, success.stderr + success.stdout)
  const report = JSON.parse(success.stdout)
  assert.equal(report.passed, true)
  assert.equal(report.model, model.id)
  assert.equal(report.provider, settings.defaultProvider)
  assert.equal(report.calls.length, 1)
  await save('settings.json', { ...settings, defaultThinkingLevel: 'high',
    modelThinkingLevels: { 'test-provider/group/lite': 'low', 'other/group/lite': 'high' } })
  const overridden = await check()
  assert.equal(overridden.status, 0, overridden.stderr + overridden.stdout)
  for (const overrides of [
    { models: [model, model] }, { models: [{ ...model, id: 'other' }] }, { apiKey: '$KEY' }, { apiKey: '!invalid' },
    { models: [{ ...model, type: 'image' }] },
    { baseUrl: 'http://example.invalid/v1' }, { baseUrl: 'https://user@example.invalid/v1' }, { headers: { 'X-Test': '!invalid' } },
    { models: [{ ...model, baseUrl: 'https://other.invalid' }] }, { models: [{ ...model, apiKey: 'other' }] },
    { models: [{ ...model, headers: { 'X-Test': 'other' } }] },
  ]) {
    const result = await check(overrides)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /isolated live check/u)
  }
  if (process.platform !== 'win32') {
    await chmod(join(dir, 'models.json'), 0o644)
    assert.equal((await check()).stdout, '')
  }
})
