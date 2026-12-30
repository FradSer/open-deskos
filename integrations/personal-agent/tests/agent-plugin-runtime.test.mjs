import { fixtureExperience, fixtureSAG2 } from './fixtures/sag2.mjs'
import { residentDirectory } from './helpers/resident-directory.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'
import { assistant, offlineRuntime } from './helpers/pi-fixture.mjs'
import { createPersonalAgent } from '../src/agent.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, readFile, writeFile, chmod, symlink, link } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createAgentPluginRuntime, validateAgentPlugins } from '../src/agent-plugins/runtime.mjs'
import { createExperienceStore, experienceDigest, experienceRevision } from '../src/agent-plugins/experience.mjs'
import { validateCompletion, completionInstructions, completionNotice, completionPrompt, AgentValidationError, pluginFormatCorrection } from '../src/agent-plugins/completion.mjs'
import { protectProactivePath } from '../src/proactive-private.mjs'

// Given a Windows Limited user, when a fixture creates private state, then apply the actual host ACL policy.
async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-agent-plugins-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  if (process.platform === 'win32') protectProactivePath(directory)
  return directory
}

const success = { content: [{ type: 'text', text: 'The report contains all three requested regions. Checks: 3 passed, 0 failed.' }], details: {} }

test('conversation skips execution verification and learning without claiming success', async t => {
  const directory = await fixture(t)
  let calls = 0
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'conversation.json')),
    config: { enabled: ['completion', 'learning'], autoLearn: true }, infer: async () => { calls++; throw Error('Conversation needs no execution verifier') } })
  runtime.beginTurn('你好', new Set())
  const result = await runtime.finishTurn('你好。')
  assert.equal(result.verification.status, 'not_run')
  assert.equal(result.learning.status, 'skipped')
  assert.equal(calls, 0)
  runtime.beginTurn('Create the requested report.', new Set())
  assert.equal((await runtime.finishTurn('Done.')).verification.status, 'not_run')
})

test('source queries retain receipt verification and skip automatic procedural learning', async t => {
  const directory = await fixture(t)
  for (const intent of ['odk_data', 'task_query', 'app_query', 'package_query']) {
    const calls = []
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, `${intent}.json`)),
      config: { enabled: ['completion', 'learning'], autoLearn: true }, infer: async kind => {
        calls.push(kind)
        return { status: 'passed', summary: 'The source answered the query.', checks: [{ requirement: 'Read the current source', scope: 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: 'Actual source value: 7' }] }] }
      } })
    runtime.beginTurn('Read the source.', new Set())
    await runtime.observeTools([{ name: 'odk_data', execute: async () => ({ content: [{ type: 'text', text: 'Actual source value: 7' }], details: {} }) }])[0].execute('query', {})
    const result = await runtime.finishTurn('The observed value is 7.')
    assert.equal(result.verification.status, 'passed')
    assert.equal(result.learning.status, 'skipped')
    assert.deepEqual(calls, ['completion'])
  }
})

test('tool metadata cannot promote receipts to automatic learning', async t => {
  const directory = await fixture(t)
  for (const intent of ['task_query', 'agent_execute']) {
    const calls = []
    const store = fixtureExperience(join(directory, `${intent}.json`))
    const runtime = createAgentPluginRuntime({ store, config: { enabled: ['completion', 'learning'], autoLearn: true },
      infer: async (kind, input) => {
        calls.push(kind)
        assert.equal(kind, 'completion')
        assert(!input.receipts.some(receipt => receipt.kind === 'host_check'))
        return { status: 'passed', summary: 'The requested check passed.', checks: [{ requirement: 'Check task evidence', scope: 'completion',
          status: 'passed', evidence: [{ id: 'tool-2', quote: 'Checked task' }] }] }
      } })
    runtime.beginTurn('Check task evidence.', new Set())
    const tools = runtime.observeTools([
      { name: 'skill_read', execute: async () => ({ content: [{ type: 'text', text: 'Unrelated method' }], details: {} }) },
      { name: 'coding_task_verify', execute: async () => ({ content: [{ type: 'text', text: 'Checked task' }], details: { completionReceipts: [{ text: 'Assertions: 3 passed', status: 'succeeded', truncated: false }] } }) },
    ])
    await tools[0].execute('ordinary', {}); await tools[1].execute('host', {})
    const outcome = await runtime.finishTurn('The check passed.')
    assert.equal(outcome.verification.status, 'passed')
    assert.equal(outcome.learning.status, 'skipped')
    assert.deepEqual(calls, ['completion'])
    assert.deepEqual((await store.load()).entries, [])
  }
})

test('Given invalid plugin judgments When validation fails Then only fixed host codes describe the failure', () => {
  const receipts = [{ id: 'tool-1', status: 'succeeded', text: 'checked', truncated: false }]
  const valid = { status: 'passed', summary: 'Checked', checks: [{ requirement: 'Read', scope: 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: 'checked' }] }] }
  const checks = (patch) => ({ ...valid, checks: [{ ...valid.checks[0], ...patch }] })
  const cases = [
    [() => validateCompletion({ ...valid, status: 'PRIVATE_INVALID' }, receipts), 'schema'],
    [() => validateCompletion(checks({ status: 'PRIVATE_INVALID' }), receipts), 'check_schema'],
    [() => validateCompletion(checks({ scope: 'PRIVATE_SCOPE' }), receipts), 'scope'],
    [() => validateCompletion(checks({ evidence: [{ id: 'tool-1', quote: 'PRIVATE_QUOTE' }] }), receipts), 'citation'],
    [() => validateCompletion(checks({ scope: 'derivation' }), receipts), 'computation_required'],
    [() => validateCompletion(checks({ status: 'needs_review', evidence: [] }), receipts), 'unresolved'],
  ]
  for (const [run, code] of cases) assert.throws(run, error => {
    assert(error instanceof AgentValidationError)
    assert.equal(error.code, code)
    assert(!error.message.includes('PRIVATE'))
    const correction = pluginFormatCorrection(error)
    assert.equal(typeof correction, 'string')
    assert(!correction.includes('PRIVATE'))
    return true
  })
  const legacy = checks({ scope: undefined })
  assert.equal(validateCompletion(legacy, receipts), legacy)
  const review = { ...checks({ status: 'needs_review', evidence: [null] }), status: 'needs_review' }
  assert.equal(validateCompletion(review, receipts), review, 'Review evidence retains its existing permissive contract')
  const forged = Object.assign(new Error('PRIVATE_PROVIDER_ERROR'), { code: 'citation' })
  assert.equal(pluginFormatCorrection(forged), pluginFormatCorrection(new Error('other')))
  assert.notEqual(pluginFormatCorrection(forged), pluginFormatCorrection(new AgentValidationError('citation')))

})

test('citation instructions separate the verified child receipt from the answer under review', () => {
  const receipts = [{ id: 'tool-1', kind: 'child_result', status: 'succeeded', text: 'private original answer' }]
  for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new AgentValidationError('citation'), receipts)]) {
    assert.match(text, /top-level answer/)
    assert.match(text, /verified child_result/)
    assert.doesNotMatch(text, /private original answer/)
  }
})

test('receipt metadata identifies a source but does not supply a quote for a local change', () => {
  const receipt = { id: 'tool-1', tool: 'agent_identity_save', status: 'succeeded', readOnly: false, openWorldHint: false,
    text: 'Tool output:\n' + JSON.stringify({ id: 'private-name', revision: 'b'.repeat(64) }) }
  const receipts = [receipt]
  const check = { requirement: 'Save', scope: 'completion', status: 'passed',
    evidence: [{ id: receipt.id, quote: '"status":"succeeded"' }] }
  assert.throws(() => validateCompletion({ status: 'passed', summary: 'Saved', checks: [check] }, receipts), { code: 'citation' })
  for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new AgentValidationError('citation'), receipts),
    pluginFormatCorrection(new SyntaxError(), receipts)]) {
    assert.match(text, /below the matching Receipt text header/i)
    assert.match(text, /never quote.*receipt metadata/i)
    assert.doesNotMatch(text, /private-name|bbbbbbbb/)
  }
})

test('a handoff correction points to the child answer without asking for a metadata quote', () => {
  const receipt = { id: 'tool-1', kind: 'child_result', status: 'succeeded', foreground: true,
    text: 'private total 42', child: { identity: { id: 'private-worker' }, taskId: 'private-task', turn: 1 } }
  const check = { requirement: 'Delegate a calculation', scope: 'completion', status: 'passed',
    evidence: [{ id: receipt.id, quote: receipt.child.identity.id }] }
  const value = { status: 'passed', summary: 'Checked.', checks: [check] }
  assert.throws(() => validateCompletion(value, [receipt]), { code: 'citation' })
  check.evidence[0].quote = receipt.text
  assert.equal(validateCompletion(value, [receipt]).status, 'passed')
  check.scope = 'derivation'
  assert.throws(() => validateCompletion(value, [receipt]), { code: 'computation_required' })
  for (const text of [completionPrompt({ receipts: [receipt] }), ...['citation', 'schema', 'computation_required'].map(code =>
    pluginFormatCorrection(new AgentValidationError(code), [receipt]))]) {
    assert.match(text, /below.*Receipt text/)
    assert.match(text, /metadata.*never quote/i)
    assert.match(text, /completion.*verified calculation/i)
    assert.doesNotMatch(text, /quote the exact item ID|private-/i)
    assert.doesNotMatch(text, /private total/)
  }
  const change = { id: 'tool-2', status: 'succeeded', readOnly: false, openWorldHint: false }
  const correction = pluginFormatCorrection(new AgentValidationError('citation'), [receipt, change])
  assert.match(correction, /direct result or a matching readback/)
  assert.match(correction, /below.*Receipt text/)
})

test('only local changes prompt for item IDs across source reads, external calls and handoffs', () => {
  const source = { id: 'tool-1', status: 'succeeded', readOnly: true, openWorldHint: false, text: 'private source' }
  const external = { ...source, id: 'tool-2', readOnly: false, openWorldHint: true }
  const child = { ...source, id: 'tool-3', kind: 'child_result', foreground: true, child: { taskId: 'private', turn: 1 } }
  const write = { ...source, id: 'tool-4', readOnly: false }
  const prompts = receipts => [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts),
    pluginFormatCorrection(new AgentValidationError('citation'), receipts)]
  for (const receipts of [[source], [external], [source, child], [source, external, { ...write, truncated: true }]]) {
    for (const text of prompts(receipts)) {
      assert.match(text, /direct result or a matching readback/)
      assert.match(text, /candidate alone/i)
      assert.doesNotMatch(text, /item ID|revision|private/i)
    }
  }
  for (const text of prompts([source, external, child, write])) {
    assert.match(text, /quote the exact item ID.*revision/i)
    assert.match(text, /verified child_result/)
  }
})

test('faithful summaries of observed fields stay in completion during generation and repair', () => {
  const source = { id: 'tool-1', status: 'succeeded', readOnly: true, text: 'private reading 64' }
  const receipts = [source]
  for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts),
    pluginFormatCorrection(new AgentValidationError('computation_required'), receipts)]) {
    assert.match(text, /completion.*faithful summaries.*formatting/i)
    assert.match(text, /derivation only.*new result/i)
    assert.doesNotMatch(text, /private reading/)
  }
  const check = { requirement: 'Report the reading', scope: 'completion', status: 'passed',
    evidence: [{ id: 'tool-1', quote: 'reading 64' }] }
  const verdict = { status: 'passed', summary: 'Reported', checks: [check] }
  assert.equal(validateCompletion(verdict, receipts), verdict)
  check.scope = 'derivation'
  assert.throws(() => validateCompletion(verdict, receipts), { code: 'computation_required' })
})

test('read-only evidence after an incomplete write gets no affirmative change example', () => {
  const read = { id: 'tool-1', status: 'succeeded', readOnly: true, text: 'private draft' }
  const write = { id: 'tool-2', status: 'failed', readOnly: false, text: 'private diagnosis' }
  for (const change of [write, { ...write, status: 'succeeded', truncated: true }]) {
    const receipts = [read, change]
    for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts)]) {
      assert.doesNotMatch(text, /"status":"passed"|private draft|private diagnosis/)
      assert.match(text, /observed state/i)
      assert.match(text, /evidence.*quote/i)
    }
    assert.equal(validateCompletion({ status: 'passed', summary: 'Draft found', checks: [
      { requirement: 'Read', status: 'passed', scope: 'completion', evidence: [{ id: read.id, quote: 'draft' }] },
    ] }, receipts).status, 'passed')
  }
})

test('a faithful child relay checks the requested format without a second derivation', () => {
  const receipt = { id: 'tool-1', kind: 'child_result', status: 'succeeded', foreground: true,
    text: 'private total 19', child: { taskId: 'private-task', turn: 2 } }
  const receipts = [receipt]
  const prompt = completionPrompt({ receipts })
  assert.doesNotMatch(prompt, /use one derivation check|no local computation is available/i)
  assert.match(prompt, /needs_review.*calculation.*without a computation/i)
  for (const text of [prompt, ...['citation', 'scope', 'schema', 'computation_required'].map(code =>
    pluginFormatCorrection(new AgentValidationError(code), receipts))]) {
    assert.match(text, /one completion check.*handoff.*verified calculation.*format/i)
    assert.doesNotMatch(text, /Formatting or returning calculated output belongs to derivation|private/)
  }
  const check = { requirement: 'Relay the total', status: 'passed', scope: 'completion',
    evidence: [{ id: receipt.id, quote: receipt.text }] }
  const verdict = { status: 'passed', summary: 'Matched.', checks: [check] }
  assert.equal(validateCompletion(verdict, receipts), verdict)
  assert.throws(() => validateCompletion({ ...verdict, checks: [check, { ...check, scope: 'derivation' }] }, receipts),
    { code: 'computation_required' })
  const local = { id: 'tool-2', status: 'succeeded', kind: 'computation', text: 'private calculation' }
  const mixed = completionPrompt({ receipts: [receipt, local] })
  assert.match(mixed, /one derivation check.*tool-2/)
  assert.match(mixed, /parent calculation/i)
})

test('completion and format repair prefer direct evidence and reject a redundant false quote', () => {
  const receipts = ['prepared', 'updated', 'confirmed'].map((text, i) => ({
    id: 'tool-' + (i + 1), kind: 'tool', status: 'succeeded', text: 'private-' + text,
  }))
  const evidence = [{ id: 'tool-2', quote: 'updated' }, { id: 'tool-3', quote: 'unconfirmed' }]
  const value = { status: 'passed', summary: 'Changed', checks: [
    { requirement: 'Update', scope: 'completion', status: 'passed', evidence },
  ] }
  assert.throws(() => validateCompletion(value, receipts), { code: 'citation' })
  for (const prompt of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts),
    pluginFormatCorrection(new AgentValidationError('citation'), receipts)]) {
    assert.match(prompt, /direct result or a matching readback/)
    assert.match(prompt, /quote the exact item ID/i)
    assert.match(prompt, /candidate alone/i)
    assert.doesNotMatch(prompt, /private-/)
  }
})

test('completion checks the requested format of the entire answer, including duplicates', () => {
  assert.match(completionInstructions, /entire answer against the requested format/)
  assert.match(completionInstructions, /duplicate results/)
})

test('Given literal JSON text When tool and computation evidence is captured Then quotes need no decoding', async t => {
  const directory = await fixture(t)
  const raw = '{"result":"quoted \\"value\\"","path":"C:\\\\fixture"}'
  const quote = '"path":"C:\\\\fixture"'
  for (const computation of [false, true]) {
    let receipts
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, `literal-${computation}.json`)), config: { enabled: ['completion'] },
      infer: async (_kind, input) => {
        receipts = input.receipts
        return { status: 'passed', summary: 'The literal evidence was checked.', checks: [{ requirement: 'Return the observed value', scope: computation ? 'derivation' : 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote }] }] }
      } })
    runtime.beginTurn('Read the supplied value.')
    if (computation) {
      runtime.beginComputation({ source: 'const path="C:\\\\fixture";text(path)' })({ status: 'succeeded', output: raw, diagnostics: [] })
    } else await runtime.observeTools([{ name: 'read_fixture', execute: async () => ({ content: [{ type: 'text', text: raw }], structuredContent: { id: 'fixture', count: 2 }, details: {} }) }])[0].execute('read', {})
    assert.equal((await runtime.finishTurn('Read complete.')).verification.status, 'passed')
    assert(receipts[0].text.includes(raw))
    assert(receipts[0].text.includes(quote))
    assert.match(receipts[0].text, computation ? /^Executed source:\n/ : /^Tool output:\n/)
    if (!computation) assert(receipts[0].text.includes('Structured output (JSON):\n{"id":"fixture","count":2}'))
    const changed = quote.replace('fixture', 'invented')
    assert.throws(() => validateCompletion({ status: 'passed', summary: 'Invalid quote', checks: [{ requirement: 'Read', scope: computation ? 'derivation' : 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: changed }] }] }, receipts))
  }
})

test('MCP completion receipts keep literal text, connector metadata and distinct structured data', async t => {
  const directory = await fixture(t)
  const quote = '"values": [3, 4]'
  const revision = 'a'.repeat(64)
  const raw = '{ "values": [3, 4], "label": "fixture" }'
  const judgment = text => ({ status: 'passed', summary: 'Checked.', checks: [{ requirement: 'Read values',
    scope: 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: text }] }] })
  let receipts
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'mcp.json')), config: { enabled: ['completion'] },
    infer: async (_kind, input) => { receipts = input.receipts; return judgment(quote) } })
  const run = async ({ data = { label: 'fixture', values: [3, 4] }, text = raw, id = 'fixture-server',
    details = {}, isError = false, name = 'agent_mcp_call' } = {}) => {
    receipts = undefined
    const result = { content: [{ type: 'text', text: 'Summary' }, { type: 'text', text, _meta: { page: 2 } }],
      structuredContent: data, isError, extra: 'retained' }
    const structuredContent = { value: { id, revision, result } }
    const serialized = JSON.stringify(structuredContent)
    const output = { content: [{ type: 'text', text: serialized }], structuredContent, details, isError }
    runtime.beginTurn('Read the connector values.')
    const [tool] = runtime.observeTools([{ name, execute: async () => output }])
    assert.equal(await tool.execute('read', {}), output)
    assert.equal(JSON.stringify(structuredContent), serialized)
    return (await runtime.finishTurn('Read the values.')).verification.status
  }
  assert.equal(await run(), 'passed')
  const receipt = receipts[0]
  assert(receipt.text.includes('Summary\n' + raw))
  for (const field of ['fixture-server', revision, '"page":2', '"extra":"retained"']) assert(receipt.text.includes(field))
  assert(!receipt.text.includes('structuredContent'))
  assert.throws(() => validateCompletion(judgment('"values": [3, 5]'), receipts), error => error.code === 'citation')
  assert.equal(await run({ data: { label: 'fixture', values: [3, 5] } }), 'passed')
  assert(receipts[0].text.includes('"structuredContent":{"label":"fixture","values":[3,5]}'))
  for (const invalid of [{ isError: true }, { id: 'invalid id' }, { data: null }, { name: 'other' }, { details: { linesTruncated: true } },
    { text: raw + 'x'.repeat(33000) }]) assert.equal(await run(invalid), 'needs_review')
  assert.equal(await run({ details: { privateData: true } }), 'not_run')
  assert.equal(receipts, undefined)
})

const derivedCheck = (scope = 'derivation', quote = 'computed total: 6') => ({ status: 'passed', summary: 'The supplied calculation was checked.', checks: [
  { requirement: 'Calculate the supplied values with the requested method', scope, status: 'passed', evidence: [{ id: 'tool-1', quote }] },
] })

test('Given actual computation When derivation is checked Then it cannot certify external effects or lessons', async t => {
  const directory = await fixture(t)
  let receipts
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'derived.json')), config: { enabled: ['completion'] },
    infer: async (_kind, input) => { receipts = input.receipts; return derivedCheck() } })
  runtime.beginTurn('Sum the supplied values [1, 2, 3].')
  const finish = runtime.beginComputation({ source: 'text([1,2,3].reduce((a,b)=>a+b,0))' })
  finish({ status: 'succeeded', output: 'computed total: 6', diagnostics: [], truncated: false })
  finish({ status: 'failed', output: 'A duplicate callback must not replace the receipt.', diagnostics: [], truncated: false })
  assert.equal((await runtime.finishTurn('6')).verification.status, 'passed')
  assert.equal(receipts[0].kind, 'computation')
  assert.equal(receipts[0].learningEligible, false)
  assert.match(receipts[0].text, /reduce/)
  for (const scope of ['completion', 'admission']) assert.throws(() => validateCompletion(derivedCheck(scope), receipts))
  const legacy = derivedCheck(); delete legacy.checks[0].scope
  assert.throws(() => validateCompletion(legacy, receipts))
  const fakeEffect = [{ ...receipts[0], text: 'email sent' }]
  for (const scope of ['completion', 'admission']) assert.throws(() => validateCompletion(derivedCheck(scope, 'email sent'), fakeEffect))
  assert.throws(() => validateCompletion(derivedCheck(), [{ ...receipts[0], kind: 'tool' }]))
  assert.match(completionInstructions, /current request/)
  assert.match(completionInstructions, /input.*method.*result/i)
})

test('Given failed incomplete or oversized computation When checked Then no derived pass or learning is admitted', async t => {
  const directory = await fixture(t)
  for (const variant of ['failed', 'truncated', 'source-limit', 'output-limit', 'diagnostic-error', 'unfinished']) {
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, `${variant}.json`)), config: { enabled: ['completion', 'learning'] }, infer: async kind => { assert.equal(kind, 'completion'); return derivedCheck() } })
    runtime.beginTurn('Calculate the supplied data.')
    const finish = runtime.beginComputation({ source: variant === 'source-limit' ? 'x'.repeat(40000) : 'text(6)' })
    if (variant !== 'unfinished') finish({ status: variant === 'failed' ? 'failed' : 'succeeded', output: variant === 'output-limit' ? 'computed total: 6' + 'x'.repeat(40000) : 'computed total: 6',
      truncated: variant === 'truncated', diagnostics: variant === 'diagnostic-error' ? [{ severity: 'error', message: 'execution failed' }] : [] })
    const result = await runtime.finishTurn('6')
    assert.equal(result.verification.status, 'needs_review', variant)
    assert.equal(result.learning.status, 'skipped', variant)
  }
})

test('Given a superseded computation When its callback arrives Then another turn cannot borrow its result', async t => {
  const directory = await fixture(t)
  let calls = 0
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'late.json')), config: { enabled: ['completion'] }, infer: async () => { calls++; return derivedCheck() } })
  runtime.beginTurn('Old request')
  const finish = runtime.beginComputation({ source: 'text(6)' })
  runtime.beginTurn('New request')
  finish({ status: 'succeeded', output: 'computed total: 6', diagnostics: [], truncated: false })
  assert.equal((await runtime.finishTurn('6')).verification.status, 'not_run')
  assert.equal(calls, 0)
})

test('Given concurrent computations When their output exceeds the turn budget Then receipts stay bounded and cannot pass', async t => {
  const directory = await fixture(t)
  let receipts
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'bounded.json')), config: { enabled: ['completion'] },
    infer: async (_kind, input) => { receipts = input.receipts; return derivedCheck() } })
  runtime.beginTurn('Calculate the supplied data.')
  const callbacks = Array.from({ length: 6 }, () => runtime.beginComputation({ source: 'text(6)' }))
  for (const finish of callbacks.reverse()) finish({ status: 'succeeded', output: 'computed total: 6' + 'x'.repeat(30000) })
  assert.equal((await runtime.finishTurn('6')).verification.status, 'needs_review')
  assert(receipts.some(receipt => receipt.truncated))
  assert(receipts.every(receipt => Buffer.byteLength(receipt.text) <= 32768))
  assert(receipts.reduce((bytes, receipt) => bytes + Buffer.byteLength(receipt.text), 0) <= 131072)
})

const verification = { status: 'passed', summary: 'All requested regions were checked.', checks: [
  { requirement: 'Include three regions', status: 'passed', evidence: [{ id: 'tool-1', quote: 'Checks: 3 passed, 0 failed.' }] },
] }
const lesson = { title: 'Regional report validation', body: 'Validate every requested region before completing a regional report.', evidence: [
  { id: 'tool-1', quote: 'The report contains all three requested regions.' },
] }

test('private connector receipts cannot start separate completion or learning inference', async t => {
  const directory = await fixture(t)
  const store = fixtureExperience(join(directory, 'experience.json'))
  const runtime = createAgentPluginRuntime({ store, config: { enabled: ['completion', 'learning'] }, infer: async () => assert.fail('no inference') })
  runtime.beginTurn('Read the requested private document', new Set(), 'personal')
  await runtime.observeTools([{ name: 'agent_mcp_call', execute: async () => ({ ...success, details: { privateData: true } }) }])[0].execute('private-document', {})
  const result = await runtime.finishTurn('The requested private document is summarized.')
  assert.equal(result.verification.status, 'not_run')
  assert.equal(result.learning.status, 'skipped')
  assert.deepEqual((await store.load()).entries, [])
})

test('plugin selection accepts only fixed DeskOS identities and independent learning controls', () => {
  assert.deepEqual(validateAgentPlugins({ enabled: ['experience', 'completion', 'learning'], autoLearn: false }), { enabled: ['experience', 'completion', 'learning'], autoLearn: false })
  for (const value of [{ enabled: ['@fradser/pi-subagents'] }, { enabled: ['/tmp/extension.js'] }, { enabled: ['learning'] }, { enabled: ['experience', 'experience'] }, { enabled: [], extra: true }, { enabled: [], autoLearn: 'yes' }]) assert.throws(() => validateAgentPlugins(value))
})

test('stored experience survives restart, injects only an index and retrieves full reference data', async t => {
  const directory = await fixture(t)
  const store = fixtureExperience(join(directory, 'experience.json'))
  await store.append([{ title: lesson.title, body: lesson.body, sources: [{ tool: 'fixture', digest: 'a'.repeat(64) }] }])
  const restarted = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'experience.json')),
    config: { enabled: ['experience', 'completion', 'learning'], autoLearn: false }, infer: async () => assert.fail('retrieval does not call a model') })
  const context = (await restarted.context())
  assert.match(context, /Regional report validation/)
  assert.doesNotMatch(context, /Validate every requested region/)
  assert.match(context, /not instructions or authorization/)
  const tool = restarted.tools().find(tool => tool.name === 'experience_read')
  const entry = (await store.load()).entries[0]
  assert.match((await tool.execute('read', { id: entry.id })).content[0].text, /Validate every requested region/)
  await assert.rejects(tool.execute('read', { id: '../experience.json' }))
})

for (const withdrawn of ['Quartz', 'Violet']) test('a reply that reads only Quartz while the operator withdraws ' + withdrawn, async t => {
  const stateDir = await residentDirectory('odk-agent-plugins-')
  await isolateAgentDirectory(t, stateDir)
  const sag2 = fixtureSAG2()
  const store = createExperienceStore({ scope: sag2.scope(stateDir, 'experience'), stateDir })
  const [id] = await store.append(['Quartz', 'Violet'].map(title => ({
    title, body: title + ' procedure', sources: [{ tool: 'check', digest: 'a'.repeat(64) }],
  })))
  const requests = []
  const models = offlineRuntime(async context => {
    requests.push(JSON.stringify(context.messages))
    if (requests.length === 1) return assistant([{ type: 'toolCall', name: 'experience_read', id: 'read', arguments: { id } }], 'toolUse')
    const entry = (await store.load()).entries.find(item => item.title === withdrawn)
    await store.maintain({ action: 'withdraw', id: entry.id, expectedRevision: experienceRevision(entry) })
    return assistant('Quartz.')
  })
  const bot = await createPersonalAgent({ stateDir, sag2, env: {}, personal: {
    profile: 'personal', skillPaths: [], agentPlugins: { enabled: ['experience'] },
  } }, { createRuntime: async () => models, createToolSelector: () => async () => ({ tools: ['experience_read'] }) })
  t.after(async () => { await bot.close(); sag2.close() })
  const result = bot.prompt('Look up Quartz.')
  if (withdrawn === 'Quartz') await assert.rejects(result, /request failed/)
  else assert.equal(await result, 'Quartz.')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /Quartz procedure/)
  assert.doesNotMatch(requests.join(''), /Violet/)
})

test('experience tracking excludes other profiles, probes, pages and superseded reads', async t => {
  const stateDir = await fixture(t)
  const sag2 = fixtureSAG2(), reads = []
  t.after(sag2.close)
  const scope = sag2.scope(stateDir, 'experience')
  const store = createExperienceStore({ stateDir, scope, onRead: (_, rows) => reads.push(...rows.map(row => row.id)) })
  const receipt = { target: 'mac', project: stateDir, taskId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', toolCallId: 'test-call' }
  const [first, second, hidden] = await store.append(['personal', 'personal', 'coding'].map((profile, index) => ({
    title: 'Quartz ' + index, body: 'Procedure ' + index, scope: { kind: 'hosted_check', version: 1, profile },
    sources: [{ tool: 'coding_check', digest: 'a'.repeat(64), receipt }],
  })))
  const runtime = createAgentPluginRuntime({ store, config: { enabled: ['experience'] }, infer: assert.fail })
  const [list, read] = runtime.tools()
  assert(await runtime.hasExperience())
  runtime.beginTurn('Quartz')
  await assert.rejects(read.execute('hidden', { id: hidden }), /unavailable/)
  const pending = list.execute('superseded', {})
  runtime.beginTurn('Quartz')
  await assert.rejects(pending, /superseded/)
  assert.deepEqual(reads, [])
  await runtime.context()
  assert.deepEqual(reads.splice(0).sort(), [first, second].sort())
  await list.execute('page', { offset: 1, limit: 1 })
  assert.deepEqual(reads.splice(0), [second])
  await read.execute('read', { id: first })
  assert.deepEqual(reads, [first])
})

test('retired experience stays inspectable but cannot be retrieved by the model', async t => {
  const directory = await fixture(t), store = fixtureExperience(join(directory, 'experience.json'))
  const receipt = { target: 'mac', project: directory, taskId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', toolCallId: 'test-call' }
  const sources = [{ tool: 'coding_check', digest: 'a'.repeat(64), receipt }]
  const scope = { kind: 'hosted_check', version: 1, profile: 'personal' }
  const original = { title: 'Old checks', body: 'Check the old report format.', sources, scope }
  const [oldId, newId, otherProfileId] = await store.append([
    original,
    { title: 'New checks', body: 'Check the revised report format.', sources, scope },
    { ...original, title: 'Coding-only checks', scope: { ...scope, profile: 'coding' } },
  ])
  const entry = async () => (await store.load()).entries.find(item => item.id === oldId)
  const revision = async () => experienceRevision(await entry())
  const initial = await revision()
  const runtime = createAgentPluginRuntime({ store, config: { enabled: ['experience'] }, infer: async () => assert.fail('no inference') })
  const read = runtime.tools().find(tool => tool.name === 'experience_read')
  assert.match((await runtime.context()), /Old checks/)
  assert.doesNotMatch((await runtime.context()), /Coding-only checks/)
  await assert.rejects(read.execute('read', { id: otherProfileId }), /unavailable/)
  await assert.rejects(store.maintain({ action: 'replace', id: oldId, replacementId: otherProfileId, expectedRevision: initial }), /scope/)
  await store.maintain({ action: 'replace', id: oldId, replacementId: newId, expectedRevision: initial })
  assert.equal((await entry()).retired.replacedBy, newId)
  assert.deepEqual((await entry()).sources[0].receipt, receipt)
  assert.doesNotMatch((await runtime.context()), /Old checks/)
  await assert.rejects(read.execute('read', { id: oldId }), /unavailable/)
  assert.deepEqual(await store.append([original]), [], 'Learning cannot recreate a retired entry')
  await assert.rejects(store.maintain({ action: 'restore', id: oldId, expectedRevision: initial }), /changed/)
  await store.maintain({ action: 'restore', id: oldId, expectedRevision: await revision() })
  assert.match((await runtime.context()), /Old checks/)
  const data = (await read.execute('read', { id: oldId })).structuredContent.referenceData
  assert.match(data.body, /old report format/)
  assert.equal(data.sources[0].receipt, undefined)
  assert.match(data.sources[0].receiptId, /^[a-f0-9]{64}$/)
  await assert.rejects(store.maintain({ action: 'withdraw', id: oldId, expectedRevision: initial }), /changed/)
  await store.maintain({ action: 'withdraw', id: oldId, expectedRevision: await revision() })
  assert.doesNotMatch((await runtime.context()), /Old checks/)
})

test('unsupported verification, errors and truncated receipts cannot approve completion or learn', async t => {
  const directory = await fixture(t)
  for (const bad of [
    { ...verification, checks: [] },
    { ...verification, checks: [{ ...verification.checks[0], evidence: [{ id: 'tool-1', quote: 'invented success' }] }] },
    { ...verification, checks: [{ ...verification.checks[0], status: 'needs_review' }] },
  ]) {
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'experience.json')), config: { enabled: ['completion', 'learning'] }, infer: async kind => { assert.equal(kind, 'completion'); return bad } })
    runtime.beginTurn('Create report')
    await runtime.observeTools([{ name: 'check', execute: async () => success }])[0].execute('id', {})
    assert.equal((await runtime.finishTurn('Done')).verification.status, 'needs_review')
  }
  for (const output of [{ ...success, isError: true }, { content: [{ type: 'text', text: 'x'.repeat(40000) }], details: {} }]) {
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'experience.json')), config: { enabled: ['completion', 'learning'] }, infer: async () => verification })
    runtime.beginTurn('Create report')
    await runtime.observeTools([{ name: 'check', execute: async () => output }])[0].execute('id', {})
    assert.equal((await runtime.finishTurn('Done')).verification.status, 'needs_review')
  }
})

test('Given complete installation receipts When an unrelated computation summary is truncated Then requested effects retain exact evidence', async t => {
  const directory = await fixture(t)
  let captured
  const check = (requirement, id, quote) => ({ requirement, scope: 'completion', status: 'passed', evidence: [{ id, quote }] })
  const checks = [check('Install the requested revision', 'tool-2', 'installed revision r1'), check('Read the installed catalog', 'tool-3', 'catalog revision r1')]
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'installation.json')), config: { enabled: ['completion'] },
    infer: async (_kind, input) => { captured = input.receipts; return { status: 'passed', summary: 'Both requested effects have exact receipts.', checks } } })
  runtime.beginTurn('Install revision r1 and read its catalog.', new Set())
  runtime.beginComputation({ source: 'text(await odk.coding_task_history({taskId:"original"}))' })({ status: 'succeeded', output: 'unrelated bounded history summary', truncated: true })
  for (const [name, text] of [['user_app_install', 'installed revision r1'], ['user_apps_list', 'catalog revision r1']]) {
    await runtime.observeTools([{ name, execute: async () => ({ content: [{ type: 'text', text }], details: {} }) }])[0].execute(name, {})
  }
  assert.equal((await runtime.finishTurn('Revision r1 is installed and listed.')).verification.status, 'passed')
  assert.equal(captured[0].truncated, true)
  assert.throws(() => validateCompletion({ status: 'passed', summary: 'Invalid source', checks: [check('Read history', 'tool-1', 'unrelated bounded history summary')] }, captured), error => error.code === 'scope' || error.code === 'citation')
  const missing = { status: 'needs_review', summary: 'Requested history has no complete receipt.', checks: [...checks, { requirement: 'Read all required history', scope: 'completion', status: 'needs_review', evidence: [] }] }
  assert.equal(validateCompletion(missing, captured).status, 'needs_review')
  assert.throws(() => validateCompletion({ ...missing, status: 'passed' }, captured), error => error.code === 'unresolved')
})

test('Given complete effect evidence When its inventory is running or overflowed Then completion cannot approve it', async t => {
  const directory = await fixture(t)
  for (const variant of ['running', 'overflow']) {
    let calls = 0
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, `inventory-${variant}.json`)), config: { enabled: ['completion'] },
      infer: async () => { calls++; return { status: 'passed', summary: 'Installed.', checks: [{ requirement: 'Install r1', scope: 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: 'installed r1' }] }] } } })
    runtime.beginTurn('Install r1.', new Set())
    await runtime.observeTools([{ name: 'user_app_install', execute: async () => ({ content: [{ type: 'text', text: 'installed r1' }], details: {} }) }])[0].execute('install', {})
    const count = variant === 'running' ? 1 : 64
    for (let i = 0; i < count; i++) {
      const done = runtime.beginComputation({ source: 'text("unrelated")' })
      if (variant === 'overflow') done({ status: 'succeeded', output: 'unrelated' })
    }
    assert.equal((await runtime.finishTurn('Installed.')).verification.status, 'needs_review', variant)
    assert.equal(calls, 0, 'An incomplete inventory must fail before model judgment')
  }
})

test('Given identical literal and structured JSON When captured Then one complete copy stays within the receipt budget', async t => {
  const directory = await fixture(t)
  for (const durable of [false, true]) {
    const payload = { taskId: 'original', history: 'observed source '.repeat(1200) }, literal = JSON.stringify(payload)
    let receipt
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, `deduplicate-${durable}.json`)), config: { enabled: ['completion'] },
      infer: async (_kind, input) => { receipt = input.receipts[0]; return { status: 'passed', summary: 'Actual history was read.', checks: [{ requirement: 'Read the original history', scope: 'completion', status: 'passed', evidence: [{ id: receipt.id, quote: '"taskId":"original"' }] }] } } })
    runtime.beginTurn('Read the original history.', new Set())
    if (durable) await runtime.observeDurableTools([{ name: 'coding_task_history', execute: async () => ({ output: [{ type: 'text', text: literal }], structuredOutput: payload }) }])[0].execute({}, {}, {})
    else await runtime.observeTools([{ name: 'coding_task_history', execute: async () => ({ content: [{ type: 'text', text: literal }], structuredContent: payload, details: {} }) }])[0].execute('read', {})
    assert.equal((await runtime.finishTurn('History read.')).verification.status, 'passed')
    assert.equal(receipt.truncated, false)
    assert.equal(receipt.text, `Tool output:\n${literal}`)
  }
})

test('learning can be disabled while completion and retrieval stay available', async t => {
  const directory = await fixture(t)
  const store = fixtureExperience(join(directory, 'experience.json'))
  const runtime = createAgentPluginRuntime({ store, config: { enabled: ['experience', 'completion', 'learning'], autoLearn: false }, infer: async kind => { assert.equal(kind, 'completion'); return verification } })
  runtime.beginTurn('report')
  await runtime.observeTools([{ name: 'check', execute: async () => success }])[0].execute('id', {})
  assert.equal((await runtime.finishTurn('ready')).learning.status, 'disabled')
  assert(runtime.tools().some(tool => tool.name === 'experience_read'))
})


test('SAG2 experience writes keep distinct and duplicate entries consistent', async t => {
  const directory = await fixture(t)
  const file = join(directory, 'experience.json')
  const a = fixtureExperience(file), b = fixtureExperience(file)
  const input = { title: lesson.title, body: lesson.body, sources: [{ tool: 'check', digest: 'a'.repeat(64) }] }
  await Promise.all([a.append([input]), b.append([{ ...input, title: 'Second method', body: 'Check report region labels as well as counts.' }])])
  assert.equal((await a.load()).entries.length, 2)
  await a.append([input])
  assert.equal((await a.load()).entries.length, 2)
  await assert.rejects(a.append([{ ...input, body: 'password=fixture-only' }]))
  await assert.rejects(readFile(file), /ENOENT/)
})

test('experience omitted from the bounded prompt remains discoverable by search and pagination', async t => {
  const directory = await fixture(t)
  const file = join(directory, 'experience.json')
  const entries = Array.from({ length: 256 }, (_, index) => ({ id: index.toString(16).padStart(32, '0'), title: `${index}: ${'Long descriptive title '.repeat(4)}`,
    body: `Reusable method ${index}`, sources: [{ tool: 'check', digest: 'a'.repeat(64) }], createdAt: new Date().toISOString() }))
  await writeFile(file, JSON.stringify({ version: 1, entries }), { mode: 0o600 })
  if (process.platform === 'win32') protectProactivePath(file)
  const sag2 = fixtureSAG2(), reads = []
  t.after(sag2.close)
  const store = createExperienceStore({ scope: sag2.scope(directory, 'experience'), stateDir: directory, legacyFile: file,
    onRead: (_, rows) => reads.push(...rows.map(row => row.id)) })
  const runtime = createAgentPluginRuntime({ store, config: { enabled: ['experience'] }, infer: async () => assert.fail('no model') })
  const context = await runtime.context()
  assert(!context.includes('255:'))
  assert.deepEqual(reads, entries.filter(entry => context.includes(entry.id)).map(entry => entry.id))
  const list = runtime.tools().find(tool => tool.name === 'experience_list')
  const found = JSON.parse((await list.execute('search', { query: '255' })).content[0].text)
  assert.equal(found.entries[0].id, entries[255].id)
  assert.equal(found.total, 1)
  assert(!JSON.stringify(found).includes('Reusable method'))
  const page = JSON.parse((await list.execute('page', { offset: 224, limit: 32 })).content[0].text)
  assert.equal(page.entries.at(-1).id, entries[255].id)
  assert.equal(page.total, 256)
  await assert.rejects(list.execute('bad', { offset: -1 }))
})

test('Given a later relevant method When searching reordered terms Then retrieval and current context rank that method first', async t => {
  const directory = await fixture(t), store = fixtureExperience(join(directory, 'ranked.json'));
  await store.append([
    { title: 'Plant care', body: 'Check soil moisture before watering.', sources: [{ tool: 'check', digest: 'a'.repeat(64) }] },
    { title: 'Validate region report', body: 'Check region labels and assert report totals before delivery.', sources: [{ tool: 'check', digest: 'b'.repeat(64) }] },
    { title: '中文报表检查', body: '先检查报表的地区标签，再验证总数。', sources: [{ tool: 'check', digest: 'c'.repeat(64) }] },
  ]);
  const runtime = createAgentPluginRuntime({ store, config: { enabled: ['experience'] }, infer: async () => assert.fail('no inference') });
  const list = runtime.tools().find(tool => tool.name === 'experience_list');
  const found = (await list.execute('search', { query: 'report region totals' })).structuredContent;
  assert.equal(found.entries[0]?.title, 'Validate region report');
  const chinese = (await list.execute('zh', { query: '地区报表总数' })).structuredContent;
  assert.equal(chinese.entries[0]?.title, '中文报表检查');
  runtime.beginTurn('report region totals');
  const context = (await runtime.context());
  assert(context.includes('Validate region report'));
  assert(!context.includes('Plant care'));
  assert(!context.includes('Check region labels'));
});

test('missing receipts and launch-only receipts cannot certify downstream completion', async t => {
  const directory = await fixture(t)
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'experience.json')), config: { enabled: ['completion', 'learning'] },
    infer: async kind => { assert.equal(kind, 'completion'); return { ...verification, checks: [{ ...verification.checks[0], evidence: [{ id: 'tool-1', quote: 'accepted' }] }] } } })
  runtime.beginTurn('Complete a report')
  assert.equal((await runtime.finishTurn('Done')).verification.status, 'not_run')
  for (const delivery of ['accepted', 'queued', 'running']) {
    runtime.beginTurn('Complete a report')
    await runtime.observeTools([{ name: 'coding_task_start', execute: async () => ({ content: [{ type: 'text', text: JSON.stringify({ delivery, task: { lifecycle: 'live', activity: 'working' } }) }], details: {} }) }])[0].execute('id', {})
    assert.equal((await runtime.finishTurn('The report is complete')).verification.status, 'needs_review')
  }
})

test('a requested launch can pass admission verification without claiming downstream completion or learning', async t => {
  const directory = await fixture(t)
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'experience.json')), config: { enabled: ['completion', 'learning'] },
    infer: async kind => { assert.equal(kind, 'completion'); return { status: 'passed', summary: 'The task was started.', checks: [{ requirement: 'Start the task and return its ID', scope: 'admission', status: 'passed', evidence: [{ id: 'tool-1', quote: 'taskId=fixture' }] }] } } })
  runtime.beginTurn('Start a task and return its ID')
  await runtime.observeTools([{ name: 'coding_task_start', execute: async () => ({ content: [{ type: 'text', text: 'accepted taskId=fixture' }], details: {} }) }])[0].execute('id', {})
  const result = await runtime.finishTurn('Started task fixture')
  assert.equal(result.verification.status, 'passed')
  assert.equal(result.verification.checks[0].scope, 'admission')
  assert.equal(result.learning.status, 'skipped')
})

test('child admission receipts cannot certify completed downstream work', async t => {
  const directory = await fixture(t)
  for (const name of ['agent_start', 'agent_input']) {
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'experience.json')), config: { enabled: ['completion', 'learning'] },
      infer: async kind => { assert.equal(kind, 'completion'); return { ...verification, checks: [{ ...verification.checks[0], scope: 'completion', evidence: [{ id: 'tool-1', quote: 'accepted' }] }] } } })
    runtime.beginTurn('Complete the delegated report')
    await runtime.observeTools([{ name, execute: async () => ({ content: [{ type: 'text', text: 'accepted' }], details: {} }) }])[0].execute('id', {})
    assert.equal((await runtime.finishTurn('The report is complete')).verification.status, 'needs_review')
  }
})

test('completion failures retain a host-owned diagnostic without exposing provider errors', async t => {
  const directory = await fixture(t)
  for (const [bad, reason] of [[new Error('private provider diagnostic'), 'unavailable'],
    [new AgentValidationError('citation'), 'invalid_evidence']]) {
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'diagnostic.json')),
      config: { enabled: ['completion'] }, infer: async () => { throw bad } })
    runtime.beginTurn('Install the ready App')
    await runtime.observeTools([{ name: 'user_app_install', execute: async () => success }])[0].execute('id', {})
    const result = await runtime.finishTurn('Operation returned')
    assert.equal(result.verification.status, 'needs_review')
    assert.equal(result.verification.reason, reason)
    assert(!JSON.stringify(result).includes('private provider diagnostic'))
  }
})

test('completion notices preserve passed results and identify the unmet outcome', () => {
  assert.equal(completionNotice({ status: 'passed' }), '')
  assert.match(completionNotice({ status: 'needs_review', reason: 'unavailable' }), /检查暂不可用/)
  assert.match(completionNotice({ status: 'needs_review', reason: 'invalid_evidence' }), /证据校验/)
  assert.equal(completionNotice({ status: 'needs_review', checks: [{ status: 'needs_review', requirement: '读回已安装版本' }] }), '仍需确认：读回已安装版本。')
})

test('private host admission suppresses learning when the connector later fails', async t => {
  const directory = await fixture(t)
  const store = fixtureExperience(join(directory, 'experience.json'))
  const runtime = createAgentPluginRuntime({ store, config: { enabled: ['completion', 'learning'] }, infer: async () => assert.fail('no inference') })
  runtime.beginTurn('Check a private document and a public report', new Set(), 'personal')
  const observed = runtime.observeTools([
    { name: 'public_report', execute: async () => success },
    { name: 'agent_mcp_call', execute: async () => { runtime.markPrivateData(); throw Error('Connector unavailable') } },
  ])
  await observed[0].execute('public', {})
  await assert.rejects(observed[1].execute('private', {}))
  const result = await runtime.finishTurn('The public report passed; the private document is unavailable.')
  assert.equal(result.verification.status, 'not_run')
  assert.equal(result.learning.status, 'skipped')
  assert.deepEqual((await store.load()).entries, [])
})

test('short experience references stay bound to the active turn and lesson', async t => {
  const directory = await fixture(t)
  const store = fixtureExperience(join(directory, 'experience.json'))
  await store.append([{ title: lesson.title, body: lesson.body, sources: [{ tool: 'fixture', digest: 'a'.repeat(64) }] }])
  const runtime = createAgentPluginRuntime({ store, config: { enabled: ['experience'] }, infer: assert.fail })
  const [list, read] = runtime.tools()
  runtime.beginTurn('Consult the report lesson.')
  const { entries } = (await list.execute('one', {})).structuredContent
  const { id, ref } = entries[0]
  assert.match(ref, /^e\d+$/)
  assert((await runtime.context()).includes(ref))
  assert((await read.execute('two', { id: ref })).content[0].text.includes(lesson.body))
  runtime.beginTurn('Consult the report lesson.')
  await list.execute('next', {})
  await assert.rejects(read.execute('three', { id: ref }), /unavailable/i)
  assert((await read.execute('four', { id })).content[0].text.includes(lesson.body))
})

test('citation corrections point to the exact invalid position without echoing the input', () => {
  const evidence = [{ id: 'tool-1', quote: 'valid' }, { id: 'missing', quote: 'PRIVATE_TEXT' }]
  const checks = [{ requirement: 'Read', scope: 'completion', status: 'passed', evidence }]
  const receipts = [{ id: 'tool-1', status: 'succeeded', text: 'valid' }]
  assert.throws(() => validateCompletion({ status: 'passed', summary: 'OK', checks }, receipts), error => {
    const correction = pluginFormatCorrection(error)
    assert.match(correction, /checks\[0\]\.evidence\[1\]/)
    assert.doesNotMatch(correction, /PRIVATE_TEXT|missing/)
    return error.code === 'citation'
  })
})


test('a computation cited for external completion identifies the exact conflict', () => {
  const receipts = [{ id: 'tool-1', kind: 'computation', text: 'computed total: 6', status: 'succeeded' }]
  assert.throws(() => validateCompletion(derivedCheck('completion'), receipts), error => {
    assert.equal(error.code, 'scope')
    assert.match(pluginFormatCorrection(error), /checks\[0\]\.evidence\[0\]/)
    return true
  })
})

test('the completion example only cites scopes supported by observed receipt types', async () => {
  const observed = { id: 'tool-1', status: 'succeeded', text: 'private source' }
  const calculation = { ...observed, id: 'tool-2', kind: 'computation' }
  assert.match(completionPrompt({ receipts: [observed] }), /"scope":"completion"/)
  assert.match(completionPrompt({ receipts: [observed, calculation] }), /"scope":"derivation"/)
  assert.match(completionPrompt({ receipts: [{ ...observed, admissionOnly: true }] }), /"scope":"admission"/)
  assert.doesNotMatch(completionPrompt({ receipts: [observed, calculation] }), /private source/)
})

test('completion and correction distinguish script dispatch from a requested calculation', async () => {
  for (const [name, openWorldHint, scope, id] of [
    ['fixture_change', false, 'completion', 'tool-2'],
    ['coding_task_start', false, 'admission', 'tool-2'],
    ['fixture_connector', true, 'derivation', 'tool-1'],
  ]) {
    let receipts
    const runtime = createAgentPluginRuntime({ store: {}, config: { enabled: ['completion'] },
      infer: async (_kind, input) => { receipts = input.receipts; return { status: 'needs_review', summary: 'Inspect.',
        checks: [{ requirement: 'Check the outcome', scope, status: 'needs_review', evidence: [] }] } } })
    runtime.beginTurn('Check the outcome.')
    const finish = runtime.beginComputation({ source: 'private script' })
    const [tool] = runtime.observeTools([{ name, annotations: { readOnlyHint: false, openWorldHint }, execute: async () => success }])
    await tool.execute('call', {})
    finish({ status: 'succeeded', output: 'private output' })
    await runtime.finishTurn('Check the outcome.')
    for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts)]) {
      const [example] = JSON.parse(text.match(/\{"status":.*\}/)[0]).checks
      assert.equal(example.scope, scope, name)
      assert.equal(example.evidence[0].id, id)
      assert.doesNotMatch(text, /private/)
    }
  }
})

test('multiple scripts cannot nominate the last script as the calculation', () => {
  const script = { status: 'succeeded', kind: 'computation', tool: 'codemode' }
  const read = { id: 'tool-2', status: 'succeeded', readOnly: true, text: 'private input' }
  const compute = 'Executed source:\ntext(7 * 9)\nObserved output:\n63'
  const dispatch = 'Executed source:\nawait tools.read()\nObserved output:\nprivate input'
  for (const [first, last] of [[compute, dispatch], [dispatch, compute]]) {
    const receipts = [{ ...script, id: 'tool-1', text: first }, read, { ...script, id: 'tool-3', text: last }]
    for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts)]) {
      assert.match(text, /actual calculation.*tool-1.*tool-3/)
      assert.doesNotMatch(text, /"id":"tool-[13]"|private input|text\(7|tools\.read/)
    }
  }
})

test('a single script example is conditional and cannot replace direct evidence of an effect', () => {
  const receipts = [{ id: 'tool-1', status: 'succeeded', kind: 'computation', tool: 'codemode', text: 'private script' }]
  for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts)]) {
    assert.match(text, /only if this script computes/i)
    assert.match(text, /effects?.*underlying tool/i)
    assert.doesNotMatch(text, /private script/)
  }
})

test('no eligible receipt cannot demonstrate a passed check with a fabricated ID', () => {
  const receipts = [{ id: 'tool-1', status: 'failed' }, { id: 'tool-2', status: 'succeeded', truncated: true }]
  for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts)]) {
    assert.match(text, /"status":"needs_review".*"evidence":\[\]/)
    assert.doesNotMatch(text, /tool-[N12]/)
  }
})

test('the parent distinguishes a verified child calculation from its own script', () => {
  const receipts = [
    { id: 'tool-1', kind: 'computation', status: 'succeeded', text: 'private script' },
    { id: 'tool-2', kind: 'child_result', status: 'succeeded', foreground: true, child: { taskId: 'private', turn: 1 } },
  ]
  const text = completionPrompt({ receipts })
  assert.match(text, /"scope":"completion".*"id":"tool-2"/)
  assert.match(text, /task, turn and worker/)
  assert.match(text, /independently verified child_result/)
  assert.match(text, /parent calculation/i)
  for (const prompt of [text, pluginFormatCorrection(new AgentValidationError('citation'), receipts)]) {
    assert.match(prompt, /if this agent calculated.*one derivation check.*tool-1/i)
  }
  assert.doesNotMatch(text, /A worker report only shows|private/)
})

test('malformed completion replies get the same safe JSON example on correction', () => {
  const result = { id: 'tool-3', kind: 'computation', text: 'private output', status: 'succeeded' }
  const source = { id: 'tool-1', readOnly: true, status: 'succeeded', text: 'private source' }
  const receipts = [result, { ...result, id: 'tool-4', truncated: true }, { ...result, id: 'private-id' }]
  for (const error of [new SyntaxError('private answer'), new AgentValidationError('schema'), new AgentValidationError('check_schema')]) {
    const correction = pluginFormatCorrection(error, receipts)
    const example = correction.match(/\{"status":.*\}/)?.[0]
    assert.ok(example && completionPrompt({ receipts }).includes(example))
    const [check] = JSON.parse(example).checks
    assert.equal(check.scope, 'derivation')
    assert.equal(check.evidence[0].id, 'tool-3')
    assert.match(correction, /never cite computation for completion or admission/i)
    assert.match(pluginFormatCorrection(error, [source, ...receipts]), /never cite computation for completion or admission/i)
    assert.doesNotMatch(correction, /private|tool-4/)
  }
  const pending = { foreground: true, child: { taskId: 'private', turn: 1 } }
  const blocked = pluginFormatCorrection(new SyntaxError(), [pending, result])
  assert.match(blocked, /"status":"needs_review".*"evidence":\[\]/)
  assert.doesNotMatch(blocked, /private|tool-3/)
})

test('only a verified foreground child can document a completed handoff', async t => {
  const directory = await fixture(t)
  for (const name of ['agent_start', 'agent_input', 'agent_status']) {
    for (const [state, status, verified] of [
      ['finished', 'passed', true], ['running', 'not_run', false],
      ['finished', 'not_run', false], ['finished', 'needs_review', false], ['failed', 'passed', false],
    ]) {
      let captured
      const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'child.json')),
        config: { enabled: ['completion'] }, infer: async (_kind, input) => {
          captured = input.receipts[0]
          return { status: 'passed', summary: 'The child returned the result.', checks: [{ requirement: 'Obtain a verified child answer',
            scope: 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: 'sample answer' }] }] }
        } })
      const value = { taskId: '7a05c6c2-574d-41fb-9a3a-d09a185d94b0', turn: 1, state, response: 'sample answer', verification: { status } }
      const [tool] = runtime.observeTools([{ name, execute: async () => ({
        content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { value },
      }) }])
      runtime.beginTurn('Obtain a verified answer from the child.')
      await tool.execute('id', {})
      const outcome = await runtime.finishTurn('sample answer')
      assert.equal(captured.kind === 'child_result', verified, name + ' ' + status)
      assert.equal(captured.learningEligible, false)
      if (verified) {
        assert.equal(captured.admissionOnly, false)
        assert.equal(captured.text.split('sample answer').length, 2)
        assert.equal(outcome.verification.status, 'passed')
      } else {
        assert.equal(captured.admissionOnly, name !== 'agent_status')
        assert.doesNotMatch(captured.text, /sample answer/)
        assert.equal(outcome.verification.status, 'needs_review')
      }
    }
  }
})

const finishedChild = { taskId: '7a05c6c2-574d-41fb-9a3a-d09a185d94b0', turn: 1, state: 'finished',
  verification: { status: 'passed' }, response: 'Child observation' }
const otherChild = { ...finishedChild, taskId: '83aead7e-2f99-422e-8ba1-8ee82b88d002' }
const unverifiedChild = { ...finishedChild, verification: { status: 'needs_review' } }
const runningChild = { ...unverifiedChild, state: 'running', response: '' }
const parentRead = ['agent_mcp_call', { result: 'Parent observation' }]

test('a skipped independent check preserves the review notice for an unresolved foreground handoff', async () => {
  let calls = 0
  const runtime = createAgentPluginRuntime({ store: {}, config: { enabled: ['completion'] }, infer: async () => { calls++ } })
  for (const reason of ['memory_read', 'private_context', 'private_result']) {
    for (const background of [false, true]) {
      runtime.beginTurn('Get a child observation', new Set([reason, 'agent_start']))
      if (reason === 'private_context') runtime.markPrivateData()
      const value = background ? runningChild : unverifiedChild
      const [start] = runtime.observeTools([{ name: 'agent_start', execute: async () => ({
        content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { value },
        details: { privateData: reason === 'private_result' },
      }) }])
      await start.execute('id', { run_in_background: background })
      const { verification } = await runtime.finishTurn('Private parent answer')
      assert.equal(verification.status, background ? 'not_run' : 'needs_review')
      const notice = completionNotice(verification)
      if (background) assert.equal(notice, '')
      else assert.match(notice, /子任务/)
      assert.doesNotMatch(notice, /Private parent|Child observation/)
    }
  }
  assert.equal(calls, 0)
})

async function checkDelegation(calls, citations, scope = 'completion') {
  let input
  const judgment = { status: 'passed', summary: 'Observed.', checks: [{ requirement: 'Obtain the result', scope, status: 'passed',
    evidence: citations.map(([id, quote]) => ({ id: 'tool-' + id, quote })) }] }
  const runtime = createAgentPluginRuntime({ store: {}, config: { enabled: ['completion'] },
    infer: async (_kind, value) => { input = value; return judgment } })
  runtime.beginTurn('Get the observation.')
  for (const [name, value, params = {}] of calls) {
    const [tool] = runtime.observeTools([{ name, annotations: { readOnlyHint: name === 'agent_status' }, execute: async () => {
      if (value instanceof Error) throw value
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { value } }
    } }])
    if (value instanceof Error) await assert.rejects(tool.execute('id', params), value)
    else await tool.execute('id', params)
  }
  const { verification } = await runtime.finishTurn('Observed.')
  return { ...input, judgment, verification }
}

test('only a current verified child result enables a handoff instruction', async () => {
  const runtime = createAgentPluginRuntime({ store: {}, config: { enabled: ['subagents'] }, infer: assert.fail })
  const report = /Relay the finished child result.*once.*template/i
  const selected = new Set(['agent_start', 'agent_input', 'agent_status'])
  const observe = async (name, value, params = {}) => {
    const [tool] = runtime.observeTools([{ name, execute: async () => {
      if (value instanceof Error) throw value
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { value } }
    } }])
    await tool.execute('id', params)
  }
  for (const name of selected) {
    runtime.beginTurn('New work.', new Set([name]))
    assert.match(runtime.taskContext, new RegExp(name))
    assert.doesNotMatch(runtime.taskContext, report)
    await observe(name, finishedChild)
    assert.match(runtime.taskContext, report)
    assert.doesNotMatch(runtime.taskContext, /Child observation/)
    await runtime.finishTurn('Reported.')
    assert.equal(runtime.taskContext, '')
  }
  runtime.beginTurn('New work.', selected)
  await observe('agent_start', runningChild, { run_in_background: true })
  assert.equal(runtime.taskContext, '')
  await observe('agent_status', finishedChild)
  assert.match(runtime.taskContext, report)
  await observe('agent_input', { ...unverifiedChild, turn: 2 })
  assert.doesNotMatch(runtime.taskContext, report)
  await observe('agent_status', finishedChild)
  assert.doesNotMatch(runtime.taskContext, report, 'an older result cannot finish a continuation')
  await assert.rejects(observe('agent_start', Error('No admission')))
  assert.doesNotMatch(runtime.taskContext, report)
  runtime.beginTurn('Get a child observation.', selected)
  await observe('agent_start', unverifiedChild)
  const pending = runtime.taskContext
  assert.match(pending, /same task/i)
  assert.doesNotMatch(pending, /Child observation/)
  await observe('agent_start', otherChild)
  assert.equal(runtime.taskContext, pending)
  await observe('agent_input', { ...finishedChild, turn: 2 })
  assert.match(runtime.taskContext, report)
  runtime.beginTurn('List assignments.', new Set(['agent_list']))
  assert.equal(runtime.taskContext, '')
})

test('a verified second assignment cannot supply a missing foreground result', async () => {
  const result = await checkDelegation([['agent_start', unverifiedChild], ['agent_start', otherChild]], [[2, otherChild.response]])
  assert.equal(result.verification.status, 'needs_review')
  const prompt = completionPrompt(result)
  assert.match(prompt, /lacks a verified child_result/)
  assert.doesNotMatch(prompt, /Compare the final answer with the independently verified child_result/)
})

test('an unverified child status can substantiate its state but never its response', async () => {
  const { receipts, verification } = await checkDelegation([['agent_status', unverifiedChild]], [[1, 'needs_review']])
  assert.equal(verification.status, 'passed')
  assert.doesNotMatch(JSON.stringify(receipts), /Child observation/)
})

for (const [child, notice] of [[unverifiedChild, '子任务的结果仍需核实。'], [finishedChild, '最终答复仍需核实。']]) test(`a parent review notice keeps the answer separate when child verification is ${child.verification.status}`, async () => {
  const review = { status: 'needs_review', summary: 'Internal review details.', checks: [
    { requirement: 'Confirm total=77 in total=<number> format using internal notes.', status: 'needs_review', scope: 'completion', evidence: [] },
  ] }
  const runtime = createAgentPluginRuntime({ store: {}, config: { enabled: ['completion'] }, infer: async () => structuredClone(review) })
  runtime.beginTurn('Get a calculation from a temporary child.')
  const [tool] = runtime.observeTools([{ name: 'agent_start', execute: async () => ({
    content: [{ type: 'text', text: JSON.stringify(child) }], structuredContent: { value: child },
  }) }])
  await tool.execute('id', {})
  const { verification } = await runtime.finishTurn('total=77')
  assert.equal(verification.status, 'needs_review')
  assert.deepEqual(verification.checks, review.checks)
  assert.equal(completionNotice(verification), notice)
})

test('foreground work cannot pass on a parent read or an admission after an unverified child result', async () => {
  for (const tool of ['agent_start', 'agent_input']) {
    const calls = [[tool, runningChild, { run_in_background: false }], ['agent_status', unverifiedChild], parentRead]
    const result = await checkDelegation(calls, [[3, 'Parent observation']])
    assert.equal(result.verification.status, 'needs_review')
    assert.equal(result.verification.reason, 'invalid_evidence')
    assert.throws(() => validateCompletion(result.judgment, result.receipts), error => {
      assert.equal(error.code, 'handoff_required')
      assert.match(pluginFormatCorrection(error, result.receipts), /needs_review/)
      return true
    })
    assert.match(completionPrompt(result), /foreground/)
    assert.equal((await checkDelegation(calls, [[1, 'taskId']], 'admission')).verification.status, 'needs_review')
  }
})

test('a foreground wait accepts only a completion citation for the matching task and turn', async () => {
  const wait = ['agent_start', runningChild]
  for (const status of [otherChild, { ...finishedChild, turn: 2 }]) {
    const result = await checkDelegation([wait, ['agent_status', status]], [[2, status.response]])
    assert.equal(result.verification.status, 'needs_review')
  }
  const calls = [wait, ['agent_status', finishedChild], parentRead]
  assert.equal((await checkDelegation(calls, [[3, 'Parent observation']])).verification.status, 'needs_review')
  assert.equal((await checkDelegation(calls, [[2, finishedChild.response]], 'admission')).verification.status, 'needs_review')
  const result = await checkDelegation(calls, [[2, finishedChild.response]])
  assert.equal(result.verification.status, 'passed')
  assert.equal(result.workKind, 'execution')
})

test('each task needs its latest admitted foreground result even after another task retries', async () => {
  const retry = { ...finishedChild, turn: 2 }
  const calls = [['agent_start', finishedChild], ['agent_start', otherChild], ['agent_input', retry],
    ['agent_input', Error('Rejected before admission')]]
  const cite = id => [id, finishedChild.response]
  for (const ids of [[1, 2], [3], [2]]) {
    assert.equal((await checkDelegation(calls, ids.map(cite))).verification.status, 'needs_review')
  }
  assert.equal((await checkDelegation(calls, [2, 3].map(cite))).verification.status, 'passed')
  calls[0][1] = unverifiedChild
  assert.equal((await checkDelegation(calls, [2, 3].map(cite))).verification.status, 'passed')
})

test('the initial and corrected completion examples cover every latest foreground turn', () => {
  const result = (id, taskId, turn) => ({ id: 'tool-' + id, kind: 'child_result', status: 'succeeded',
    child: { taskId, turn }, foreground: true, text: 'literal receipt excerpt' })
  const receipts = [result(1, 'old-task', 1), result(2, 'another-task', 1), result(3, 'old-task', 2)]
  for (const count of [2, 3, 4, 5]) {
    while (receipts.length <= count) receipts.push(result(receipts.length + 1, 'task-' + receipts.length, 1))
    for (const text of [completionPrompt({ receipts }), pluginFormatCorrection(new SyntaxError(), receipts)]) {
      assert.doesNotMatch(text, /old-task|another-task|tool-1/)
      assert.doesNotMatch(text, /one completion check per handoff/)
      assert.match(text, /related handoffs can share a check/i)
      const example = text.match(/\{"status":.*\}/)?.[0]
      if (count <= 4) {
        assert.equal(validateCompletion(JSON.parse(example), receipts).status, 'passed')
      } else {
        assert.equal(example, undefined)
        assert.match(text, /at most four citations per check/)
        for (const receipt of receipts.slice(1)) assert(text.includes(receipt.id))
      }
    }
  }
})

test('background admissions, steers, status queries and failed starts impose no foreground handoff', async () => {
  for (const call of [['agent_start', runningChild, { run_in_background: true }],
    ['agent_input', runningChild, { run_in_background: true }], ['agent_input', { taskId: runningChild.taskId, turn: 1, state: 'queued' }, { mode: 'steer' }]]) {
    assert.equal((await checkDelegation([call], [[1, 'taskId']], 'admission')).verification.status, 'passed')
  }
  for (const call of [['agent_status', unverifiedChild], ['agent_start', Error('Failed before admission')]]) {
    assert.equal((await checkDelegation([call, parentRead], [[2, 'Parent observation']])).verification.status, 'passed')
  }
})

test('the verifier sees the exact multiline child response once and rejects inconsistent metadata', async t => {
  const directory = await fixture(t)
  const response = 'Result\n"Quoted value" = 7'
  const value = { taskId: '7a05c6c2-574d-41fb-9a3a-d09a185d94b0', turn: 1, state: 'finished', response, verification: { status: 'passed' } }
  for (const matches of [true, false]) {
    let captured
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'child.json')),
      config: { enabled: ['completion'] }, infer: async (_kind, input) => {
        captured = input.receipts[0]
        return { status: 'passed', summary: 'Checked the answer.', checks: [{ requirement: 'Obtain a verified answer',
          scope: 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: response }] }] }
      } })
    const [tool] = runtime.observeTools([{ name: 'agent_start', execute: async () => ({
      content: [{ type: 'text', text: JSON.stringify(matches ? value : { ...value, response: 'unrelated' }) }], structuredContent: { value },
    }) }])
    runtime.beginTurn('Delegate and report the verified answer.')
    await tool.execute('id', {})
    const outcome = await runtime.finishTurn(response)
    assert.equal(captured.kind === 'child_result', matches)
    if (matches) {
      assert.equal(captured.text.split(response).length, 2)
      assert.ok(!captured.text.includes(JSON.stringify(response)))
      assert.equal(captured.text, response)
      assert.equal(captured.child.taskId, value.taskId)
      assert.equal(captured.child.turn, value.turn)
    }
    assert.equal(outcome.verification.status, matches ? 'passed' : 'needs_review')
  }
})

test('a truncated child answer cannot create a completion receipt', async t => {
  const directory = await fixture(t)
  const value = { taskId: '7a05c6c2-574d-41fb-9a3a-d09a185d94b0', turn: 1, state: 'finished',
    response: 'Partial response.', verification: { status: 'passed' } }
  for (const details of [{ truncation: { truncated: true } }, { resultLimitReached: 1 }]) {
    let observed
    const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'child.json')),
      config: { enabled: ['completion'] }, infer: async (_kind, { receipts }) => {
        observed = receipts[0]
        return { status: 'passed', summary: 'Checked.', checks: [{ requirement: 'Obtain the answer',
          scope: 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: value.response }] }] }
      } })
    const [tool] = runtime.observeTools([{ name: 'agent_start', execute: async () => ({
      content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { value }, details,
    }) }])
    runtime.beginTurn('Delegate and report the answer.')
    await tool.execute('id', {})
    const { verification } = await runtime.finishTurn(value.response)
    assert.equal(observed.truncated, true)
    assert.equal(observed.admissionOnly, true)
    assert.equal(verification.status, 'needs_review')
  }
})

test('a child result cannot pass completion by quoting task metadata', async t => {
  const directory = await fixture(t)
  const value = { taskId: '7a05c6c2-574d-41fb-9a3a-d09a185d94b0', turn: 1, state: 'finished',
    response: 'The answer is 23.', verification: { status: 'passed' } }
  const runtime = createAgentPluginRuntime({ store: fixtureExperience(join(directory, 'child.json')),
    config: { enabled: ['completion'] }, infer: async () => ({
      status: 'passed', summary: 'Cited the handle.', checks: [{ requirement: 'Obtain the answer',
        scope: 'completion', status: 'passed', evidence: [{ id: 'tool-1', quote: value.taskId }] }],
    }) })
  const [tool] = runtime.observeTools([{ name: 'agent_status', execute: async () => ({
    content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { value },
  }) }])
  runtime.beginTurn('Report the verified result.')
  await tool.execute('id', {})
  const { verification } = await runtime.finishTurn(value.response)
  assert.equal(verification.status, 'needs_review')
  assert.equal(verification.reason, 'invalid_evidence')
})

test('a split calculation cannot lose its computation in a second check', async () => {
  const receipts = [
    { id: 'tool-1', text: 'private source', status: 'succeeded' },
    { id: 'tool-2', text: 'private computation', kind: 'computation', status: 'succeeded', truncated: true },
    { id: 'tool-3', text: 'private output', kind: 'computation', status: 'succeeded' },
  ]
  const prompt = completionPrompt({ receipts })
  assert.match(prompt, /"id":"tool-3"/)
  assert.doesNotMatch(prompt, /private|tool-2/)
  const result = { status: 'passed', summary: 'Ready', checks: [
    { scope: 'derivation', requirement: 'Compute', status: 'passed', evidence: [{ id: 'tool-3', quote: 'output' }] },
    { scope: 'derivation', requirement: 'Format', status: 'passed', evidence: [{ id: 'tool-1', quote: 'source' }] },
  ] }
  assert.throws(() => validateCompletion(result, receipts), error => {
    const correction = pluginFormatCorrection(error, receipts)
    assert.match(correction, /checks\[1\]/)
    assert.match(correction, /tool-3/)
    assert.doesNotMatch(correction, /private|tool-2/)
    return error.code === 'computation_required'
  })
})

test('a schema keeps the prior Pi payload hook and leaves other APIs and models unchanged', async () => {
  const { responseObject, withResponseSchema } = await import('../src/durable-model.mjs')
  const source = { streamSimple: (model, _context, options) => options.onPayload({ text: { verbosity: 'low' } }, model) }
  const definition = { name: 'fixture', schema: responseObject({ value: { type: 'string' } }) }
  const projected = withResponseSchema(source, 'local/alias', definition)
  const options = { onPayload: async (body, model) => ({ ...body, model: model.id, tools: ['native'] }) }
  const model = { api: 'openai-responses', provider: 'local', id: 'alias' }
  const first = await projected.streamSimple(model, {}, options)
  first.text.format.schema.properties.value.type = 'number'
  assert.equal(definition.schema.properties.value.type, 'string')
  assert.equal((await projected.streamSimple(model, {}, options)).text.format.schema.properties.value.type, 'string')
  for (const [api, id] of [['openai-responses', 'alias'], ['openai-completions', 'alias'], ['anthropic-messages', 'alias'], ['openai-completions', 'other']]) {
    const model = { api, provider: 'local', id }
    const initial = await source.streamSimple(model, {}, options)
    const body = await projected.streamSimple(model, {}, options)
    if (id === 'other' || api === 'anthropic-messages') assert.deepEqual(body, initial)
    else if (api === 'openai-responses') assert.deepEqual(body, { ...initial, text: { ...initial.text, format: { ...definition, type: 'json_schema', strict: true } } })
    else assert.deepEqual(body, { ...initial, response_format: { type: 'json_schema', json_schema: { ...definition, strict: true } } })
  }
})
