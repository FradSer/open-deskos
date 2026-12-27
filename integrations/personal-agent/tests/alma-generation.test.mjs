import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GenerationRegistry } from '../src/alma/generation-registry.mjs'

test('Alma ClaimIdle protects preparation, not only the model call', () => {
  const registry = new GenerationRegistry()
  assert.equal(registry.claimIdle('', 'request'), false)
  assert.equal(registry.claimIdle('A', ''), false)
  assert.equal(registry.claimIdle('A', 'one'), true)
  assert.equal(registry.busy('A'), true)
  assert.equal(registry.current('A'), undefined)
  assert.equal(registry.claimIdle('A', 'two'), false)
  assert.equal(registry.claimIdle('B', 'one'), false)
  assert.equal(registry.own('B', 'one', 'turn'), undefined)
  assert.equal(registry.release('two'), false)
  assert.equal(registry.claimIdle('B', 'two'), true)
  assert.equal(registry.own('A', 'two', 'turn'), undefined)
  assert.equal(registry.release('one'), true)
  assert.equal(registry.release('one'), false)
  assert.equal(registry.busy('A'), false)
  assert.equal(registry.busy('B'), true)
})

test('Alma EndGoTurn only ends the generation that owns the thread', () => {
  const registry = new GenerationRegistry()
  registry.claimIdle('A', 'one')
  const first = registry.own('A', 'one', 'old')
  assert.equal(first.gid, 2 ** 40 + 1)
  assert.equal(registry.current('A'), first)
  assert.equal(registry.isCurrent(first), true)
  assert.equal(registry.isCurrent({ ...first }), false)
  assert.equal(registry.release('one'), false)
  assert.equal(registry.claimIdle('A', 'two'), false)
  assert.equal(registry.end('A', 'old'), true)
  assert.equal(registry.claimIdle('A', 'two'), true)
  const second = registry.own('A', 'two', 'new')
  assert.equal(second.gid, first.gid + 1)
  assert.equal(registry.isCurrent(first), false)
  assert.equal(registry.end('A', 'old'), false)
  assert.equal(registry.isCurrent(second), true)
  assert.equal(registry.end('A', 'new', first.gid), false)
  assert.equal(registry.end('A', 'new', second.gid), true)
  assert.equal(registry.busy('A'), false)
})

import { sessionAdapter } from '../src/agent.mjs'
import { assistant } from './helpers/pi-fixture.mjs'

test('explicit Stop belongs to one active owner claim and ends before cleanup', async () => {
  const preparing = Promise.withResolvers(), cleanup = Promise.withResolvers()
  const ready = Promise.withResolvers(), release = Promise.withResolvers()
  let current, aborts = 0, stops = 0, listener
  const adapter = sessionAdapter({
    subscribe(cb) { listener = cb; return () => {} },
    async abort() { aborts++ },
    async prompt() { listener({ type: 'message_end', message: assistant('complete') }) },
  }, {
    stopThreadSubagents() { stops++ },
    async prepareTurn(text, signal) {
      current = text
      if (text === 'preparing') { ready.resolve(signal); await preparing.promise }
    },
    async beginTurn(text) {
      if (!text && current === 'finished') { cleanup.resolve(); await release.promise }
    },
  })
  const run = id => adapter.prompt(id, undefined, undefined, { id })
  const first = assert.rejects(run('preparing'), { name: 'AbortError' })
  const active = await ready.promise
  assert.equal(adapter.stopTurn('other'), false)
  assert.equal(adapter.stopTurn('preparing'), true)
  assert.equal(adapter.stopTurn('preparing'), false)
  assert.equal(active.aborted, true)
  await assert.rejects(run('early'), /progress/)
  preparing.resolve()
  await first
  const next = run('finished')
  await cleanup.promise
  assert.equal(adapter.stopTurn('preparing'), false)
  assert.equal(adapter.stopTurn('finished'), false)
  release.resolve()
  assert.equal(await next, 'complete')
  const last = assert.rejects(run('shutdown'), { name: 'AbortError' })
  await adapter.abort()
  await last
  assert.equal(stops, 1)
  assert.equal(aborts, 2)
})

test('stale adapters cannot stop or dispose the current generation', async () => {
  const started = Promise.withResolvers(), done = Promise.withResolvers()
  let listener, aborts = 0, disposals = 0
  const session = {
    subscribe(cb) { listener = cb; return () => {} },
    async prompt() {
      started.resolve()
      await done.promise
      listener({ type: 'message_end', message: assistant('new owner') })
    },
    async abort() { aborts++ },
    async dispose() { disposals++ },
  }
  const stale = sessionAdapter(session), active = sessionAdapter(session)
  const request = active.prompt('second')
  await started.promise
  await stale.abort()
  await stale.close()
  done.resolve()
  assert.equal(await request, 'new owner')
  assert.equal(aborts, 0)
  assert.equal(disposals, 0)
  await stale.close()
  await assert.rejects(stale.prompt('expired'), /closed/)
  await active.close()
  await active.close()
  assert.equal(disposals, 1)
})

test('do not release the owner while asynchronous turn cleanup is still running', async () => {
  const cleaning = Promise.withResolvers(), done = Promise.withResolvers()
  let prepared = 0, listener
  const adapter = sessionAdapter({
    isStreaming: false, subscribe(cb) { listener = cb; return () => {} },
    async prompt() { listener({ type: 'message_end', message: assistant('reply') }) },
  }, {
    async prepareTurn() { prepared++; return {} },
    async beginTurn(text) { if (!text) { cleaning.resolve(); await done.promise } },
  })
  const first = adapter.prompt('first')
  await cleaning.promise
  const next = adapter.prompt('second')
  done.resolve()
  assert.equal(await first, 'reply')
  await assert.rejects(next, /already in progress/)
  assert.equal(prepared, 1)
  assert.equal(await adapter.prompt('third'), 'reply')
})

test('aborting a generation discards late deltas before the provider returns', async () => {
  const started = Promise.withResolvers(), done = Promise.withResolvers()
  let listener, aborts = 0
  const seen = []
  const adapter = sessionAdapter({
    subscribe(cb) { listener = cb; return () => {} },
    async prompt() { started.resolve(); await done.promise },
    async abort() { aborts++ },
  })
  const prompt = adapter.prompt('first', value => seen.push(value))
  await started.promise
  const partial = value => listener({ type: 'message_update', message: assistant(value), assistantMessageEvent: { type: 'text_delta' } })
  partial('early')
  await adapter.abort()
  await adapter.abort()
  partial('late')
  done.resolve()
  await assert.rejects(prompt, { name: 'AbortError' })
  assert.deepEqual(seen, ['early'])
  assert.equal(aborts, 1)
})

test('Retake moves the generation once and the initial stop ends the final attempt', () => {
  const registry = new GenerationRegistry()
  registry.claimIdle('A', 'request')
  const first = registry.own('A', 'request', 'first')
  const second = registry.retake('A', 'first', 'second')
  assert.equal(second.gid, first.gid)
  assert.equal(registry.retake('A', 'first', 'third'), undefined)
  assert.equal(registry.isCurrent(first), false)
  assert.equal(registry.isCurrent(second), true)
  const third = registry.retake('A', 'second', 'third')
  assert.equal(third.gid, first.gid)
  assert.equal(registry.end('A', 'first', first.gid), true)
  assert.equal(registry.current('A'), undefined)
  registry.claimIdle('A', 'request2')
  registry.own('A', 'request2', 'third')
  assert.equal(registry.end('A', 'first'), false)
})

test('a single generation stays locked through publication without a correction hook', async () => {
  let listener
  const calls = [], stale = [], snapshots = []
  const session = {
    subscribe(cb) { listener = cb; return () => { stale.push(cb) } },
    async prompt(_text, { requestId }) {
      calls.push(requestId)
      stale[0]?.({ type: 'message_end', message: assistant('late') })
      listener({ type: 'message_end', message: assistant('result ' + calls.length) })
    },
  }
  const adapter = sessionAdapter(session, {
    beginTurn() {},
    async afterTurn(...args) {
      assert.equal(args.length, 3)
      await assert.rejects(sessionAdapter(session).prompt('unrelated'), /already in progress/)
      return args[1]
    },
  })
  assert.equal(await adapter.prompt('request', value => snapshots.push(value)), 'result 1')
  assert.equal(calls.length, 1)
  stale[0]({ type: 'message_end', message: assistant('late') })
  assert.deepEqual(snapshots, ['result 1'])
})
