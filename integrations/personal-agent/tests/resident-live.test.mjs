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
  const prompt = '  Cedar, Juniper  '
  const local = await voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: url, ODK_PERSONAL_AGENT_STT_PROMPT: prompt })
  await transcribe(file, local, undefined, async (address, { body }) => {
    assert.equal(address, url)
    assert.equal(body.get('prompt'), prompt)
    return Response.json({ text: 'sample' })
  })
  assert.deepEqual(await voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: url, ODK_PERSONAL_AGENT_STT_PROMPT: '' }), config)
  assert.deepEqual(await voiceConfig({ ODK_PERSONAL_AGENT_STT_PROMPT: prompt }), await voiceConfig({}))
  await assert.rejects(voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: url, ODK_PERSONAL_AGENT_STT_PROMPT: prompt.repeat(100) }),
    { message: 'Invalid transcription prompt' })
  assert.deepEqual(await voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: 'http://[::1]/inference', ODK_PERSONAL_AGENT_STT_MODEL: 'local' }),
    { provider: 'openai', language: 'zh', model: 'local', url: 'http://[::1]/inference' })
  assert.deepEqual(await voiceConfig({}), { provider: 'aliyun', language: 'zh',
    url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation' })
  for (const invalid of ['', 'https://example.invalid/inference', 'http://localhost/data', 'http://127.0.0.1:0/inference',
    'http://operator:private@localhost/inference', url + '?secret=private', url + '#private']) {
    await assert.rejects(voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: invalid }), /Invalid local transcription URL/)
  }
})

test('voice checks honor the resident bridge port and reject invalid declarations before upload', async () => {
  const { voiceConfig } = await import('../scripts/test-resident-live.mjs')
  for (const port of ['1', '01784', '65535']) {
    const url = `http://127.0.0.1:${Number(port)}/inference`
    assert.deepEqual(await voiceConfig({ ODK_STT_PORT: port }), await voiceConfig({ ODK_PERSONAL_AGENT_STT_URL: url }))
  }
  const explicit = { ODK_PERSONAL_AGENT_STT_URL: 'http://[::1]:17841/inference' }
  assert.deepEqual(await voiceConfig({ ...explicit, ODK_STT_PORT: '17840' }), await voiceConfig(explicit))
  for (const port of ['0', '00000', '65536', '99999', 'not-a-port', '']) {
    await assert.rejects(voiceConfig({ ODK_STT_PORT: port }), { message: 'Invalid transcription port' })
    await assert.rejects(voiceConfig({ ...explicit, ODK_STT_PORT: port }), { message: 'Invalid transcription port' })
  }
})

// Stub HTTP and the two macOS sample commands. Exercise the resident and its stores.
function offlineResident() {
  const reading = process.env.TEST_READING
  if (process.env.TEST_TRANSCRIPT) {
    const child = process.getBuiltinModule('node:child_process')
    const execFile = child.execFile
    child.execFile = (file, ...args) => {
      if (file === '/usr/bin/afconvert') process.getBuiltinModule('node:fs').writeFileSync(args[0].at(-1), 'synthetic audio')
      else if (file !== '/usr/bin/say') return execFile(file, ...args)
      args.at(-1)(null)
    }
    process.getBuiltinModule('node:module').syncBuiltinESMExports()
  }
  const scripts = reading ? [null] : [
    'text(await tools.intent_save({wish:"浇水",condition:"每天提醒",at:"09:15",timeZone:"Asia/Shanghai",memoryKeys:[],observations:[]}))',
    'text(await tools.intent_list({}))',
    'const {id,revision}=JSON.parse(await tools.intent_list({})).intents[0];text(await tools.intent_mute({id,revision}))',
  ]
  globalThis.fetch = async (url, options) => {
    if (String(url) === process.env.ODK_PERSONAL_AGENT_STT_URL) return Response.json({ text: process.env.TEST_TRANSCRIPT })
    const body = JSON.parse(options.body)
    if (body.questions?.change && !(process.env.JEV_DOWN && !scripts.length)) return Response.json({ model: 'jev-latest', answers: {
      change: { type: 'choice', choice: 'approve', confidence: 1, probabilities: { approve: 1, reject: 0, unclear: 0 } },
    } })
    if (String(url) !== 'https://example.invalid/v1/chat/completions') throw Error('Unexpected endpoint')
    const call = body.tools?.length && body.messages.at(-1).role !== 'tool' && scripts.length
    let delta
    if (call) {
      const code = scripts.shift()
      delta = { tool_calls: [{ index: 0, type: 'function', id: 'call-' + scripts.length,
        function: reading ? { name: 'odk_data', arguments: JSON.stringify({ id: reading }) }
          : { name: 'codemode', arguments: JSON.stringify({ code }) } }] }
    } else if (body.tools?.length) {
      delta = { content: reading ? process.env.TEST_PERCENTAGE : '09:15' }
    } else if (reading) {
      delta = { content: JSON.stringify(scripts.length ? { tools: ['odk_data'] } : {
        status: 'passed', summary: 'Checked', checks: [{ requirement: 'Read', scope: 'completion', status: 'passed',
          evidence: [{ id: 'tool-1', quote: reading === 'plant.soil' ? '37' : 'null' }] }],
      }) }
    } else {
      const raw = JSON.stringify(body.messages.findLast(message => message.role === 'user').content)
      delta = { content: raw.includes('questions')
        ? JSON.stringify({ answers: { change: { type: 'choice', choice: 'approve', confidence: 1 } } })
        : JSON.stringify({ tools: ['intent_save', 'intent_list', 'intent_mute'] }) }
    }
    const chunk = { id: 'synthetic', object: 'chat.completion.chunk', created: 0, model: body.model,
      choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }] }
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  }
}

function offlineCheck(t, scenario) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'resident-')))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ defaultProvider: 'synthetic', defaultModel: 'group/test', retry: { enabled: false } }))
  writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { synthetic: { api: 'openai-completions',
    baseUrl: 'https://example.invalid/v1', apiKey: 'offline-only', models: [{ id: 'group/test' }] } } }))
  return extra => spawnSync(process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent('(' + offlineResident.toString() + ')()'), cli, '--live', scenario], {
      encoding: 'utf8', timeout: 24000, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PI_OFFLINE: '1',
        TYPESAFE_API_KEY: 'offline-only', PI_CODING_AGENT_DIR: dir, ...extra },
    })
}

test('completion requires the requested sensor even when the model guesses the value and cites null', t => {
  const run = offlineCheck(t, 'completion')
  for (const [id, answer, expected] of [['plant.soil', '37%', true], ['plant.soil', '137%', false], ['missing.id', '37%', false]]) {
    const result = run({ TEST_READING: id, TEST_PERCENTAGE: answer })
    assert.equal(result.status, expected ? 0 : 1, result.stdout)
    assert.equal(JSON.parse(result.stdout).passed, expected)
  }
})

test('a misheard sensor fails voice grading without hiding a correct reading and answer', t => {
  const run = offlineCheck(t, 'voice')
  const result = run({ ODK_PERSONAL_AGENT_STT_URL: 'http://127.0.0.1:8765/inference',
    TEST_TRANSCRIPT: '桌上植物的土壤诗度是多少？', TEST_READING: 'plant.soil', TEST_PERCENTAGE: '37%' })
  assert.equal(result.status, 1)
  const report = JSON.parse(result.stdout)
  assert.equal(report.passed, false)
  assert.deepEqual(Object.fromEntries(report.checks.map(c => [c.label, c.passed])), {
    transcription: false, analysis: true, response: true, odk_data: true, answer: true, 'data link': true, provider: true,
  })
  assert.doesNotMatch(result.stdout + result.stderr, /土壤诗度|37%/)
})

test('the full Intent check uses the selected judge for both changes', t => {
  const run = offlineCheck(t, 'intent')
  for (const extra of [{ ODK_JEV_PROVIDER: 'disabled', ODK_AGENT_PLUGIN_TIMEOUT_MS: '180000' }, {},
    { JEV_DOWN: '1' }, { ODK_TOOL_ANALYSIS_TIMEOUT_MS: '999' }, { ODK_AGENT_PLUGIN_TIMEOUT_MS: '180001' }]) {
    const result = run(extra)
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
