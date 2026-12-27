import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Type } from 'typebox'
import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsManager } from '@earendil-works/pi-coding-agent'
import { Harness } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { sessionAdapter } from '../src/alma/turn-runner.mjs'
import { assistant, fixtureModel, offlineRuntime } from './helpers/pi-fixture.mjs'

const toolCall = () => assistant([
  { type: 'text', text: 'Draft for the tool turn.' },
  { type: 'toolCall', id: 'inspect', name: 'codemode', arguments: { code: 'text(await tools.agent_mcp_call({}));' } },
], 'toolUse')

async function fixture(t, reply, { afterTurn, toolFailure, retry, onExecute } = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'odk-connector-resident-')))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const controller = new AbortController()
  const state = {
    admission: { owner: {}, ownerAccess: true, mcpAdmitted: true, signal: controller.signal,
      allowedCapabilities: ['agent_mcp_call', 'codemode'], catalogFingerprint: 'a'.repeat(64) },
    controller, calls: 0, executions: 0, events: [], snapshots: [], completions: [],
  }
  const models = offlineRuntime(context => reply(++state.calls, state, context))
  const tool = { name: 'agent_mcp_call', label: 'Inspect source', description: 'Inspect fixture source.',
    parameters: Type.Object({}), execute: async () => {
      state.executions++
      onExecute?.(state)
      if (toolFailure) throw Error('The source outcome is unknown')
      return { content: [{ type: 'text', text: 'Fixture source.' }] }
    } }
  const settingsManager = SettingsManager.inMemory({ retry: retry ?? { enabled: false } })
  const { session } = await createDurableAgentSession({ cwd, durableDirectory: join(cwd, 'durable'), settingsManager,
    modelRuntime: models, model: fixtureModel, customTools: [tool], connectorAdmission: async () => state.admission })
  t.after(() => session.dispose())
  session.subscribe(event => state.events.push(event))
  const adapter = sessionAdapter(session, { beginTurn() {}, afterTurn: async (_text, answer) => {
    state.completions.push(answer)
    assert.deepEqual(state.snapshots, [], 'A connector draft reached an external listener')
    afterTurn?.(state)
    return answer
  } })
  const inputs = new Set()
  const observer = session.runtime.harness.observeCommits({ advance(publication) {
    for (const change of publication.changes) {
      if (change.type === 'submission' && change.value.type === 'input') inputs.add(change.value.id)
    }
  }, end() {} })
  t.after(() => observer.detach())
  return { state, session, inputs, run: () => adapter.prompt('Read the installed source.', text => state.snapshots.push(text)) }
}

for (const answer of ['The connector permission is unavailable.', '需要读取哪一个来源？', 'I have no additional information.']) {
  test('one input preserves a model answer without a tool call: ' + answer, async t => {
    const { state, session, run, inputs } = await fixture(t, () => assistant(answer))
    assert.equal(await run(), answer)
    assert.equal(state.calls, 1)
    assert.equal(state.executions, 0)
    assert.equal(inputs.size, 1)
    assert.deepEqual(state.completions, [answer])
    assert.deepEqual(state.snapshots, [answer])
    assert.deepEqual(state.events.map(event => event.type), ['message_end'])
    const view = await session.runtime.conversation.watch(BACKGROUND_CONTEXT)
    try { assert.doesNotMatch(JSON.stringify(view.value.entries), /odk\.connector-|Host-generated connector execution check/) }
    finally { await view.stop() }
  })
}

for (const toolFailure of [false, true]) {
  test('a connector tool attempt is never replayed and its draft stays private, failure=' + toolFailure, async t => {
    const answer = toolFailure ? 'The source outcome needs review.' : 'The source returned a result.'
    const { state, run, inputs } = await fixture(t, n => n === 1 ? toolCall() : assistant(answer), { toolFailure })
    assert.equal(await run(), answer)
    assert.equal(state.executions, 1)
    assert.equal(state.calls, 2)
    assert.equal(inputs.size, 1)
    assert.deepEqual(state.snapshots, [answer])
    assert.deepEqual(state.events.map(event => event.type), ['message_end'])
    assert.equal(state.events[0].message.content[0].text, answer)
  })
}

for (const change of ['owner', 'catalogFingerprint', 'allowedCapabilities', 'signal', 'missing']) {
  test('a change to ' + change + ' prevents execution and publication', async t => {
    const { state, run } = await fixture(t, (n, current) => {
      if (n !== 1) return assistant('Stale result.')
      if (change === 'missing') current.admission = undefined
      else if (change === 'owner') current.admission.owner = {}
      else if (change === 'catalogFingerprint') current.admission.catalogFingerprint = 'b'.repeat(64)
      else if (change === 'allowedCapabilities') current.admission.allowedCapabilities.pop()
      else current.controller.abort()
      return toolCall()
    })
    await assert.rejects(run())
    assert.equal(state.executions, 0)
    assert.equal(state.calls, 1)
    assert.deepEqual(state.events, [])
    assert.deepEqual(state.completions, [])
    assert.deepEqual(state.snapshots, [])
  })
}

test('admission expires after execution and before the next model request', async t => {
  const { state, run } = await fixture(t, n => n === 1 ? toolCall() : assistant('Stale result.'), {
    onExecute: state => { state.admission.ownerAccess = false },
  })
  await assert.rejects(run())
  assert.equal(state.calls, 1)
  assert.equal(state.executions, 1)
  assert.deepEqual(state.events, [])
  assert.deepEqual(state.snapshots, [])
})

test('a selected connector with no initial owner binding cannot start the model', async t => {
  const { state, run } = await fixture(t, () => assistant('Unbound.'))
  state.admission = undefined
  await assert.rejects(run(), /admission/i)
  assert.equal(state.calls, 0)
  assert.deepEqual(state.snapshots, [])
})

test('a catalog change during the nested tool checkpoint prevents connector dispatch', async t => {
  const { state, session, run } = await fixture(t, n => n === 1 ? toolCall() : assistant('Stale result.'))
  let checkpoint = false
  const observer = session.runtime.harness.observeCommits({ advance(publication) {
    for (const change of publication.changes) {
      if (change.type !== 'task' || change.value.input?.call?.name !== 'agent_mcp_call'
        || change.value.state.checkpoint?.phase !== 'execute') continue
      checkpoint = true
      state.admission.catalogFingerprint = 'b'.repeat(64)
    }
  }, end() {} })
  t.after(() => observer.detach())
  await assert.rejects(run())
  assert.equal(checkpoint, true)
  assert.equal(state.executions, 0)
  assert.equal(state.calls, 1)
  assert.deepEqual(state.snapshots, [])
})

test('the final model answer cannot reach listeners after a catalog change', async t => {
  const { state, run } = await fixture(t, (_n, state) => {
    state.admission.catalogFingerprint = 'b'.repeat(64)
    return assistant('Stale final answer.')
  })
  await assert.rejects(run(), /admission/i)
  assert.deepEqual(state.events, [])
  assert.deepEqual(state.snapshots, [])
})

test('the adapter checks admission after completion and before publication', async t => {
  const { state, run, session } = await fixture(t, () => assistant('Current result.'), {
    afterTurn: state => { state.admission.owner = {} },
  })
  await assert.rejects(run(), /admission/i)
  assert.deepEqual(state.completions, ['Current result.'])
  assert.deepEqual(state.snapshots, [])
  await assert.rejects(session.validateConnectorPublication(), /admission/i)
})

test('native model retries use Pi settings without repeating a completed tool', async t => {
  const opened = t.mock.method(Harness, 'open')
  const retry = { enabled: true, maxRetries: 1, baseDelayMs: 1, maxAgentDelayMs: 100 }
  const { state, session, run } = await fixture(t, n => n === 1 ? toolCall()
    : n === 2 ? { ...assistant('', 'error'), errorMessage: '503 Service Unavailable' } : assistant('Recovered.'), { retry })
  assert.deepEqual(opened.mock.calls[0].arguments[1].settings.retry, retry)
  assert.equal(await run(), 'Recovered.')
  assert.equal(state.executions, 1)
  assert.equal(state.calls, 3)
  assert.deepEqual(state.snapshots, ['Recovered.'])
  assert.equal(session.getThinkingLevel(), (await session.runtime.conversation.agent(BACKGROUND_CONTEXT)).thinkingLevel)
})

test('a private request without a settings manager keeps one generation attempt', async t => {
  const opened = t.mock.method(Harness, 'open')
  let calls = 0
  const { session } = await createDurableAgentSession({ cwd: tmpdir(), ephemeral: true, model: fixtureModel,
    modelRuntime: offlineRuntime(() => { calls++; return { ...assistant('', 'error'), errorMessage: '503 Service Unavailable' } }) })
  t.after(() => session.dispose())
  assert.equal(opened.mock.calls[0].arguments[1].settings.retry.enabled, false)
  await assert.rejects(session.prompt('Private request.'))
  assert.equal(calls, 1)
})
