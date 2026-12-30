import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../scripts/test-tool-selection-live.mjs', import.meta.url))
const preload = 'data:text/javascript,' + encodeURIComponent(`
globalThis.fetch = async (url, options) => {
  console.log('FIXTURE_FETCH')
  if (String(url) !== 'https://example.invalid/v1/chat/completions') throw Error('Unexpected endpoint')
  const request = JSON.parse(options.body)
  if (request.response_format || request.text?.format) console.log('FORCED_FORMAT')
  const prompt = JSON.stringify(request.messages)
  if (request.model !== 'test-selector' || request.tools?.length || !prompt.includes('coding_tasks_list') || !prompt.includes('odk_data')) throw Error('Unexpected model or catalog')
  const chunk = { id: 'selection', object: 'chat.completion.chunk', created: 0, model: request.model,
    choices: [{ index: 0, delta: { content: process.env.FIXTURE_REPLY }, finish_reason: 'stop' }] }
  return new Response('data: ' + JSON.stringify(chunk) + '\\n\\ndata: [DONE]\\n\\n', { headers: { 'Content-Type': 'text/event-stream' } })
}
`)
const exec = (args, env = {}) => run(process.execPath, ['--import', preload, script, ...args], {
  env: { PATH: process.env.PATH, PI_OFFLINE: '1', ...env }, timeout: 15000,
})
const rows = stdout => stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))

async function settings(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-selector-check-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(join(directory, 'settings.json'), JSON.stringify({ defaultProvider: 'offline-config', defaultModel: 'test-selector' }))
  await writeFile(join(directory, 'models.json'), JSON.stringify({ providers: { 'offline-config': {
    api: 'openai-completions', baseUrl: 'https://example.invalid/v1', apiKey: 'offline-secret', models: [{ id: 'other' }, { id: 'test-selector' }],
  } } }))
  return { PI_CODING_AGENT_DIR: directory, HOME: directory, USERPROFILE: directory }
}

test('tool selection requires explicit live scope and validates every synthetic case before inference', async () => {
  const { stdout } = await exec(['--plan', 'query-cn'])
  assert.deepEqual(JSON.parse(stdout), { cases: ['query-cn'], maxRequests: 1, toolExecution: false })
  for (const args of [['query-cn'], ['--plan', '--live'], ['--live', 'query-cn', 'missing-case']]) {
    await assert.rejects(exec(args), error => {
      assert.match(error.stderr, /Usage:|Unknown synthetic case/)
      assert.doesNotMatch(error.stdout, /FIXTURE_FETCH/)
      return true
    })
  }
})

test('an invalid tool deadline cannot dispatch a selection', async t => {
  const env = await settings(t)
  await assert.rejects(exec(['--live', 'query-cn'], { ...env, ODK_TOOL_ANALYSIS_TIMEOUT_MS: '999', FIXTURE_REPLY: '{"tools":[]}' }), error => {
    assert.equal(error.code, 1)
    assert.doesNotMatch(error.stdout, /FIXTURE_FETCH/)
    return true
  })
})

test('native Pi selects installed names or abstains without running tools or exposing analysis', async t => {
  const env = await settings(t)
  for (const tools of [['ODK_DATA', 'coding_tasks_list', 'odk_data', 'private-unknown'], []]) {
    const { stdout } = await exec(['--live', 'query-cn'], { ...env, FIXTURE_REPLY: JSON.stringify({ tools, reasoning: 'private-analysis' }) })
    const [row, total] = rows(stdout)
    assert.equal(row.id, 'query-cn')
    assert.equal(row.model, 'offline-config/test-selector')
    assert.deepEqual(row.tools, tools.length ? ['odk_data', 'coding_tasks_list'] : [])
    assert.ok(!('jsonSchema' in row) && !('failure' in row))
    assert.equal(row.passed, true)
    assert.deepEqual(total, { cases: 1, passed: 1, failed: 0 })
    assert.equal(stdout.split('FIXTURE_FETCH').length - 1, 1)
    assert.doesNotMatch(stdout, /private-|offline-secret|task_query/)
  }
})

test('failed analysis and unknown-only names cannot be reported as valid abstention', async t => {
  const env = await settings(t)
  for (const [reply, failure] of [
    ['{"tools":[null,2]}', 'no_decision'], ['{}', 'no_decision'], ['private-invalid', 'no_decision'],
    ['{"tools":["private-unknown"]}', 'unknown_tools'],
  ]) {
    await assert.rejects(exec(['--live', 'query-cn'], { ...env, FIXTURE_REPLY: reply, ODK_PI_JSON_SCHEMA_MODEL: 'offline-config/test-selector' }), error => {
      assert.equal(error.code, 1)
      assert.equal(error.stdout.split('FIXTURE_FETCH').length - 1, 1)
      assert.doesNotMatch(error.stdout, /FORCED_FORMAT/)
      assert.equal(rows(error.stdout)[0].failure, failure)
      assert.deepEqual(rows(error.stdout).at(-1), { cases: 1, passed: 0, failed: 1 })
      assert.doesNotMatch(error.stdout + error.stderr, /private-|offline-secret/)
      return true
    })
  }
})
