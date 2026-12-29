'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { personalAgentService, until } = require('./helpers/personal-agent-service')

function check(args) {
  return spawnSync(process.execPath, [path.join(__dirname, 'proactive-panel.cjs'), ...args], {
    encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  })
}

test('the default proposal check is offline and includes the service continuation', () => {
  const result = check([])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /PROACTIVE_SERVICE_PASS/)
  assert.match(result.stdout, /RIDE_START_SERVICE_PASS/)
})

test('the acceptance driver accepts exactly one explicit mode', () => {
  for (const args of [['--unknown'], ['--source-only', '--reconnect-only']]) {
    const result = check(args)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /Invalid check/)
  }
})

test('routine acceptance checks the complete SAG2 notebook even if a legacy file is empty', async t => {
  const { integrationURL } = require('./helpers/repo-root')
  const { createSAG2 } = await import(integrationURL('personal-agent/src/sag2.mjs'))
  const { protectProactivePath } = await import(integrationURL('personal-agent/src/proactive-private.mjs'))
  const { assertRoutineNotes } = require('./helpers/routine-notes')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'odk-routine-notes-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  protectProactivePath(root)
  const stateDir = path.join(root, 'state', 'odk-personal-agent')
  fs.writeFileSync(path.join(root, 'memory.json'), '{}', { mode: 0o600 })
  await assert.rejects(assertRoutineNotes(stateDir, {}), /ENOENT/)
  assert.equal(fs.existsSync(path.join(stateDir, 'personal-agent', 'sag2.sqlite')), false)
  const db = createSAG2({ stateDir })
  try {
    const notes = db.scope(stateDir, 'notes')
    db.scope(stateDir, 'feedback').put('unrelated', 'not a note')
    await assertRoutineNotes(stateDir, {})
    notes.put('walk', 'enabled')
    await assert.rejects(assertRoutineNotes(stateDir, {}), /Unexpected SAG2 notes/)
    await assertRoutineNotes(stateDir, { walk: 'enabled' })
    notes.put('other', 'unexpected')
    await assert.rejects(assertRoutineNotes(stateDir, { walk: 'enabled' }), /Unexpected SAG2 notes/)
  } finally { db.close() }
})

test('actual service, private socket and Shell client refresh a restored legacy ride preview', { timeout: 10000 }, async t => {
  const { integrationURL } = require('./helpers/repo-root')
  const { tmpdir } = require('node:os')
  const load = file => import(integrationURL(`personal-agent/src/${file}`, __dirname))
  const { PersonalAgentService } = await load('service.mjs'), { listen } = await load('socket.mjs')
  const { createIntentStore, createIntentRuntime, proposalStateStore, ProactiveWatch, ROUTINE_FILENAME } = await load('recommendations/index.mjs')
  const { createRidePreview } = await load('didi/preview.mjs')
  const { createProposalTools } = await load('proactive-tools.mjs'), { guardTurnTools } = await load('turn-tools.mjs')
  const { protectProactivePath } = await load('proactive-private.mjs')
  const { createPersonalAgentClient } = require('../src/personal-agent-client.js')
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'odk-ride-wire-'))); protectProactivePath(dir)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = createIntentStore(path.join(dir, ROUTINE_FILENAME)), checkpoint = proposalStateStore(path.join(dir, 'state.json'))
  let now = Date.now(), turns = [], calls = 0, watch, currentText = ''
  const at = new Date(now).toISOString().slice(11, 16)
  store.save({ wish: '查看午间行程', condition: '每天提醒', at, timeZone: 'UTC', windowMinutes: 10, memoryKeys: [], observations: [], ride: { city: '测试市', from: '测试办公楼', to: '测试健身馆' } })
  const service = new PersonalAgentService({ record: async () => assert.fail('No capture'), transcribe: async () => assert.fail('No transcription'), prompt: async text => {
    turns.push(text); currentText = text
    const tool = guardTurnTools(createProposalTools(() => watch, () => currentText, { intentPreviews: true }), () => new Set(['personal_agent_ride_preview'])).find(t => t.name === 'personal_agent_ride_preview')
    await tool.execute('owner-refresh', { handle: text.split(' ')[1] }, new AbortController().signal)
    return '新预览已刷新，请重新选择地点。'
  } })
  const make = () => {
    const previews = createRidePreview({ now: () => now, call: async (name, args) => { calls++; return name === 'maps_textsearch' ? [{ display_name: args.keywords, city: args.city, location: { lng: 1, lat: 2 } }] : { traceId: 'never-expose-this-trace', phoneNumberSuffix: 'never-expose-account', items: [{ productName: '测试车型', productCategory: '1', priceText: '20元' }] } } })
    const intents = createIntentRuntime({ store, memory: async () => ({}), read: async () => null, judge: async () => ({ status: 'true', model: 'jev-test' }), previewRide: previews.search, now: () => now })
    return { previews, watch: new ProactiveWatch({ config: { version: 2, pollMs: 60000, maxAgeMs: 300000, cooldownMs: 60000, maxCandidates: 8, maxPush: 3, rules: [], suppressed: [], snoozed: {} }, intents, now: () => now,
      loadState: checkpoint.load, saveState: checkpoint.save, publish: frame => service.propose(frame), save: async () => {}, read: async () => null,
      generate: async ({ topics }) => ({ suggestions: [{ topicId: topics[0].id, key: 'ride', advice: '查看行程。', nextStep: '选择起点和终点后查看报价。', evidenceIds: topics[0].evidence.map(e => e.id) }] }),
    }) }
  }
  watch = make().watch; service.attachWatch(watch); service.setState('idle', 'Ready')
  await watch.tick(); const old = watch.list()[0].ridePreview; await watch.presented([watch.list()[0].id]); await watch.close()
  const legacy = checkpoint.load()
  const ruleVersion = JSON.parse(legacy.proposals[0].ruleVersion)
  delete ruleVersion.scheduledRide
  delete ruleVersion.intentCondition
  legacy.proposals[0].ruleVersion = JSON.stringify(ruleVersion)
  delete legacy.ridePublications
  checkpoint.save(legacy)
  now += 20 * 60000 // Manual refresh remains possible outside the scheduled offer window.
  const restarted = make(); watch = restarted.watch; service.attachWatch(watch)
  t.after(() => watch.close())
  assert.throws(() => restarted.previews.route({ handle: old.handle, from: old.from[0].handle, to: old.to[0].handle }), /expired/)
  await watch.tick(); assert.equal(calls, 3, 'Restart cannot repeat scheduled MCP discovery')
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\odk-ride-wire-' + process.pid : path.join(dir, 'agent.sock')
  const token = 'a'.repeat(64), server = await listen(endpoint, service, { token })
  t.after(() => server.close())
  const client = createPersonalAgentClient({ socketPath: endpoint, token, reconnectDelayMs: 60000 })
  const channel = personalAgentService(client)
  t.after(() => channel.close())
  await channel.start()
  await until(() => channel.snapshot().state === 'idle', 'Resident did not connect')
  await watch.readProposals()
  const expired = await until(() => channel.snapshot().proposalPopup && channel.snapshot().proposals?.[0], 'Missing expired preview')
  assert.equal(expired.status, 'expired')
  assert.deepEqual(expired.questionForm.actions.map(action => action.id), ['ride-refresh'])
  assert.equal(expired.questionForm.handle, old.handle)
  assert.equal((await channel.call('text', '刷新行程 ' + expired.questionForm.handle)).accepted, true)
  await until(() => {
    const form = channel.snapshot().proposals?.[0]?.questionForm
    return form && form.handle !== old.handle
  }, 'No replacement preview')
  const frame = channel.snapshot()
  assert.deepEqual(turns, ['刷新行程 ' + old.handle])
  assert.equal(calls, 6)
  const [updated] = frame.proposals
  assert.notEqual(updated.questionForm.questions[0].options[0].value, old.from[0].handle)
  assert.ok(updated.questionForm.actions.some(action => action.id === 'ride-quote'))
  assert.equal(updated.action, null)
  assert.equal(updated.confirmation, '')
  assert.equal(updated.offered, true)
  assert.equal(updated.presented, true)
  assert.equal(checkpoint.load().intentClaims.length, 1)
  assert.equal(frame.proposalPopup, false)
  assert.equal(JSON.stringify(frame).includes('never-expose'), false)
})
