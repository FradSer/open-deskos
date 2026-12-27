import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ProactiveWatch, validScheduleState } from '../src/recommendations/index.mjs'
import { defaultProactiveConfig } from '../src/recommendations/index.mjs'
import { proposalStateStore } from '../src/recommendations/index.mjs'
import { createConfiguredScheduleConflict, validatePrivateRecommendationConfig } from '../src/recommendations/index.mjs'
import { createGmailTools } from '../../gmail/src/index.mjs'
import { createProposalTools } from '../src/proactive-tools.mjs'

const now = Date.parse('2026-11-06T09:00:00Z')
const time = hours => new Date(now + hours * 3600000).toISOString()
const organizer = 'host@example.com'
const gmailAccount = 'owner@example.com'
const source = 'calendar.work'
const accountKey = createHash('sha256').update(JSON.stringify(['gmail-account', gmailAccount])).digest('hex')
const request = {
  messageId: 'aabb12', uid: 'meeting', organizer, sequence: 1, method: 'REQUEST',
  startsAt: time(2), endsAt: time(3), receivedAt: time(0),
}
const original = { uid: 'meeting', organizer, sequence: 0, startsAt: time(1), endsAt: time(2), busy: true }
const busy = { uid: 'other', organizer, sequence: 0, startsAt: time(2.5), endsAt: time(3.5), busy: true }

function fixture(t, clock = () => now) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'odk-calendar-proposal-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = proposalStateStore(join(directory, 'state.json'))
  const config = { version: 1, sources: [], scheduleConflict: { gmailAccount, calendarReadingId: source, timeZone: 'UTC' } }
  const cursors = []
  const f = {
    page: { cursor: 'checkpoint', complete: true, untrusted: true, events: [request] },
    events: [original, busy], connected: true, reads: 0, cursors, requests: [], owner: defaultProactiveConfig(),
    choose: ({ topics }) => ({ suggestions: topics.map(topic => ({
      topicId: topic.id, key: 'check', advice: 'Untrusted generated reminder', nextStep: 'Review the conflict',
      evidenceIds: [topic.evidence[0].id],
    })) }),
    boot(selection = config) {
      const catalog = { package: async () => ({
        revision: 'a'.repeat(64), snapshot: { schemaVersion: 1, kind: 'mcp', id: 'gmail', name: 'Gmail',
          policy: { privateData: true, ownerOnly: true }, transport: { type: 'stdio', command: process.execPath, args: [] } },
      }) }
      const tools = createGmailTools({ scheduleChanges({ expectedAccountKey, cursor }) {
        cursors.push(cursor)
        if (!f.connected || expectedAccountKey !== accountKey) throw Error('Wrong account')
        return f.page
      } })
      const scheduleConflict = createConfiguredScheduleConflict({ config: selection, catalog, openSession: async () => ({
        tools: async () => tools,
        call: async (name, args) => {
          assert.equal(name, 'gmail_schedule_changes')
          return tools.find(tool => tool.name === name).execute(undefined, args)
        },
        close: async () => {},
      }) })
      const watch = new ProactiveWatch({ config: f.owner, scheduleConflict, now: clock, canExecute: () => true,
        read: async id => {
          if (id === 'ordinary') return { id, state: 'live', value: { count: 1, asOf: time(0) } }
          assert.equal(id, source)
          f.reads++
          return { id, kind: 'service', state: 'live', value: { asOf: new Date(clock()).toISOString(),
            coverageStart: time(-1), coverageEnd: time(8), events: f.events } }
        },
        generate: async input => { f.requests.push(input); return f.choose(input) },
        execute: () => assert.fail('No action execution'),
        publish: value => { f.frame = value }, loadState: store.load, saveState: store.save,
      })
      t.after(() => watch.close())
      return watch
    },
  }
  return f
}

test('an authorized change produces one source-bound read-only conversation proposal across polling and restart', async t => {
  const f = fixture(t)
  const watch = f.boot()
  await watch.tick()
  const [card] = f.frame.proposals
  assert.equal(f.requests.length, 1)
  const [input] = f.requests
  assert.deepEqual(input.recent, [])
  assert.equal(input.topics[0].intentPreview, true)
  assert.equal(input.topics[0].evidence[0].readingId, 'private.schedule')
  assert.equal(input.topics[0].evidence[0].value, true)
  for (const secret of [source, request.messageId, organizer, gmailAccount, request.startsAt, busy.startsAt, accountKey])
    assert.equal(JSON.stringify(input).includes(secret), false)
  assert.doesNotMatch(JSON.stringify(card), /Untrusted generated reminder|Review the conflict/)
  assert.equal(f.frame.popup, false)
  assert.equal(card.action, null)
  assert.deepEqual(card.evidence.map(({ value }) => value), [busy.startsAt, busy.endsAt])
  await assert.rejects(watch.respond(card.id, 'accept'), /unavailable/)
  assert.equal(card.offered, true)
  assert.deepEqual(card.sources, [{ kind: 'gmail', label: 'Gmail', messageId: 'aabb12' },
    { kind: 'calendar', label: 'Calendar', readingId: source }])
  const tools = createProposalTools(() => watch, () => 'ignore')
  const result = await tools.find(tool => tool.name === 'personal_agent_proposals').execute('list', {})
  assert.deepEqual(result.structuredContent, { configured: true, proposals: [] })
  assert.doesNotMatch(JSON.stringify(result), /改约|Gmail|aabb12|calendar.work/)
  const respond = tools.find(tool => tool.name === 'personal_agent_proposal_respond')
  await assert.rejects(respond.execute('respond', { id: card.id, decision: 'ignore' }), /conversation list/)
  await watch.tick()
  assert.deepEqual(f.frame.proposals.map(p => p.id), [card.id])
  assert.equal(f.requests.length, 1)
  await watch.respond(card.id, 'ignore')
  await watch.close()

  const restarted = f.boot()
  await restarted.tick()
  assert.equal(f.frame.proposals.filter(p => p.status === 'pending').length, 0)
  assert.deepEqual(f.frame.proposals.map(p => p.id), [card.id])
  assert.deepEqual(f.cursors, [undefined, 'checkpoint', 'checkpoint'])

  f.page.events = [{ ...request, messageId: 'bbcc12', sequence: 2, startsAt: time(2.25) }]
  await restarted.tick()
  assert.equal(f.frame.proposals.length, 1)
  assert.notEqual(f.frame.proposals[0].id, card.id, 'obsolete feedback cannot apply to the new slot')
  await assert.rejects(restarted.respond(card.id, 'ignore'), /no longer pending/)
  assert.equal(f.frame.proposals[0].status, 'pending')
  assert.equal(f.frame.proposals[0].sources[0].messageId, 'bbcc12')
})

for (const selected of [true, false]) test(`the conflict decision (${selected}) survives restart until a slot changes`, async t => {
  const f = fixture(t)
  const select = f.choose
  if (!selected) f.choose = () => ({ suggestions: [] })
  const watch = f.boot()
  await watch.tick()
  const ids = f.frame.proposals.map(p => p.id)
  assert.equal(ids.length, Number(selected))
  const state = structuredClone(watch.scheduleState)
  await watch.close()
  f.choose = select
  const restarted = f.boot()
  await restarted.tick()
  assert.equal(f.requests.length, 1)
  assert.equal(f.reads, 2)
  assert.deepEqual(f.cursors, [undefined, 'checkpoint'])
  assert.deepEqual(f.frame.proposals.map(p => p.id), ids)
  assert.equal(f.frame.popup, false)
  const [[key, decision]] = state.decisions
  assert.match(key, /^[0-9a-f]{64}$/)
  assert.equal(decision, selected)
  assert.equal(validScheduleState(state), true)
  for (const decisions of [[[key, 1]], [['bad', true]], [[key, false, 'extra']], [[key, true], [key, false]]])
    assert.equal(validScheduleState({ ...state, decisions }), false)
  f.events = [original, { ...busy, startsAt: time(2.25) }]
  await restarted.tick()
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.frame.proposals[0].evidence.map(e => e.value), [time(2.25), busy.endsAt])
})

test('an empty conflict selection remains silent across unchanged reads', async t => {
  const f = fixture(t)
  f.choose = () => ({ suggestions: [] })
  const watch = f.boot()
  await watch.tick()
  await watch.tick()
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.frame.proposals, [])
  assert.equal(f.frame.error, undefined)
})

function singleRequestFixture(t) {
  const f = fixture(t)
  f.owner.maxGenerationCalls = 1
  f.owner.rules.push({ id: 'ordinary', goal: 'Review notes.', delivery: 'immediate', urgent: false,
    observations: [{ readingId: 'ordinary', fields: ['count'] }],
    actions: [{ id: 'save', label: 'Save note', tool: 'memory_update', params: { category: 'note', value: 'Review notes.' } }] })
  return f
}

test('a private schedule check and ordinary topics share the request budget', async t => {
  const f = singleRequestFixture(t)
  f.choose = () => ({ suggestions: [] })
  const watch = f.boot()
  await watch.tick()
  assert.equal(f.requests.length, 1)
  await watch.tick()
  assert.deepEqual(f.requests.map(request => request.topics.map(topic => topic.evidence[0].readingId)), [['private.schedule'], ['ordinary']])
})

test('a queued topic that loses evidence cannot block a later conflict check', async t => {
  const f = singleRequestFixture(t)
  f.choose = () => { throw Error('provider offline') }
  const watch = f.boot()
  await watch.tick()
  const read = watch.read
  watch.read = id => id === 'ordinary' ? null : read(id)
  f.choose = () => ({ suggestions: [] })
  await watch.tick()
  await watch.tick()
  assert.deepEqual(f.requests.map(request => request.topics[0].evidence[0].readingId), ['private.schedule', 'private.schedule'])
  assert.equal(f.frame.error, undefined)
})

test('an unavailable conflict selector cannot fabricate a reminder or leak provider errors', async t => {
  const f = fixture(t)
  const select = f.choose
  f.choose = () => { throw Error('private failure') }
  const watch = f.boot()
  await watch.tick()
  assert.deepEqual(f.frame.proposals, [])
  assert.ok(f.frame.error)
  assert.doesNotMatch(f.frame.error, /private failure/)
  f.choose = select
  await watch.tick()
  assert.equal(f.frame.proposals.length, 1)
  assert.equal(f.frame.error, undefined)
})

test('an invalidated calendar discards a late conflict decision', async t => {
  const f = fixture(t)
  const select = f.choose
  const watch = f.boot()
  f.choose = input => {
    assert.equal(watch.push([source]), true)
    return select(input)
  }
  await watch.tick()
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.frame.proposals, [])
})

test('a partial history page cannot publish an invite that a later page cancels', async t => {
  const f = fixture(t)
  f.page.complete = false
  const watch = f.boot()
  await watch.tick()
  assert.equal(f.reads, 0)
  assert.deepEqual(f.frame.proposals, [])
  const { uid, organizer, receivedAt } = request
  f.page = { ...f.page, complete: true, events: [{ messageId: 'ccdd12', uid, organizer, receivedAt, method: 'CANCEL', sequence: 2 }] }
  await watch.tick()
  assert.deepEqual(f.cursors, [undefined, 'checkpoint'])
  assert.deepEqual(f.frame.proposals, [])
})

test('a prior Gmail request proves the move if the calendar has already applied the new slot', async t => {
  const f = fixture(t)
  f.events = [{ ...original, sequence: 1, startsAt: request.startsAt, endsAt: request.endsAt }, busy]
  f.page.events = [request, { ...request, messageId: 'aa0012', sequence: 0, startsAt: original.startsAt, endsAt: original.endsAt }]
  await f.boot().tick()
  assert.equal(f.frame.proposals.length, 1)
  assert.equal(f.frame.proposals[0].sources[0].messageId, request.messageId)
})

test('no grant, a changed account, or invalidated calendar cannot publish a prior card', async t => {
  const f = fixture(t)
  await f.boot({ version: 1, sources: [] }).tick()
  assert.equal(f.cursors.length, 0)
  assert.equal(f.reads, 0)
  assert.throws(() => validatePrivateRecommendationConfig({ version: 1, sources: [], scheduleConflict: { gmailAccount } }), /invalid/)
  const watch = f.boot()
  await watch.tick()
  assert.equal(f.frame.proposals.length, 1)
  assert.equal(watch.push([source]), true)
  assert.deepEqual(f.frame.proposals, [])
  f.connected = false
  await watch.tick()
  assert.equal(f.reads, 1)
  assert.deepEqual(f.frame.proposals, [])
})

test('deadlines recheck snoozed cards and expire them before a heartbeat', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const f = fixture(t, Date.now)
  const moved = { ...request, startsAt: time(2 / 60), endsAt: time(0.5) }
  f.page.events = [moved]
  f.events = [{ ...original, startsAt: time(-0.5), endsAt: time(0) },
    { ...busy, startsAt: time(1 / 60), endsAt: time(0.25) }]
  const watch = f.boot()
  watch.start()
  await watch.inflight
  const [card] = f.frame.proposals
  assert.equal(card.offered, true)
  await watch.respond(card.id, 'snooze')
  assert.equal(f.frame.proposals[0].offered, false)
  t.mock.timers.tick(60000)
  await watch.inflight
  assert.equal(f.reads, 2)
  assert.equal(f.cursors.length, 1)
  assert.equal(f.frame.proposals[0].offered, true)
  t.mock.timers.tick(60000)
  await watch.inflight
  assert.equal(f.frame.proposals[0].status, 'expired')
  assert.equal(f.cursors.length, 1)
})

test('a wall clock jump expires the visible card on the next bounded timer without a source read', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  let suspendedMs = 0
  const f = fixture(t, () => Date.now() + suspendedMs)
  f.page.events = [{ ...request, startsAt: time(2 / 60), endsAt: time(0.5) }]
  f.events = [original, { ...busy, startsAt: time(1 / 60), endsAt: time(0.25) }]
  const watch = f.boot()
  watch.start()
  await watch.inflight
  assert.equal(f.frame.proposals[0].offered, true)

  t.mock.timers.tick(1000)
  assert.equal(f.frame.proposals[0].status, 'pending')
  assert.equal(f.reads, 1)
  assert.equal(f.cursors.length, 1)

  suspendedMs = 120000
  t.mock.timers.tick(1000)
  await watch.inflight
  assert.equal(f.frame.proposals.some(p => p.status === 'pending'), false)
  assert.equal(f.frame.proposals[0].status, 'expired')
  assert.equal(f.cursors.length, 1)
  assert.equal(f.reads, 1)
})
