'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createSessionInventory, normalizeEvents } = require('../src/readers.cjs')
const { inspectNativeProcesses, processTable, writableFiles, nativeTurnState } = require('../src/native-status.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-agent-readers-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const roots = { pi: path.join(root, 'pi'), codex: path.join(root, 'codex'), claude: path.join(root, 'claude') }
  const write = (file, records) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, records.map(row => JSON.stringify(row)).join('\n') + '\n')
  }
  for (const dir of Object.values(roots)) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"unchanged":true}\n')
  }
  return { root, roots, write }
}

test('one inventory reads three native histories without changing source configuration', async t => {
  const f = fixture(t), cwd = '/workspace/example'
  const id = '12345678-1234-4123-8123-123456789abc'
  f.write(path.join(f.roots.pi, 'sessions', '--workspace-example--', 'one.jsonl'), [
    { type: 'session', id, cwd, timestamp: '2026-11-17T01:00:00Z' },
    { type: 'message', id: 'pi-user', message: { role: 'user', content: [{ type: 'text', text: 'Pi question' }] } },
    { type: 'message', id: 'pi-answer', message: { role: 'assistant', content: [{ type: 'text', text: 'Pi answer' }], stopReason: 'stop' } },
  ])
  f.write(path.join(f.roots.codex, 'sessions', '2026', '11', '17', 'one.jsonl'), [
    { type: 'session_meta', payload: { id, cwd, timestamp: '2026-11-17T01:00:00Z' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Codex question' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex answer' }] } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'Codex answer' } },
  ])
  f.write(path.join(f.roots.claude, 'projects', '-workspace-example', id + '.jsonl'), [
    { type: 'user', sessionId: id, cwd, uuid: 'claude-user', message: { role: 'user', content: 'Claude question' } },
    { type: 'assistant', sessionId: id, cwd, uuid: 'claude-answer', message: { role: 'assistant', content: [{ type: 'text', text: 'Claude answer' }], stop_reason: 'end_turn' } },
  ])
  const inventory = createSessionInventory({ roots: f.roots })
  const snapshot = await inventory.scan()
  assert.deepEqual(snapshot.sessions.map(s => s.agent).sort(), ['claude', 'codex', 'pi'])
  assert.equal(new Set(snapshot.sessions.map(s => s.sessionId)).size, 3, 'native IDs are namespaced by provider')
  for (const session of snapshot.sessions) {
    assert.equal(session.nativeSessionId, id)
    assert.equal(session.cwd, cwd)
    assert.equal(session.capabilities.reply, false, 'a file never grants live process control')
    const result = await inventory.history(session.sessionId)
    assert.deepEqual(result.events.map(e => e.kind), ['user', 'assistant'])
    assert.match(result.events[1].text, /answer$/)
    assert.ok(result.events.every(e => typeof e.eventId === 'string'))
  }
  for (const dir of Object.values(f.roots)) assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), '{"unchanged":true}\n')
})

const codexMessage = (role, text) => ({ type: 'response_item', payload: { type: 'message', role,
  content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
const codexEvent = (type, turn_id, message) => ({ type: 'event_msg', payload: { type, turn_id, message } })

test('Alma transcript projection keeps native context out of every public preview and history', async t => {
  const f = fixture(t), cwd = '/workspace', id = '12345678-1234-4123-8123-123456789abc'
  const privateNotes = 'internal notes\n' + 'x'.repeat(18000)
  f.write(path.join(f.roots.codex, 'sessions', 'one.jsonl'), [
    { type: 'session_meta', payload: { id, cwd } },
    codexMessage('user', 'Owner request'), codexEvent('user_message', 'one', 'Owner request'),
    codexMessage('assistant', 'Public answer<oai-mem-citation>internal reference</oai-mem-citation>'),
    codexEvent('task_complete', 'one'),
    codexMessage('user', '# AGENTS.md instructions for /workspace'),
    codexMessage('user', '<environment_context>internal paths</environment_context>'),
    codexMessage('user', 'The following is the Codex agent history being assessed.'),
    codexMessage('user', 'Host notice\n>>> RETAINED USER INSTRUCTIONS START'),
    codexMessage('assistant', '```json\n{"risk_level":"low","outcome":"allow"}\n```'),
    codexMessage('assistant', privateNotes),
    { type: 'compacted', payload: { message: 'Recap\n' + privateNotes } },
    codexEvent('task_complete', 'two'),
  ])
  f.write(path.join(f.roots.pi, 'sessions', 'one.jsonl'), [
    { type: 'session', id, cwd },
    { type: 'message', message: { role: 'user', content: '<skill name="review" location="/local">\ninternal instructions\n</skill>\n\nOwner request' } },
    { type: 'message', message: { role: 'assistant', content: 'Public answer', stopReason: 'stop' } },
  ])
  const claude = (role, content, extra = {}) => ({ type: role, sessionId: id, cwd,
    message: { role, content, stop_reason: role === 'assistant' ? 'end_turn' : undefined }, ...extra })
  f.write(path.join(f.roots.claude, 'projects', '-workspace', id + '.jsonl'), [
    claude('user', '<system-reminder>internal instructions</system-reminder>Owner request'),
    claude('assistant', 'Public answer'),
    claude('assistant', 'internal child response', { isSidechain: true }),
    claude('user', 'internal metadata', { isMeta: true }),
    claude('user', 'internal summary', { isCompactSummary: true }),
    claude('user', 'hidden', { isVisibleInTranscriptOnly: true }),
    claude('user', '<local-command-stdout>internal output</local-command-stdout>'),
  ])
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => [] })
  const { sessions } = await inventory.scan()
  assert.equal(sessions.length, 3)
  for (const session of sessions) {
    assert.equal(session.latestGoal, 'Owner request', session.agent)
    assert.equal(session.activity, 'Public answer', session.agent)
    const { events } = await inventory.history(session.sessionId)
    assert.deepEqual(events.map(e => [e.kind, e.text, e.stopReason]), [
      ['user', 'Owner request', undefined], ['assistant', 'Public answer', 'stop'],
    ], session.agent)
  }
})

test('Codex uses response items as the sole source of conversation text', () => {
  const read = (...rows) => normalizeEvents('codex', { nativeSessionId: 'thread' }, rows.map((row, offset) => ({ row, offset })))
  assert.deepEqual(read(codexEvent('user_message', 'one', 'internal notes'), codexEvent('agent_message', 'one', 'review')), [])
  const { text } = read(codexMessage('assistant', '{"risk_level":"example","field":"public"}'))[0]
  assert.equal(text, '{"risk_level":"example","field":"public"}')
})

test('Codex completes only the answer for its own turn', () => {
  const rows = [
    codexEvent('task_started', 'one'), codexMessage('assistant', 'First'), codexEvent('task_complete', 'one'),
    codexEvent('task_started', 'two'), codexMessage('assistant', 'Second'), codexEvent('task_complete', 'two'),
    codexEvent('task_started', 'three'), codexMessage('assistant', 'Interrupted'), codexEvent('turn_aborted', 'three'),
    codexEvent('task_started', 'four'), codexMessage('user', 'Next request'), codexEvent('task_complete', 'four'),
    codexEvent('task_started', 'five'), codexMessage('assistant', 'Pending'), codexEvent('task_complete', 'four'),
  ].map((row, offset) => ({ row, offset }))
  const events = normalizeEvents('codex', { nativeSessionId: 'thread' }, rows)
  assert.deepEqual(events.filter(e => e.stopReason === 'stop').map(e => e.text), ['First', 'Second'])
  assert.equal(nativeTurnState('codex', rows), 'running')
})

test('Codex task boundaries take precedence over final answers and late tool results', () => {
  const state = (...rows) => nativeTurnState('codex', rows.map(row => ({ row })))
  const start = codexEvent('task_started', 'one')
  const complete = codexEvent('task_complete', 'one')
  const final = codexMessage('assistant', 'Answer')
  final.payload.phase = 'final_answer'
  const late = { type: 'response_item', payload: { type: 'function_call_output', turn_id: 'one', output: 'done' } }
  assert.equal(state(start, final), 'running')
  assert.equal(state(complete, late), 'settled')
  assert.equal(state(start, final, complete, late, codexEvent('task_started', 'two'), final), 'running')
  assert.equal(state(start, codexEvent('turn_aborted', 'one'), late), 'settled')
})

test('Claude status follows the main turn through local commands, compaction, and interruption', () => {
  const state = (...rows) => nativeTurnState('claude', rows.map(row => ({ row })))
  const user = (content, flags) => ({ type: 'user', message: { role: 'user', content }, ...flags })
  const finished = { type: 'system', subtype: 'turn_duration' }
  assert.equal(state(user('Prompt'), finished, user('summary', { isCompactSummary: true }), user('other', { isSidechain: true }),
    user('<command-name>/model</command-name>'), user('<local-command-stdout>OK</local-command-stdout>')), 'settled')
  assert.equal(state(user('Prompt'), user('summary', { isCompactSummary: true })), 'running')
  assert.equal(state(user('Prompt'), user('[Request interrupted by user]')), 'settled')
  assert.equal(state({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking' }], stop_reason: 'end_turn' } }), 'running')
})

test('native title metadata survives long histories, renames, and provider collisions', async t => {
  const f = fixture(t), cwd = '/workspace/example', id = '12345678-1234-4123-8123-123456789abc'
  const pi = path.join(f.roots.pi, 'sessions', 'session.jsonl')
  const claude = path.join(f.roots.claude, 'projects', '-workspace-example', id + '.jsonl')
  const index = path.join(f.roots.codex, 'session_index.jsonl')
  const append = (file, record) => fs.appendFileSync(file, JSON.stringify(record) + '\n')
  const padding = { type: 'ignored', data: 'x'.repeat(150000) }
  f.write(pi, [{ type: 'session', id, cwd }, padding, { type: 'session_info', name: 'Pi task name' }, padding])
  f.write(claude, [{ type: 'user', sessionId: id, cwd }, padding, { type: 'custom-title', sessionId: id, customTitle: 'Claude renamed' },
    { type: 'ai-title', sessionId: id, aiTitle: 'Automatic title' }, padding])
  f.write(path.join(f.roots.codex, 'sessions', 'session.jsonl'), [{ type: 'session_meta', payload: { id, cwd } }])
  f.write(index, [{ id, thread_name: 'Codex old name' }, { id, thread_name: 'Codex automatic name' }])
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => [] })
  const names = page => Object.fromEntries(page.sessions.map(row => [row.agent, row.name]))
  const first = await inventory.scan()
  assert.deepEqual(names(first), { pi: 'Pi task name', codex: 'Codex automatic name', claude: 'Claude renamed' })
  append(pi, { type: 'session_info', name: '' })
  append(claude, { type: 'custom-title', sessionId: id, customTitle: 'Claude new name' })
  append(index, { id, thread_name: 'Codex new name' })
  const refreshed = await inventory.scan()
  assert.deepEqual(names(refreshed), { pi: '', codex: 'Codex new name', claude: 'Claude new name' })
  assert.deepEqual(refreshed.sessions.map(row => row.sessionId), first.sessions.map(row => row.sessionId))
  f.write(pi, [{ type: 'session', id, cwd }, { type: 'session_info', name: 'Title after rewrite' }, padding, padding, padding])
  assert.equal(names(await inventory.scan()).pi, 'Title after rewrite')
})

test('Codex reads names beyond its session index without creating SQLite sidecars', async t => {
  let DatabaseSync
  try { ({ DatabaseSync } = require('node:sqlite')) } catch { return t.skip('Node SQLite is unavailable') }
  const f = fixture(t), id = '12345678-1234-4123-8123-123456789abc'
  const file = path.join(f.roots.codex, 'state_5.sqlite')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT)')
  db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run(id, 'Saved native name', 'Prompt preview')
  db.close()
  f.write(path.join(f.roots.codex, 'sessions', 'session.jsonl'), [{ type: 'session_meta', payload: { id, cwd: '/workspace' } }])
  const before = fs.readFileSync(file)
  const entries = fs.readdirSync(f.roots.codex)
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => [] })
  assert.equal((await inventory.scan()).sessions[0].name, 'Saved native name')
  assert.deepEqual(fs.readdirSync(f.roots.codex), entries)
  assert.deepEqual(fs.readFileSync(file), before)
})

test('a symlink cannot make an agent history reader escape its approved root', async t => {
  const f = fixture(t), secret = path.join(f.root, 'outside.jsonl')
  f.write(secret, [{ type: 'session', id: 'outside', cwd: '/private' }])
  const dir = path.join(f.roots.pi, 'sessions', 'project')
  fs.mkdirSync(dir, { recursive: true })
  fs.symlinkSync(secret, path.join(dir, 'escape.jsonl'))
  const inventory = createSessionInventory({ roots: f.roots })
  assert.equal((await inventory.scan()).sessions.length, 0)
  await assert.rejects(inventory.history('../outside.jsonl'), /session|identity/i)
})

test('bounded native history keeps a completed line and drops an incomplete trailing record', async t => {
  const f = fixture(t), file = path.join(f.roots.pi, 'sessions', 'project', 'one.jsonl')
  f.write(file, [{ type: 'session', id: 'pi-native', cwd: '/workspace' },
    { type: 'message', id: 'answer', message: { role: 'assistant', content: [{ type: 'text', text: 'Complete answer' }], stopReason: 'stop' } }])
  fs.appendFileSync(file, '{"type":"message","message":')
  const inventory = createSessionInventory({ roots: f.roots })
  const first = await inventory.scan()
  assert.equal(first.sessions.length, 1)
  assert.deepEqual((await inventory.history(first.sessions[0].sessionId)).events.map(e => e.text), ['Complete answer'])
  const second = await inventory.scan()
  assert.equal(first.sessions[0].revision, second.sessions[0].revision)
})

test('native metadata needs a matching provider process and a PID birth before the session', async t => {
  const f = fixture(t), id = '12345678-1234-4123-8123-123456789abc', cwd = '/workspace'
  f.write(path.join(f.roots.pi, 'sessions', 'project', id + '.jsonl'), [{ type: 'session', id, cwd }])
  f.write(path.join(f.roots.pi, 'directory-sessions', 'project', id + '.json'), [
    { sessionId: id, pid: 123, cwd, startedAt: 5000, status: 'running' },
  ])
  let processes = [{ agent: 'pi', pid: 123, startedAt: 4000 }]
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => processes })
  assert.equal((await inventory.scan()).sessions[0].status, 'running')
  processes = [{ agent: 'pi', pid: 123, startedAt: 10000 }]
  assert.equal((await inventory.scan()).sessions[0].isAlive, false, 'a reused PID cannot revive old metadata')
  processes = [{ agent: 'claude', pid: 123, startedAt: 4000 }]
  assert.equal((await inventory.scan()).sessions[0].isAlive, false, 'a different native provider cannot own this session')
})

test('verified native writers distinguish ongoing turns, idle connections, and saved history', async t => {
  const f = fixture(t), cwd = '/workspace', file = path.join(f.roots.codex, 'sessions', 'active.jsonl')
  const head = { type: 'session_meta', payload: { id: 'native-active', cwd } }
  f.write(file, [head, { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-one' } }])
  const stat = fs.statSync(file)
  let processes = [{ agent: 'codex', pid: 123, startedAt: 4000, files: [{ path: fs.realpathSync(file), dev: stat.dev, ino: stat.ino }] }]
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => ({ available: true, processes }) })
  let result = await inventory.scan()
  assert.equal(result.sessions[0].status, 'running')
  assert.equal(result.sessions[0].historyOnly, false)
  assert.equal(result.sessions[0].capabilities.reply, false)
  f.write(file, [head, { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-one' } }])
  result = await inventory.scan()
  assert.equal(result.sessions[0].status, 'settled')
  assert.equal(result.sessions[0].isAlive, true, 'a completed turn keeps its native connection alive')
  processes = []
  result = await inventory.scan()
  assert.equal(result.sessions[0].status, 'unknown', 'absence does not invent an exit event')
  assert.equal(result.sessions[0].historyOnly, true)
  assert.deepEqual(result.observation, { available: true, unboundProcesses: 0 })
})

test('native observation rejects mismatched file identity and prioritizes verified writers above the history quota', async t => {
  const f = fixture(t), file = path.join(f.roots.codex, 'sessions', 'older.jsonl')
  f.write(file, [{ type: 'session_meta', payload: { id: 'older-live', cwd: '/workspace' } },
    { type: 'response_item', payload: { type: 'function_call', name: 'a_tool', arguments: '{}' } }])
  fs.utimesSync(file, 1, 1)
  f.write(path.join(f.roots.codex, 'sessions', 'newer.jsonl'), [{ type: 'session_meta', payload: { id: 'newer-saved', cwd: '/workspace' } }])
  const stat = fs.statSync(file), writer = { path: fs.realpathSync(file), dev: stat.dev, ino: stat.ino }
  const processInfo = { agent: 'codex', pid: 123, startedAt: 1000, files: [writer] }
  const inventory = createSessionInventory({ roots: f.roots, perProvider: 1, inspectProcesses: () => ({ available: true, processes: [processInfo] }) })
  assert.equal((await inventory.scan()).sessions[0].nativeSessionId, 'older-live')
  writer.ino++
  const result = await inventory.scan()
  assert.equal(result.sessions[0].nativeSessionId, 'newer-saved')
  assert.equal(result.sessions[0].historyOnly, true)
  assert.equal(result.observation.unboundProcesses, 1)
})

test('failed observation preserves saved history and reports incomplete current activity', async t => {
  const f = fixture(t)
  f.write(path.join(f.roots.pi, 'sessions', 'one.jsonl'), [{ type: 'session', id: 'saved', cwd: '/workspace' }])
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => { throw Error('inspection refused') } })
  const result = await inventory.scan()
  assert.equal(result.sessions[0].historyOnly, true)
  assert.equal(result.sessions[0].status, 'unknown')
  assert.deepEqual(result.observation, { available: false, unboundProcesses: 0 })
})

test('OS observation requires writable native handles and revalidates the PID birth', () => {
  const before = ' 123 1 Tue Nov 17 23:14:39 2026 /Applications/Codex.app/Contents/Resources/codex app-server\n'
  const output = 'p123\nf5\nau\ntREG\nD1000010\ni42\nn/native/session.jsonl\nf6\nar\ntREG\nD1000010\ni43\nn/native/readonly.jsonl\n'
  assert.deepEqual(writableFiles(output).get(123), [{ path: '/native/session.jsonl', dev: 0x1000010, ino: 42 }])
  assert.equal(processTable(before)[0].agent, 'codex')
  assert.equal(processTable(' 124 1 Tue Nov 17 23:14:39 2026 /bin/sh -c echo codex app-server\n')[0].agent, null)
  let psCalls = 0, reused = false
  const execute = file => file.endsWith('/lsof') ? output : ++psCalls % 2 === 0 && reused ? before.replace('23:14:39', '23:15:39') : before
  const inspect = () => inspectNativeProcesses({ execute, platform: 'darwin', ownerPid: 999 })
  assert.equal(inspect().processes[0].files.length, 1)
  reused = true
  assert.deepEqual(inspect().processes, [])
  assert.equal(inspectNativeProcesses({ execute: () => { throw Error('denied') }, platform: 'darwin' }).available, false)
  assert.equal(inspectNativeProcesses({ execute, platform: 'win32' }).available, false)
})

test('native lifecycle ignores usage counters and keeps cancellation idle rather than exited', () => {
  const rows = (...types) => types.map(type => ({ row: { type: 'event_msg', payload: { type } } }))
  assert.equal(nativeTurnState('codex', rows('task_started', 'token_count')), 'running')
  assert.equal(nativeTurnState('codex', rows('task_started', 'turn_aborted', 'token_count')), 'settled')
  assert.equal(nativeTurnState('codex', rows('task_complete', 'task_started')), 'running')
  assert.equal(nativeTurnState('codex', rows('token_count')), 'unknown')
  const progress = { row: { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'native-turn', item: { type: 'ImageView' } } } }
  assert.equal(nativeTurnState('codex', [progress]), 'running')
  const complete = { row: { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'native-turn' } } }
  assert.equal(nativeTurnState('codex', [complete, progress]), 'settled', 'late item cleanup does not reopen a completed turn')
  for (const agent of ['pi', 'claude']) {
    const message = { role: 'assistant', stopReason: 'toolUse', stop_reason: 'tool_use' }
    const row = { type: agent === 'pi' ? 'message' : 'assistant', message }
    assert.equal(nativeTurnState(agent, [{ row }]), 'running')
    message.stopReason = 'stop'; message.stop_reason = 'end_turn'
    assert.equal(nativeTurnState(agent, [{ row }]), 'settled')
  }
})

test('a large partial native record retains state only for the same verified writer and file', async t => {
  const f = fixture(t), file = path.join(f.roots.codex, 'sessions', 'partial.jsonl')
  f.write(file, [{ type: 'session_meta', payload: { id: 'partial-active', cwd: '/workspace' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-partial' } }])
  const stat = fs.statSync(file), writer = { agent: 'codex', pid: 123, startedAt: 1000,
    files: [{ path: fs.realpathSync(file), dev: stat.dev, ino: stat.ino }] }
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => ({ available: true, processes: [writer] }) })
  assert.equal((await inventory.scan()).sessions[0].status, 'running')
  fs.appendFileSync(file, '{"type":"response_item","payload":{"type":"custom_tool_call_output","output":"' + 'x'.repeat(1024 * 1024 + 100))
  assert.equal((await inventory.scan()).sessions[0].status, 'running', 'an incomplete long record is not a state change')
  writer.startedAt = 2000
  assert.equal((await inventory.scan()).sessions[0].status, 'unknown', 'a new process birth cannot inherit a previous observation')
  fs.appendFileSync(file, '"}}\n' + JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-partial' } }) + '\n')
  assert.equal((await inventory.scan()).sessions[0].status, 'settled')
})

test('Pi native history only marks a complete assistant answer after matched tool results', async t => {
  const f = fixture(t), id = 'pi-history', file = path.join(f.roots.pi, 'sessions', 'test.jsonl')
  const assistant = (text, stopReason, extra = {}) => ({ role: 'assistant', content: text, stopReason, ...extra })
  const user = { role: 'user', content: 'Next' }
  const call = assistant([{ type: 'text', text: 'Calling' }, { type: 'toolCall', name: 'read', id: 'pending' }], 'stop')
  const messages = [
    user, assistant('Earlier valid response', 'stop'),
    user, assistant('Partial', 'stop', { partial: true }),
    user, assistant('Superseded', 'stop'), assistant([], 'error', { errorMessage: 'private-failure' }),
    user, call, { role: 'toolResult', toolCallId: 'wrong', content: 'Mismatch' }, assistant('Unresolved', 'stop'),
    user, assistant('Incomplete', 'length'),
    user, call, { role: 'toolResult', toolCallId: 'pending', content: [] }, assistant('Final', 'stop'),
  ]
  f.write(file, [{ type: 'session', id, cwd: '/workspace' }, ...messages.map(message => ({ type: 'message', message }))])
  const original = fs.readFileSync(file)
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => [] })
  const [session] = (await inventory.scan()).sessions
  const { events } = await inventory.history(session.sessionId)
  assert.deepEqual(events.filter(event => event.stopReason === 'stop').map(event => event.text), ['Earlier valid response', 'Final'])
  assert.equal(events.find(event => event.text === 'Partial').partial, true)
  assert.equal(events.find(event => event.text === 'Incomplete').stopReason, 'length')
  assert.ok(!JSON.stringify(events).includes('private-failure'))
  assert.deepEqual(fs.readFileSync(file), original)
})

test('a Pi result without text forwards only bounded evidence of the matching call', async t => {
  const f = fixture(t), file = path.join(f.roots.pi, 'sessions', 'result.jsonl')
  const hidden = 'private-image-or-details'
  f.write(file, [
    { type: 'session', id: 'pi-native', cwd: '/workspace' },
    { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [
      { type: 'toolCall', id: 'empty', name: 'read' }, { type: 'toolCall', id: 'image', name: 'read' },
    ] } },
    { type: 'message', message: { role: 'toolResult', toolCallId: 'empty', content: [] } },
    { type: 'message', message: { role: 'toolResult', toolCallId: 'image', content: [{ type: 'image', data: hidden }], isError: false, details: hidden } },
    { type: 'message', message: { role: 'assistant', stopReason: 'stop', content: 'Finished' } },
  ])
  const inventory = createSessionInventory({ roots: f.roots, inspectProcesses: () => [] })
  const [session] = (await inventory.scan()).sessions
  const { events } = await inventory.history(session.sessionId)
  assert.deepEqual(events.filter(event => event.kind === 'result').map(event => JSON.parse(event.text)), [
    { role: 'toolResult', toolCallId: 'empty' }, { role: 'toolResult', toolCallId: 'image', isError: false },
  ])
  assert.deepEqual(events.map(event => event.toolCallId), ['empty', 'image', 'empty', 'image', undefined])
  assert.equal(events.at(-1).stopReason, 'stop')
  assert.ok(!JSON.stringify(events).includes(hidden))
})
