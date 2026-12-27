import { test } from 'node:test'
import assert from 'node:assert/strict'
import { durableCapability, openDurableRuntime } from '../src/durable-runtime.mjs'
import { assistant, fixtureModel, offlineRuntime } from './helpers/pi-fixture.mjs'

const model = { provider: fixtureModel.provider, modelId: fixtureModel.id }

async function open(t, models, execute) {
  const read = durableCapability({ name: 'read_status', description: 'Fixture only.',
    parameters: { type: 'object', properties: { key: { type: 'string' } } },
    execute: async () => ({ content: [{ type: 'text', text: execute() }] }),
  }, { callers: ['model'] })
  const runtime = await openDurableRuntime({ ephemeral: true, codeMode: false, models, model, tools: [read] })
  t.after(() => runtime.close())
  return runtime
}

const call = (id, key = 'same') => assistant([{ type: 'toolCall', id: String(id), name: 'read_status', arguments: { key } }], 'toolUse')

test('the provider cannot publish its internal tool selection as an answer or carry it to the next request', async t => {
  const selection = JSON.stringify({ tools: ['read_status'], mcpTools: [], reasoning: 'PRIVATE_SELECTION' })
  const valid = JSON.stringify({ tools: ['listed'], summary: 'owner output' })
  let requests = 0, calls = 0
  const messages = []
  const runtime = await open(t, offlineRuntime(context => {
    messages.push(JSON.stringify(context))
    return assistant(++requests === 1 ? '```json\n' + selection + '\n```' : valid)
  }), () => { calls++; return 'unreachable' })
  await assert.rejects(runtime.prompt('first'), /failed|empty/i)
  assert.equal(calls, 0)
  assert.equal(await runtime.prompt('second'), valid)
  assert.equal(requests, 2)
  assert.doesNotMatch(messages[1], /PRIVATE_SELECTION/)
})

for (const reuse of [false, true]) test(`Durable stops after twenty identical executions with ${reuse ? 'reused' : 'distinct'} call IDs and resets for a new owner`, async t => {
  let requests = 0, calls = 0
  const runtime = await open(t, () => offlineRuntime(() => ++requests <= 21 ? call(reuse ? 'call_1' : requests) : assistant('ok')), () => {
    calls++
    return 'unchanged'
  })
  await assert.rejects(runtime.prompt('first'), /failed|repeated|same/i)
  assert.equal(requests, 20)
  assert.equal(calls, 20)
  assert.equal(await runtime.prompt('second'), 'ok')
  assert.equal(calls, 21)
})

test('Code Mode ignores changing arguments that Pi never executes', async t => {
  let requests = 0
  const models = offlineRuntime(context => {
    if (requests) assert.equal(context.messages.at(-1).isError, false)
    return ++requests <= 21 ? assistant([{ type: 'toolCall', name: 'codemode', id: String(requests),
      arguments: { code: 'text("steady")', metadata: String(requests) } }], 'toolUse') : assistant('done')
  })
  const runtime = await openDurableRuntime({ ephemeral: true, codeMode: true, models, model })
  t.after(() => runtime.close())
  await assert.rejects(runtime.prompt('repeat'), /failed|repeated|same/i)
  assert.equal(requests, 20)
})

test('Pi error diagnostics distinguish changing failures from repeated failures', async t => {
  let requests = 0, calls = 0
  const runtime = await open(t, offlineRuntime(() => ++requests <= 43 ? call(requests) : assistant('done')), () => {
    throw Error(++calls <= 22 ? 'progress ' + calls : 'unchanged')
  })
  await assert.rejects(runtime.prompt('poll'), /failed|repeated|same/i)
  assert.equal(requests, 42)
  assert.equal(calls, 42)
})

test('only one result per Durable task counts toward the repeated call limit', async () => {
  const { createRepeatedToolCallGuard } = await import('../src/alma/turn-guards.mjs')
  const guard = createRepeatedToolCallGuard()
  const finish = taskId => guard({ name: 'read_status', id: 'call_1', arguments: {} }, { output: [] }, taskId)
  for (let taskId = 1; taskId < 20; taskId++) {
    assert.equal(finish(taskId), undefined)
    assert.equal(finish(taskId), undefined)
  }
  assert.equal(finish(20), 'RepeatedToolCallError')
})

test('a tool that observes changing values can continue past the limit', async t => {
  let requests = 0, calls = 0
  const runtime = await open(t, offlineRuntime(() => ++requests <= 22 ? call(requests) : assistant('done')),
    () => 'value ' + (++calls))
  assert.equal(await runtime.prompt('poll'), 'done')
  assert.equal(calls, 22)
})

for (const kind of ['thinking', 'toolcall']) {
  test('Durable interrupts ' + kind + ' repetition during streaming, before dispatch', async t => {
    let calls = 0, readPastStop = false, stopped = false
    const models = offlineRuntime(() => assistant('complete'))
    const original = models.streamSimple
    let count = 0
    models.streamSimple = (model, context, options) => {
      if (++count > 1) return original(model, context, options)
      const repeated = 'ping'.repeat(4500)
      const message = call('b')
      const index = kind === 'thinking' ? 0 : 1
      const partial = assistant([{ type: 'thinking', thinking: kind === 'thinking' ? repeated : '' }, message.content[0]])
      options.signal.addEventListener('abort', () => { stopped = true }, { once: true })
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: kind + '_delta', contentIndex: index, delta: repeated, partial }
          readPastStop = true
          yield { type: 'done', reason: 'toolUse', message }
        },
        result: async () => message,
      }
    }
    const runtime = await open(t, models, () => { calls++; return 'unused' })
    await assert.rejects(runtime.prompt('loop'), /failed|repeated|same/i)
    assert.equal(readPastStop, false)
    assert.equal(stopped, true)
    assert.equal(calls, 0)
    assert.equal(await runtime.prompt('recover'), 'complete')
  })
}

test('only a Pi script timing header is excluded from Alma repeated call detection', async () => {
  const { createRepeatedToolCallGuard } = await import('../src/alma/turn-guards.mjs')
  const guard = createRepeatedToolCallGuard()
  const finished = (i, output, name = 'codemode') => guard({ name, arguments: { code: 'text(1)' }, id: String(i) },
    { output: [{ type: 'text', text: `Script completed\nWall time ${i}.1 seconds\nOutput:\n` }, { type: 'text', text: output }] })
  for (let i = 0; i < 21; i++) assert.equal(finished(i, 'steady', 'read_status'), undefined)
  for (let i = 21; i < 42; i++) assert.equal(finished(i, `Wall time ${i}.0 seconds`), undefined)
  for (let i = 42; i < 61; i++) assert.equal(finished(i, 'steady'), undefined)
  assert.equal(finished(61, 'steady'), 'RepeatedToolCallError')
})
