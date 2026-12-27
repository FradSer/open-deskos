import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ProactiveWatch, defaultProactiveConfig } from '../src/recommendations/index.mjs'
import { taskRequest } from '../src/task-client.mjs'
import { createRemoteAgentReader } from '../src/remote-pi-reader.mjs'
import { nodeExecutable } from './helpers/node-executable.mjs'
import { suggestForOwner } from './helpers/owner-generation.mjs'

test('a host-resolved project alias preserves canonical watch and decision identities', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'odk-scope-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = join(dir, 'alias'), resolved = join(dir, 'actual')
  const program = join(dir, 'gateway')
  const session = cwd => ({ sessionId: randomUUID(), cwd, agent: 'pi', state: 'waiting', isAlive: true,
    nativeTurnId: randomUUID(), capabilities: { respond: true }, requests: [{ kind: 'confirm', requestId: randomUUID() }] })
  const sessions = [session(resolved), session(join(resolved, 'desk')), session(resolved + '-other')]
  const lastTurnId = randomUUID()
  await writeFile(program, `#!/usr/bin/env node
const request = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
const sessions = ${JSON.stringify(sessions)}
const session = sessions.find(row => row.sessionId === request.sessionId)
const resolvedProject = request.project === ${JSON.stringify(project)} ? ${JSON.stringify(resolved)} : request.project
console.log(JSON.stringify({ version: 1, requestId: request.requestId, ok: true, resolvedProject,
  ...(request.command === 'list' ? { sessions } : { session: { ...session, nativeTurnId: null, state: 'idle',
    lastTurnId: '${lastTurnId}', lastTurnOutcome: 'finished', updatedAt: Date.now() } }) }))
`, { mode: 0o700 })
  const target = { id: 'mac', endpointKind: 'agent_gateway', executable: await nodeExecutable(t, program), roots: [project] }
  const page = await taskRequest(target, { command: 'list', project })
  assert.deepEqual(page.tasks.map(row => row.taskId), sessions.slice(0, 2).map(row => row.sessionId))
  assert.equal(page.omittedSessions, 1)
  assert.equal(page.incomplete, true)
  const scope = { target: target.id, project }
  const rule = { id: 'build', delivery: 'immediate', urgent: false, goal: 'Review completed work.', coding: scope }
  const watch = new ProactiveWatch({
    config: { ...defaultProactiveConfig(), rules: [rule] },
    codingList: async () => (await taskRequest(target, { command: 'list', project })).tasks,
    codingStatus: async identity => (await taskRequest(target, { ...identity, command: 'status' })).task,
    publish() {},
  })
  t.after(() => watch.close())
  const identities = await watch.codingIdentities(rule)
  assert.deepEqual(identities.map(row => row.project), [resolved, join(resolved, 'desk')])
  const reader = await createRemoteAgentReader({ env: {}, link: {}, targets: [target], backfill: async () => null })
  t.after(() => reader.close())
  const decisions = await reader.readDecisions()
  assert.deepEqual(decisions.map(row => row.sessionId), sessions.slice(0, 2).map(row => row.sessionId))
  for (const { sessionId: taskId, cwd } of sessions) {
    const identity = { ...scope, taskId }
    const single = { ...rule, coding: identity }
    watch.seenTurns.set(rule.id + ':' + taskId, { working: true })
    const result = await watch.codingEvidence(single, identity)
    assert.equal(Boolean(result), cwd === resolved)
  }
})

test('project watches keep Windows children and respect remote POSIX separators', async t => {
  for (const [project, child, unrelated] of [
    ['C:\\Work', 'C:\\Work\\agent', 'C:\\Work-old\\agent'],
    ['C:\\', 'C:\\Work', 'D:\\Work'],
    ['\\\\desk\\share\\', '\\\\desk\\share\\app', '\\\\desk\\share-other\\app'],
    ['/work', '/work/agent', '/work\\agent'],
  ]) {
    const scope = { target: 'mac', project }
    const tasks = [project, child, unrelated].map(project => ({ project, taskId: randomUUID() }))
    const rule = { id: 'build', delivery: 'immediate', urgent: false, goal: 'Review the latest build.', coding: scope }
    const watch = new ProactiveWatch({
      config: { ...defaultProactiveConfig(), rules: [rule] },
      codingList: async () => tasks, publish() {},
    })
    t.after(() => watch.close())
    assert.deepEqual((await watch.codingIdentities(rule)).map(row => row.project), [project, child])
  }
})

test('gateway observations announce only a newly finished turn of the subscribed session', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'odk-proactive-gateway-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const snapshot = join(dir, 'snapshot.json'), program = join(dir, 'gateway')
  await writeFile(program, `#!/usr/bin/env node
const { readFileSync } = require('node:fs')
const request = JSON.parse(readFileSync(0, 'utf8'))
const session = JSON.parse(readFileSync(${JSON.stringify(snapshot)}, 'utf8'))
console.log(JSON.stringify({ version: 1, requestId: request.requestId, ok: true, session }))
`, { mode: 0o700 })
  const target = { id: 'mac', endpointKind: 'agent_gateway', executable: await nodeExecutable(t, program) }
  const coding = { target: target.id, taskId: randomUUID(), project: dir }
  const now = Date.parse('2026-12-12T11:00:00Z')
  const session = { sessionId: coding.taskId, cwd: dir, state: 'idle', isAlive: true, agent: 'pi',
    lifecycle: 'live', activity: 'Assistant response', updatedAt: now, nativeTurnId: null,
    lastTurnId: randomUUID(), lastTurnOutcome: 'finished' }
  let observed, calls = 0
  const watch = new ProactiveWatch({
    config: { ...defaultProactiveConfig(), rules: [{ id: 'build', delivery: 'immediate', urgent: false,
      goal: 'Review the completed work.', coding }] }, now: () => now,
    codingStatus: async (identity, signal) => {
      observed = (await taskRequest(target, { ...identity, command: 'status' }, signal)).task
      return observed
    },
    generate(input) { calls++; return suggestForOwner(input) }, publish() {},
  })
  t.after(() => watch.close())
  const poll = async changes => {
    Object.assign(session, changes)
    await writeFile(snapshot, JSON.stringify(session))
    await watch.tick()
  }
  await poll({})
  assert.equal(calls, 0, 'a cold scan cannot establish completion')
  await poll({ state: 'running', nativeTurnId: randomUUID(), activity: 'idle' })
  assert.equal(observed.response, 'idle')
  assert.equal(observed.activity, 'working')
  await poll({ state: 'waiting' })
  assert.equal(observed.activity, 'working')
  await poll({ state: 'idle', nativeTurnId: null })
  assert.equal(calls, 0, 'the gateway still reports the old terminal turn')
  for (const outcome of ['failed', 'cancelled', 'interrupted']) {
    await poll({ state: 'running', nativeTurnId: randomUUID() })
    await poll({ state: outcome === 'failed' ? 'error' : 'idle', nativeTurnId: null, lastTurnOutcome: outcome, lastTurnId: randomUUID() })
    assert.equal(calls, 0, outcome)
  }
  await poll({ cwd: join(dir, 'other'), state: 'idle', lastTurnOutcome: 'finished', lastTurnId: randomUUID() })
  assert.equal(calls, 0)
  const lastTurnId = randomUUID()
  await poll({ cwd: dir, state: 'running', nativeTurnId: lastTurnId })
  await poll({ state: 'idle', currentTurnId: lastTurnId })
  assert.equal(calls, 0, 'an outstanding admission cannot establish completion')
  await poll({ currentTurnId: null, nativeTurnId: null, lastTurnId, activity: 'working' })
  assert.equal(observed.response, 'working')
  assert.equal(observed.activity, 'idle')
  assert.equal(calls, 1)
  const [proposal] = watch.list()
  assert.equal(proposal.action, null)
  assert.deepEqual(proposal.evidence.map(row => row.value), ['finished', 'not_run'])
  assert.ok(proposal.evidence.every(row => row.readingId === `pi-tasks:mac:${coding.taskId}:${lastTurnId}`))
  await poll({})
  assert.equal(calls, 1)
  assert.deepEqual(watch.list().map(p => p.id), [proposal.id])
  await poll({ lastTurnId: randomUUID() })
  assert.equal(calls, 2, 'a newer turn can finish between polls')
})
