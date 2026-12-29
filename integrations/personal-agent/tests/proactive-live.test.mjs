import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, realpath, writeFile, readFile, rm } from 'node:fs/promises'

// Only the provider transport is synthetic. The resident opens real Durable sessions.
function offline() {
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    if (body.questions?.condition && !process.env.JEV_DOWN) return Response.json({ model: 'jev-latest', answers: {
      condition: { type: 'choice', choice: 'satisfied', confidence: 1, probabilities: { satisfied: 1, unsatisfied: 0, unknown: 0 } },
    } })
    if (String(url) !== 'https://example.invalid/v1/chat/completions') throw Error('Unexpected endpoint')
    const last = body.messages.findLast(message => message.role === 'user').content
    const message = typeof last === 'string' ? last : last.map(part => part.text).join('')
    const input = JSON.parse(message.slice(message.indexOf('{')))
    const topic = input.topics?.[0]
    let content
    if (input.questions?.condition) content = JSON.stringify({ answers: { condition: { type: 'choice', choice: 'satisfied', confidence: 1 } } })
    else if (!topic) content = 'root = Suggestions([s])\ns = Suggestion([a,t],"reply-draft","reply-draft",["source"])\na = Advice("unsent")\nt = Text("Thank you for your message.")'
    else if (topic.id === 'quiet') content = 'HEARTBEAT_OK'
    else {
      const action = topic.actions?.at(-1)?.id
      const step = action ? 'ApprovedAction("' + action + '")' : 'OwnerStep("Review the issue.")'
      content = 'root = Suggestions([s])\ns = Suggestion([a,t],"' + topic.id + '","review",["' + topic.evidence[0].id + '"])\na = Advice("Private synthetic response")\nt = ' + step
    }
    if (process.env.INVALID) content = 'private synthetic response'
    const read = topic?.id === 'release' && !body.messages.some(message => message.role === 'tool') && !process.env.SKIP_TOOL
    const delta = read ? { tool_calls: [{ index: 0, type: 'function', id: 'read-release', function: {
      name: 'proactive_read', arguments: JSON.stringify({ readingId: 'release' }),
    } }] } : { content }
    const chunk = { id: 'synthetic', object: 'chat.completion.chunk', created: 0, model: body.model,
      choices: [{ index: 0, delta, finish_reason: read ? 'tool_calls' : 'stop' }] }
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  }
}

test('proactive acceptance checks all resident paths and excludes provider text from the report', { timeout: 30000 }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pa-')))
  t.after(() => rm(dir, { force: true, recursive: true }))
  await writeFile(join(dir, 'settings.json'), JSON.stringify({ defaultProvider: 'synthetic', defaultModel: 'test', retry: { enabled: false } }))
  await writeFile(join(dir, 'models.json'), JSON.stringify({ providers: { synthetic: { api: 'openai-completions',
    baseUrl: 'https://example.invalid/v1', apiKey: 'offline-only', models: [{ id: 'test', maxTokens: 8192 }] } } }))
  const run = (extra, ...args) => promisify(execFile)(process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent('(' + offline.toString() + ')()'), 'scripts/test-proactive-live.mjs', ...args], {
      cwd: new URL('../', import.meta.url), timeout: 12000, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PI_OFFLINE: '1',
        TYPESAFE_API_KEY: 'offline-only', PI_CODING_AGENT_DIR: dir, ODK_PROACTIVE_LIVE_OUTPUT: dir, ...extra },
    })
  assert.match((await run({})).stdout, /--run/)
  const loadCorpus = async () => JSON.parse(await readFile(join(dir, 'corpus.json'), 'utf8'))
  await assert.rejects(run({ INVALID: '1' }, '--run', '--corpus'), error => error.code === 1)
  await assert.rejects(loadCorpus(), error => error.code === 'ENOENT')
  await run({}, '--run', '--corpus')
  const { frames } = await loadCorpus()
  assert.equal(frames.length, 4)
  for (const { status } of frames) {
    assert.equal(status.type, 'status')
    assert.equal(status.judgment?.status, 'ready')
    assert.ok(['model', 'jev'].includes(status.judgment.provider))
    assert.equal(status.proposals.length, 1)
    const [proposal] = status.proposals
    assert.ok(proposal.ui && proposal.evidence.length)
    assert.equal(proposal.action, null)
    assert.equal(proposal.status, 'pending')
  }
  assert.doesNotMatch(JSON.stringify(frames), /offline-only|synthetic-local-only|sealed-local-value/)
  await run({}, '--run')
  const read = async () => JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'))
  const report = await read()
  assert.equal(report.passed, true)
  assert.equal(report.model, 'synthetic/test')
  assert.deepEqual(report.scenarios.map(s => s.name), ['owner', 'action', 'quiet', 'intent', 'gmail', 'conflict'])
  assert.ok(report.scenarios.every(s => s.passed && s.turns.length && s.requests > 0))
  assert.equal(report.scenarios[1].simulatedExecutions, 1)
  assert.deepEqual(report.scenarios[1].tools, ['proactive_read'])
  assert.equal(report.scenarios[1].contextRead, true)
  assert.equal(report.scenarios[1].requests, 2)
  assert.equal(report.scenarios[2].restarted, true)
  assert.equal(report.scenarios[3].conditionModel, 'jev-latest')
  assert.equal(report.classifications, 1)
  assert.equal(report.scenarios[4].unsent, true)
  assert.equal(report.scenarios[5].restoredPending, true)
  assert.doesNotMatch(JSON.stringify(report), /offline-only|private synthetic response|example\.invalid|Thank you/i)
  await assert.rejects(run({ ODK_JEV_PROVIDER: 'disabled', ODK_AGENT_PLUGIN_TIMEOUT_MS: '999' }, '--run', '--scenario=intent'),
    error => error.code === 1 && !error.stdout && /Invalid plugin timeout/.test(error.stderr))
  await run({ ODK_JEV_PROVIDER: 'disabled', ODK_AGENT_PLUGIN_TIMEOUT_MS: '180000' }, '--run', '--scenario=intent')
  const ordinary = await read()
  assert.equal(ordinary.pluginTimeoutMs, 180000)
  assert.equal(ordinary.classifications, 0)
  assert.equal(ordinary.scenarios[0].conditionModel, ordinary.model)
  assert.equal(ordinary.scenarios[0].conditionRequests, 1)
  assert.equal(ordinary.scenarios[0].requests, 2)
  assert.equal(ordinary.scenarios[0].selected, 1)
  await assert.rejects(run({ JEV_DOWN: '1' }, '--run', '--scenario=intent'), error => error.code === 1)
  const fallback = await read()
  assert.equal(fallback.passed, false)
  assert.equal(fallback.scenarios[0].conditionModel, fallback.model)
  await assert.rejects(run({ SKIP_TOOL: '1' }, '--run', '--scenario=action'), error => error.code === 1)
  await assert.rejects(run({ INVALID: '1' }, '--run', '--scenario=quiet'), error => error.code === 1)
  const failed = await read()
  assert.equal(failed.passed, false)
  assert.equal(failed.scenarios.length, 1)
  assert.equal(failed.scenarios[0].passed, false)
  assert.doesNotMatch(JSON.stringify(failed), /offline-only|private synthetic response/i)
})
