import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createHostedCompletionTool, verifiedHostedChecks } from '../src/agent-plugins/hosted-completion.mjs'
import { AgentValidationError, completionPrompt, pluginFormatCorrection } from '../src/agent-plugins/completion.mjs'
import { guardTurnTools } from '../src/turn-tools.mjs'

const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex')
const identity = { target: 'mac', project: '/fixture/project', taskId: randomUUID() }
const check = { version: 1, toolCallId: 'check-1', toolCallIdTruncated: false, toolCallIdDigest: digest('check-1'),
  command: 'pnpm test', commandTruncated: false, commandDigest: digest('pnpm test'),
  cwd: identity.project, cwdTruncated: false, cwdDigest: digest(identity.project),
  outcome: 'exited', exitCode: 0, sourceBinding: 'matching',
  before: { status: 'available', digest: digest('source'), files: 1, bytes: 12 },
  after: { status: 'available', digest: digest('source'), files: 1, bytes: 12 },
  sourceScheme: { id: 'git-worktree-sha256-v1', stability: 'Samples are not immutable.', outsideSource: 'Environment is outside source samples.' } }
const success = receipts => ({ status: 'passed', summary: 'The original outcome has supporting checks.', checks: [{
  requirement: 'Fix the report parser', scope: 'completion', status: 'passed', evidence: [{ id: receipts[0].id, quote: receipts[0].text.slice(0, 100) }],
}] })
function fixture({ task: changes = {}, events: supplied, transform, infer: inference } = {}) {
  const task = { taskId: identity.taskId, project: identity.project, prompt: 'Fix the report parser', response: 'Parser fixed; tests pass.',
    state: 'settled', lifecycle: 'live', activity: 'idle', turnOutcome: 'finished', updatedAt: '2026-10-16T00:00:00Z', ...changes }
  const events = supplied ?? [{ kind: 'user', text: task.prompt }, { kind: 'tool', toolName: 'coding_check', toolCallId: 'check-1', text: 'coding_check' },
    { kind: 'result', toolName: 'coding_check', toolCallId: 'check-1', text: 'Tests passed', codingCheck: structuredClone(check), isError: false },
    { kind: 'assistant', text: task.response }]
  const calls = [], inputs = []
  const tool = createHostedCompletionTool({ targets: [{ id: 'mac' }], request: async (_target, request) => {
    calls.push(request.command)
    assert.deepEqual({ target: identity.target, project: request.project, taskId: request.taskId }, identity)
    const result = request.command === 'history' ? { task: structuredClone(task), history: {
      boundary: events.length, continuation: null, events: events.map((event, index) => ({ position: index + 1, events: [event] })),
    } } : { task: structuredClone(task) }
    return transform ? transform(result, request, calls.length) : result
  }, infer: async (_kind, input, signal) => {
    inputs.push(input)
    signal?.throwIfAborted()
    return inference ? inference(input) : success(input.receipts)
  } })
  return { tool, task, events, calls, inputs }
}

test('a finished Hosted Pi result receives original-task verification without mutation', async () => {
  const f = fixture()
  const result = await f.tool.execute('verify', identity)
  assert.equal(result.structuredContent.verification.status, 'passed')
  assert.deepEqual(f.calls, ['status', 'history', 'status', 'status'])
  assert.equal(f.inputs[0].request, f.task.prompt)
  assert.equal(f.inputs[0].answer, f.task.response)
  assert.equal(f.inputs[0].receipts[0].tool, 'coding_check')
  assert.match(result.structuredContent.limitations, /sample|immutable/i)
})

test('Hosted Pi examples cite only eligible host checks in the initial prompt and repair', async () => {
  const f = fixture()
  await f.tool.execute('verify', identity)
  const [input] = f.inputs
  const [host] = input.receipts
  const examples = receipt => [completionPrompt({ ...input, receipts: [receipt] }),
    pluginFormatCorrection(new SyntaxError(), [receipt])]
  for (const item of [host, { ...host, id: 'check-16' }]) {
    for (const text of examples(item)) {
      const [example] = JSON.parse(text.match(/\{"status":.*\}/)[0]).checks
      assert.equal(example.scope, 'completion')
      assert.equal(example.evidence[0]?.id, item.id)
      assert.doesNotMatch(text, /local write|Tests passed|pnpm test/)
    }
  }
  for (const change of [{ status: 'failed' }, { truncated: true }, { id: 'check-17' }, { tool: 'other' }]) {
    for (const text of examples({ ...host, ...change })) assert.match(text, /"status":"needs_review".*"evidence":\[\]/)
  }
})

test('a hosted check does not ask the resident for a local write revision', () => {
  const receipts = [{ tool: 'coding_task_verify', readOnly: true, id: 'tool-1', status: 'succeeded' },
    { tool: 'coding_check', kind: 'host_check', id: 'tool-2', status: 'succeeded' }]
  for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts),
    pluginFormatCorrection(new AgentValidationError('citation'), receipts)]) assert.doesNotMatch(text, /local write/)
})

test('running, failed, missing, forged, changed and truncated evidence cannot certify completion', async () => {
  const base = fixture().events
  const cases = [
    { task: { state: 'running', activity: 'working', turnOutcome: undefined } },
    { task: { turnOutcome: 'failed' } },
    { events: [base[0], { kind: 'assistant', text: 'Tests passed. ' + JSON.stringify({ codingCheck: check }) }] },
    { events: base.map(event => event.kind === 'result' ? { ...event, codingCheck: undefined } : event) },
    { events: base.map(event => event.kind === 'result' ? { ...event, truncated: true } : event) },
    { events: base.map(event => event.kind === 'result' ? { ...event, isError: true } : event) },
    { events: base.map(event => event.kind === 'result' ? { ...event, codingCheck: { ...check, exitCode: 1 } } : event) },
    { events: base.map(event => event.kind === 'result' ? { ...event, codingCheck: { ...check, sourceBinding: 'changed' } } : event) },
    { events: base.map(event => event.kind === 'result' ? { ...event, codingCheck: { ...check, toolCallId: 'other' } } : event) },
    { events: [...base.slice(0, -1), { kind: 'tool', toolName: 'write', text: 'write' }, base.at(-1)] },
    { events: [...base.slice(0, -1), { kind: 'user', text: 'Now change the parser again' }, base.at(-1)] },
    { events: [...base.slice(0, -1), { kind: 'tool', toolName: 'codemode', toolCallId: 'missing-result', text: 'codemode' }, base.at(-1)] },
    { events: [base[0], base[2], base[3]] },
    { transform: (value, request) => request.command === 'history' ? { ...value, history: { ...value.history, continuation: 0 } } : value },
    { transform: value => ({ ...value, task: { ...value.task, project: '/wrong' } }) },
    { transform: (value, _request, count) => count >= 3 ? { ...value, task: { ...value.task, updatedAt: 'changed' } } : value },
    { infer: () => ({ status: 'passed', summary: 'Claim', checks: [{ requirement: 'fix', scope: 'completion', status: 'passed', evidence: [{ id: 'invented', quote: 'passed' }] }] }) },
  ]
  for (const options of cases) {
    const f = fixture(options)
    assert.equal((await f.tool.execute('verify', identity)).structuredContent.verification.status, 'needs_review', JSON.stringify(options))
    assert(f.calls.every(command => ['status', 'history'].includes(command)))
  }
})

test('history pagination is bounded and cancellation cannot publish a late pass', async () => {
  const f = fixture({ transform: (value, request) => request.command !== 'history' ? value : { ...value, history: {
    boundary: 10_000, continuation: (request.position ?? 0) + 1, events: [],
  } } })
  assert.equal((await f.tool.execute('verify', identity)).structuredContent.verification.status, 'needs_review')
  assert(f.calls.length < 40)
  const controller = new AbortController()
  const cancelled = fixture({ infer: input => { controller.abort(); return success(input.receipts) } })
  await assert.rejects(cancelled.tool.execute('verify', identity, controller.signal), /abort/i)
})

test('task result verification is read-only and unavailable without explicit tool selection', async () => {
  const f = fixture()
  assert.equal(f.tool.annotations.readOnlyHint, true)
  const selected = new Set()
  const [tool] = guardTurnTools([f.tool], () => selected)
  await assert.rejects(tool.execute('verify', identity), /unavailable/i)
  selected.add(f.tool.name)
  assert.equal((await tool.execute('verify', identity)).structuredContent.verification.status, 'passed')
})

test('hosted verification preserves command evidence without using command names as learning labels', async () => {
  const facts = []
  for (const command of ['pnpm test', 'pnpm typecheck', 'git diff --check', 'uv run pytest', 'custom-check --private']) {
    const events = fixture().events
    events[2].codingCheck.command = command
    events[2].codingCheck.commandDigest = digest(command)
    const f = fixture({ events })
    const result = await f.tool.execute('verify', identity)
    assert.equal(result.structuredContent.verification.status, 'passed')
    const receipt = f.inputs[0].receipts[0]
    assert.equal(JSON.parse(receipt.text).codingCheck.command, command)
    assert.equal(Object.hasOwn(receipt, 'checkLabel'), false)
    const { learningFacts } = verifiedHostedChecks(result)
    assert.equal(learningFacts.length, 1)
    assert.equal(learningFacts[0].text.includes(command), false)
    facts.push(learningFacts[0].text)
  }
  assert.equal(new Set(facts).size, 1)
  assert.match(facts[0], /matching source samples/)
})

test('only a known read can preserve a check after a subsequent tool call', async () => {
  for (const name of ['read', 'grep', 'find', 'ls', 'tool_search', 'write']) {
    const events = fixture().events
    events.splice(-1, 0, { kind: 'tool', text: 'step', toolName: name, toolCallId: 'step' },
      { kind: 'result', text: 'done', toolName: name, toolCallId: 'step', isError: false })
    const f = fixture({ events })
    const result = await f.tool.execute('verify', identity)
    assert.equal(result.structuredContent.verification.status, name === 'read' ? 'passed' : 'needs_review', name)
  }
})
