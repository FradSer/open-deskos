import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'

const script = fileURLToPath(new URL('../scripts/configure-model-gateway.mjs', import.meta.url))
const gateway = ['--provider-id', 'fixture', '--model-id', 'custom/model', '--gateway-url', 'https://fixture.invalid/v1',
  '--key-env', 'ODK_FIXTURE_API_KEY']
const credentials = { read: async () => undefined, list: async () => [],
  modify: async () => { throw Error('Read only fixture') }, delete: async () => { throw Error('Read only fixture') } }

test('the project-wide client name applies to every gateway client header', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'odk-client-name-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const modelsPath = join(dir, 'models.json')
  const configured = spawnSync(process.execPath, [script, '--models-path', modelsPath, ...gateway], {
    encoding: 'utf8', env: { ...process.env, ODK_MODEL_CLIENT_NAME: 'Fixture Desk' },
  })
  assert.equal(configured.status, 0, configured.stderr)
  const headers = JSON.parse(await readFile(modelsPath, 'utf8')).providers.fixture.headers
  assert.equal(headers['User-Agent'], 'Fixture Desk')
  assert.equal(headers['X-Client-Name'], 'Fixture Desk')
})

test('a registered gateway respects native Pi options and the configured route', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'odk-model-gateway-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const modelsPath = join(dir, 'models.json')
  const configured = spawnSync(process.execPath, [script, '--models-path', modelsPath, ...gateway], { encoding: 'utf8', env: process.env })
  assert.equal(configured.status, 0, configured.stderr)

  const config = JSON.parse(await readFile(modelsPath, 'utf8'))
  assert.deepEqual(Object.keys(config.providers), ['fixture'])
  assert.equal(config.providers.fixture.models.length, 1)
  assert.equal(config.providers.fixture.models[0].id, 'custom/model')
  assert.equal(config.providers.fixture.apiKey, '$ODK_FIXTURE_API_KEY')
  assert.equal(config.providers.fixture.name, 'fixture')
  assert.equal(config.providers.fixture.headers['User-Agent'], 'Open deskOS')
  assert.equal(config.providers.fixture.headers['X-Client-Name'], 'Open deskOS')
  assert.doesNotMatch(await readFile(modelsPath, 'utf8'), /synthetic-gateway-key/)
  await assert.rejects(readFile(join(dir, 'settings.json')), { code: 'ENOENT' })
  for (const field of ['input', 'reasoning', 'contextWindow', 'maxTokens', 'compat']) {
    assert.equal(Object.hasOwn(config.providers.fixture.models[0], field), false)
  }

  const previous = process.env.ODK_FIXTURE_API_KEY
  process.env.ODK_FIXTURE_API_KEY = 'synthetic-gateway-key'
  t.after(() => { if (previous === undefined) delete process.env.ODK_FIXTURE_API_KEY; else process.env.ODK_FIXTURE_API_KEY = previous })
  const runtime = await ModelRuntime.create({ modelsPath, allowModelNetwork: false, refreshOnCreate: false, credentials })
  const model = runtime.getModel('fixture', 'custom/model')
  assert.ok(model)
  let request
  const result = await runtime.completeSimple(model, { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }, {
    maxRetries: 0,
    fetch: async (url, options) => {
      request = { url: String(url), headers: new Headers(options.headers), body: JSON.parse(options.body) }
      return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  assert.equal(result.stopReason, 'stop')
  assert.equal(request.url, 'https://fixture.invalid/v1/chat/completions')
  assert.equal(request.body.model, 'custom/model')
  assert.equal(request.headers.get('authorization'), 'Bearer synthetic-gateway-key')
  assert.equal(request.headers.get('user-agent'), 'Open deskOS')
  assert.equal(request.headers.get('x-client-name'), 'Open deskOS')
})

test('gateway registration cannot silently replace an operator selection or provider', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'odk-gateway-registration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const modelsPath = join(dir, 'models.json')
  const settingsPath = join(dir, 'settings.json')
  const settings = JSON.stringify({ defaultProvider: 'local', defaultModel: 'vision', enabledModels: ['local/*'], defaultThinkingLevel: 'medium' })
  const original = { providers: { local: { baseUrl: 'https://local.invalid/v1', models: [{ id: 'vision', input: ['image', 'text'] }] } } }
  await writeFile(settingsPath, settings)
  await writeFile(modelsPath, JSON.stringify(original))
  const configure = (...args) => spawnSync(process.execPath, [script, '--models-path', modelsPath, ...args], { encoding: 'utf8' })
  assert.notEqual(configure().status, 0)
  assert.equal(await readFile(modelsPath, 'utf8'), JSON.stringify(original))
  assert.equal(configure(...gateway).status, 0)
  const updated = await readFile(modelsPath, 'utf8')
  assert.deepEqual(JSON.parse(updated).providers.local, original.providers.local)
  assert.equal(await readFile(settingsPath, 'utf8'), settings)
  const redirect = gateway.map(arg => arg === 'fixture' ? 'local' : arg)
  assert.notEqual(configure(...redirect).status, 0)
  assert.equal(await readFile(modelsPath, 'utf8'), updated)
  assert.equal(await readFile(settingsPath, 'utf8'), settings)
})
