import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../scripts/test-resident-live.mjs', import.meta.url))
const options = { encoding: 'utf8', timeout: 5000, env: { PI_CODING_AGENT_DIR: 'missing', DASHSCOPE_API_KEY: 'DO_NOT_ECHO' } }

test('resident plans require no provider and include local SAG2 storage and history by default', () => {
  const plan = JSON.parse(execFileSync(process.execPath, [cli, '--plan'], options))
  assert.deepEqual(plan.cases, ['text', 'stop', 'voice', 'applications', 'widget', 'intent', 'fallback', 'catalog', 'coding', 'browser', 'completion', 'disabled', 'memory', 'history'])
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

test('voice checks declare a credential-free local WAV upload only for an explicit loopback endpoint', async t => {
  const { voiceConfig } = await import('../scripts/test-resident-live.mjs')
  const { transcribe } = await import('../src/transcribe.mjs')
  const { pcm16Header } = await import('../src/alma/speech.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'voice-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const file = join(dir, 'audio.wav')
  const wav = Buffer.concat([pcm16Header(320), Buffer.alloc(320)])
  writeFileSync(file, wav)
  const url = 'http://127.0.0.1:17840/inference'
  const config = await voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: url })
  const result = await transcribe(file, config, undefined, async (address, { headers, body, redirect }) => {
    assert.equal(address, url)
    assert.equal(redirect, 'error')
    assert.equal(new Headers(headers).has('Authorization'), false)
    assert.deepEqual(Buffer.from(await body.get('file').arrayBuffer()), wav)
    assert.equal(body.get('model'), 'whisper-1')
    assert.equal(body.get('language'), 'zh')
    assert.equal(body.get('translate'), 'false')
    return Response.json({ text: '土壤湿度' })
  }, { ALIYUNCS_TOKEN: 'offline-only' })
  assert.equal(result, '土壤湿度')
  assert.deepEqual(await voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: 'http://[::1]/inference', ODK_PERSONAL_AGENT_STT_MODEL: 'local' }),
    { provider: 'openai', language: 'zh', model: 'local', url: 'http://[::1]/inference' })
  assert.deepEqual(await voiceConfig({}), { provider: 'aliyun', language: 'zh',
    url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation' })
  for (const invalid of ['', 'https://example.invalid/inference', 'http://localhost/data',
    'http://operator:private@localhost/inference', url + '?secret=private', url + '#private']) {
    await assert.rejects(voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: invalid }), /Invalid local transcription URL/)
  }
})

// Stub only HTTP. Exercise the resident, its tool authorization and the actual Intent store.
function offlineIntent() {
  const scripts = [
    'text(await tools.intent_save({wish:"浇水",condition:"每天提醒",at:"09:15",timeZone:"Asia/Shanghai",memoryKeys:[],observations:[]}))',
    'text(await tools.intent_list({}))',
    'const {id,revision}=JSON.parse(await tools.intent_list({})).intents[0];text(await tools.intent_mute({id,revision}))',
  ]
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    if (body.questions?.change && !(process.env.JEV_DOWN && !scripts.length)) return Response.json({ model: 'jev-latest', answers: {
      change: { type: 'choice', choice: 'approve', confidence: 1, probabilities: { approve: 1, reject: 0, unclear: 0 } },
    } })
    if (String(url) !== 'https://example.invalid/v1/chat/completions') throw Error('Unexpected endpoint')
    const code = body.tools?.length && body.messages.at(-1).role !== 'tool' && scripts.shift()
    const raw = JSON.stringify(body.messages.findLast(message => message.role === 'user').content)
    const content = body.tools?.length ? '09:15' : raw.includes('questions')
      ? JSON.stringify({ answers: { change: { type: 'choice', choice: 'approve', confidence: 1 } } })
      : JSON.stringify({ tools: ['intent_save', 'intent_list', 'intent_mute'] })
    const delta = code ? { tool_calls: [{ index: 0, type: 'function', id: 'call-' + scripts.length,
      function: { name: 'codemode', arguments: JSON.stringify({ code }) } }] } : { content }
    const chunk = { id: 'synthetic', object: 'chat.completion.chunk', created: 0, model: body.model,
      choices: [{ index: 0, delta, finish_reason: code ? 'tool_calls' : 'stop' }] }
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  }
}

test('the full Intent check uses the selected judge for both changes', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'intent-')))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ defaultProvider: 'synthetic', defaultModel: 'group/test', retry: { enabled: false } }))
  writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { synthetic: { api: 'openai-completions',
    baseUrl: 'https://example.invalid/v1', apiKey: 'offline-only', models: [{ id: 'group/test' }] } } }))
  for (const extra of [{ ODK_JEV_PROVIDER: 'disabled', ODK_AGENT_PLUGIN_TIMEOUT_MS: '180000' }, {},
    { JEV_DOWN: '1' }, { ODK_TOOL_ANALYSIS_TIMEOUT_MS: '999' }, { ODK_AGENT_PLUGIN_TIMEOUT_MS: '180001' }]) {
    const result = spawnSync(process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent('(' + offlineIntent.toString() + ')()'), cli, '--live', 'intent'], {
        encoding: 'utf8', timeout: 24000, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PI_OFFLINE: '1',
          TYPESAFE_API_KEY: 'offline-only', PI_CODING_AGENT_DIR: dir, ...extra },
      })
    const invalidTimeout = extra.ODK_TOOL_ANALYSIS_TIMEOUT_MS || extra.ODK_AGENT_PLUGIN_TIMEOUT_MS === '180001'
    assert.equal(result.status, extra.JEV_DOWN || invalidTimeout ? 1 : 0, result.stdout)
    const report = JSON.parse(result.stdout)
    if (invalidTimeout) {
      assert.equal(report.passed, false)
      assert.deepEqual(report.requests, [])
      continue
    }
    assert.equal(report.pluginTimeoutMs, Number(extra.ODK_AGENT_PLUGIN_TIMEOUT_MS ?? 90000))
    if (extra.JEV_DOWN) {
      assert.equal(report.passed, false)
      assert.deepEqual(report.checks.at(-1), { label: 'judge', passed: false })
      continue
    }
    assert.equal(report.passed, true)
    assert.ok(report.checks.some(check => check.label === 'revision' && check.passed))
    const judgments = report.requests.filter(r => r.judgment)
    assert.equal(judgments.length, 2)
    assert.ok(judgments.every(r => r.stop === (extra.ODK_JEV_PROVIDER ? 'stop' : 'classification')))
    if (extra.ODK_JEV_PROVIDER) assert.ok(report.requests.every(r => r.model === 'synthetic/group/test'))
  }
})
