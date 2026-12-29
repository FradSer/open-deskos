import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { AssistantEntry, ResetEntry, UserEntry } from '@earendil-works/pi-durable'
import { assistant, offlineSession } from './helpers/pi-fixture.mjs'
import { createHistoryEvidence, createHistoryTools, historyProjection, OWNER_HISTORY_ENTRY, readResidentHistory } from '../src/history-evidence.mjs'

const date = '2026-11-19T12:00:00.000Z'
test('a pending stop can interrupt a large history index before a preview is sent', async () => {
  const controller = new AbortController()
  const rows = Array.from({ length: 192 }, (_, i) => source(String(i), '蓝舟项目组装记录'.repeat(140)))
  const pending = createHistoryEvidence(read(rows), '蓝舟', controller.signal)
  setImmediate(() => controller.abort())
  await assert.rejects(pending, { name: 'AbortError' })
  const next = await createHistoryEvidence(read([source('later', 'Zephyr')]), 'Zephyr')
  assert.deepEqual(next.preview.map(hit => hit.source), ['later'])
})

function source(id, content, at = date) {
  return { id, date: at, messages: [{ role: 'user', content }] }
}
const read = sources => async () => ({ generation: 'desk/initial', sources })

test('history quotes only authorized statements with their original dates, roles and sources', async () => {
  const paired = source('one', 'I visited a clinic on Friday.')
  paired.messages.push({ role: 'assistant', content: 'Consider a clinic on Monday.' })
  const evidence = await createHistoryEvidence(read([
    paired, source('bad-date', 'clinic PRIVATE_DATE', 'not a date'),
    source('note', 'remember clinic: PRIVATE_NOTE'), source('sensitive', 'clinic password: PRIVATE_VALUE'),
    { id: 'orphan', date, messages: [{ role: 'assistant', content: 'clinic PRIVATE_REPLY' }] },
    { id: 'tool', date, messages: [{ role: 'toolResult', content: 'clinic PRIVATE_RESULT' }] },
  ]), 'clinic')
  const expected = paired.messages.map(({ role, content }) => ({ date, source: paired.id, attributed_to: role, text: content }))
  assert.deepEqual(evidence.preview, expected)
  const [tool] = createHistoryTools(() => evidence)
  const result = await tool.execute('recall', { query: 'clinic' })
  assert.deepEqual(JSON.parse(result.content[0].text), expected)
  assert.equal(result.details.privateData, true)
  assert.deepEqual(evidence.collected, expected)
  const projected = await historyProjection(evidence).read()
  assert.equal(projected.privateData, true)
  assert.match(projected.content, /assistant suggestion/i)
  assert.doesNotMatch(projected.content, /PRIVATE_/)
})

for (const kind of [AssistantEntry.kind, 'host.metadata']) test(`journal reads are bounded even with many ${kind} entries`, async () => {
  const rows = Array.from({ length: 4096 }, (_, n) => ({ id: 4096 - n, kind }))
  rows[0] = { id: 4096, kind: AssistantEntry.kind, model: [assistant('Acknowledged.')] }
  rows[1] = { id: 4095, kind: UserEntry.kind, model: [{ role: 'user', content: 'Personal Agent request:\nZephyr', timestamp: Date.parse(date) }] }
  let pages
  const conversation = {
    id: 'desk',
    async entries(_query, limit, cursor = 0) {
      assert.ok(++pages <= 32, 'scan exceeded the page budget')
      assert.ok(limit <= 64)
      const end = cursor + limit
      return { items: rows.slice(cursor, end), next: end < rows.length ? end : undefined }
    },
  }
  const readHistory = () => {
    pages = 0
    return readResidentHistory(conversation, BACKGROUND_CONTEXT)
  }
  const evidence = await createHistoryEvidence(readHistory, 'Zephyr')
  assert.equal(evidence.preview[0].source, '4095:0')
  await evidence.revalidate()
  rows[2047] = { id: 2049, kind: ResetEntry.kind }
  const nearReset = await createHistoryEvidence(readHistory, 'Zephyr')
  rows.unshift({ id: 4097, kind: UserEntry.kind })
  assert.match((await historyProjection(nearReset).read()).content, /Zephyr/)
  rows.unshift({ id: 4098, kind: ResetEntry.kind })
  await assert.rejects(nearReset.revalidate(), /history changed/)
  await assert.rejects(evidence.revalidate(), /history changed/)
  assert.equal(pages, 1)
  assert.deepEqual(evidence.collected, [])
  assert.deepEqual((await readHistory()).sources, [])
})

test('journal recall and tool analysis use the exact note grammar instead of command prefixes', async t => {
  const { session } = await offlineSession({ cwd: tmpdir(), ephemeral: true }, () => assistant('Recorded answer.'))
  t.after(() => session.dispose())
  const marker = 'Personal Agent request:\n'
  const entry = { kind: OWNER_HISTORY_ENTRY, data: { ownerOffset: marker.length, analysis: 'exchange', historyEligible: true } }
  const commands = ['  ReMeMbEr Zephyr: PRIVATE_NOTE  ', 'remember: Zephyr PRIVATE_NOTE', 'forget Zephyr',
    '记住 行程：Zephyr PRIVATE_NOTE', '记住：Zephyr PRIVATE_NOTE', '忘记 行程']
  const questions = ['Remember the Zephyr station?', 'Forget the Zephyr train for now.', '记住了吗？Zephyr',
    '忘记了 Zephyr 车站吗？', 'Quoted example:\n' + marker + 'remember Zephyr: example']
  for (const input of commands) {
    await session.prompt(marker + input, { entry })
    assert.deepEqual(await session.analysisContext(BACKGROUND_CONTEXT.abortSignal), [])
  }
  for (const input of questions) {
    await session.prompt(marker + input, { entry })
    assert.deepEqual(await session.analysisContext(BACKGROUND_CONTEXT.abortSignal),
      [{ role: 'user', text: input }, { role: 'assistant', text: 'Recorded answer.' }])
  }
  const snapshot = await session.readHistory()
  assert.deepEqual(snapshot.sources.map(row => row.messages[0].content), questions)
  const evidence = await createHistoryEvidence(session.readHistory, 'Zephyr')
  assert.deepEqual(evidence.preview.filter(hit => hit.attributed_to === 'user').map(hit => hit.text).sort(), questions.sort())
  assert.doesNotMatch(JSON.stringify(evidence.preview), /PRIVATE_NOTE/)
})

test('context stays within one dated source, session and bounded statement count', async () => {
  const entry = (id, text, at, session = 'first') => ({ ...source(id, text, at), session })
  const sources = [
    entry('anchor', 'Vesperleaf', '2026-11-19T23:44:00Z'),
    entry('neighbor', 'North pier.', '2026-11-19T23:59:00Z'),
    entry('midnight', 'Different day.', '2026-11-20T00:00:00Z'),
    entry('session', 'Separate meeting.', '2026-11-19T23:59:00Z', 'second'),
  ]
  const quotes = async rows => (await createHistoryEvidence(read(rows), 'Vesperleaf')).preview.map(hit => hit.source)
  assert.deepEqual(await quotes(sources), ['anchor'])
  assert.deepEqual(await quotes([source('anchor', 'Vesperleaf'), source('gap', 'Not adjacent.', '2026-11-19T12:15:01Z')]), ['anchor'])
  const row = source('anchor', 'Vesperleaf')
  for (let n = 1; n < 12; n++) row.messages.push({ role: n % 2 ? 'assistant' : 'user', content: `Reply ${n}.` })
  const evidence = await createHistoryEvidence(read([row]), 'Vesperleaf')
  assert.deepEqual(evidence.preview.map(hit => hit.text), row.messages.slice(0, 8).map(message => message.content))
})

test('an unrelated exchange in the same session cannot leak through an adjacent hit', async () => {
  const atlas = source('a', 'In the Atlas drawer discussion I selected the copper hinge.')
  atlas.messages.push({ role: 'assistant', content: 'Noted.' })
  const other = source('b', 'Unrelated fixture detail about a bicycle wheel.')
  const evidence = await createHistoryEvidence(read([atlas, other]), 'Recall the Atlas drawer hinge from our conversation.')
  for (const hits of [evidence.preview, await evidence.search('Atlas copper')]) {
    assert.deepEqual(hits.map(hit => hit.text), atlas.messages.map(message => message.content))
  }
})

test('a pending search cannot disclose results to another turn', async () => {
  let current = await createHistoryEvidence(read([source('a', 'Zephyr')]), 'Zephyr')
  const [tool] = createHistoryTools(() => current)
  const pending = tool.execute('call', { query: 'Zephyr' })
  current = undefined
  await assert.rejects(pending, /history changed/)
})

test('a long statement remains searchable past a Unicode chunk boundary', async () => {
  const content = '一'.repeat(1099) + '🌙 The night train goes to Dunhaven.'
  const evidence = await createHistoryEvidence(read([source('train', content)]), 'Dunhaven')
  const hit = evidence.preview.find(item => item.text.includes('Dunhaven'))
  assert.equal(hit.source, 'train')
  assert.equal(hit.attributed_to, 'user')
  assert.ok(content.includes(hit.text) && hit.text.isWellFormed() && hit.text.length <= 1100)
  assert.equal((await evidence.search('Dunhaven', undefined, 1))[0].text, hit.text)
})

test('follow-ups cannot disclose new or revised sources outside the initial request', async () => {
  const initial = source('original', 'Cobalt station.')
  const edited = source('edited', 'Unrelated event.')
  const rows = [source('anchor', 'Zephyr harbor.'), initial, edited]
  const evidence = await createHistoryEvidence(read(rows), 'Zephyr')
  assert.deepEqual(evidence.preview.map(hit => hit.source), ['anchor'])
  rows.push(source('new', 'Cobalt PRIVATE_ADDED'))
  edited.messages[0].content = 'Cobalt PRIVATE_EDIT'
  const followUp = await evidence.search('Cobalt')
  assert.deepEqual(followUp.map(hit => hit.source), ['original'])
  assert.doesNotMatch(JSON.stringify(evidence.collected), /PRIVATE_/)
  const fresh = await createHistoryEvidence(read(rows), 'Cobalt')
  assert.deepEqual(fresh.preview.map(hit => hit.source).sort(), ['edited', 'new', 'original'])
  initial.messages[0].content = 'Cobalt PRIVATE_CHANGED'
  await assert.rejects(evidence.search('Cobalt'), /history changed/)
  assert.deepEqual(evidence.collected, [])
})

test('a fresh search cannot reuse withdrawn, edited or reset evidence', async () => {
  for (const change of ['withdraw', 'edit', 'reset']) {
    const snapshot = { generation: 'initial', sources: [
      source('anchor', 'Vesperleaf'), source('extra', 'Magnolia pier.', '2026-11-20T12:00:00Z'),
    ] }
    const evidence = await createHistoryEvidence(async () => snapshot, 'Vesperleaf')
    assert.equal((await evidence.search('Magnolia'))[0].source, 'extra')
    if (change === 'withdraw') snapshot.sources.pop()
    if (change === 'edit') snapshot.sources[0].messages[0].content = 'Replacement.'
    if (change === 'reset') snapshot.generation = 'after-reset'
    await assert.rejects(historyProjection(evidence).read(), /history changed/)
    assert.equal(evidence.exhausted, true)
    assert.deepEqual(evidence.collected, [])
    assert.deepEqual(evidence.preview, [])
    await assert.rejects(evidence.search('Magnolia'))
    const fresh = await createHistoryEvidence(read([source('new', 'Replacement.')]), 'Replacement')
    assert.deepEqual(fresh.preview.map(hit => hit.source), ['new'])
  }
})

test('cancellation while reading the journal stops both a preview and a follow-up', async () => {
  for (const followUp of [false, true]) {
    const control = new AbortController()
    const next = Promise.withResolvers()
    let delay = !followUp
    const snapshot = { generation: 'current', sources: [source('one', 'Zephyr')] }
    const readHistory = async () => delay ? next.promise : snapshot
    const evidence = followUp ? await createHistoryEvidence(readHistory, 'Zephyr') : undefined
    delay = true
    const pending = followUp ? evidence.search('Zephyr', control.signal)
      : createHistoryEvidence(readHistory, 'Zephyr', control.signal)
    control.abort()
    next.resolve(snapshot)
    await assert.rejects(pending, { name: 'AbortError' })
  }
})

function sized(id, prefix, bytes) {
  const size = Buffer.byteLength(JSON.stringify([{ date, source: id, attributed_to: 'user', text: prefix }]))
  const remaining = bytes - size
  const content = prefix + '測'.repeat(Math.floor(remaining / 3)) + '.'.repeat(remaining % 3)
  return { ...source(id, content), session: id }
}

test('multibyte quotes stay within the separate preview and search byte limits', async () => {
  const rows = Array.from({ length: 16 }, (_, index) => sized(String(index), 'Zephyr ', 31 * 1024 / 16 + 1))
  const preview = await createHistoryEvidence(read(rows), 'Zephyr')
  assert.equal(preview.preview.length, 15)
  const empty = await createHistoryEvidence(read(rows), 'Missing')
  assert.deepEqual(empty.preview, [])
  assert.equal((await empty.search('Zephyr', undefined, 16)).length, 2)
})

test('concurrent searches charge exact UTF-8 role, text and separator bytes once', async () => {
  for (const left of [0, 1, 2]) {
    const delayed = Promise.withResolvers()
    const snapshot = { generation: 'current', sources: [
      ...Array.from({ length: 16 }, (_, index) => sized(String(index), 'Zephyr ', 31 * 1024 / 16)),
      sized('first', 'Cobalt ', 1024 - left),
    ] }
    let reads = 0
    const evidence = await createHistoryEvidence(async () => ++reads === 3 ? delayed.promise : snapshot, 'Zephyr')
    assert.equal(evidence.preview.length, 16)
    const first = evidence.search('Cobalt', undefined, 1)
    const last = evidence.search('Missing', undefined, 1)
    assert.equal((await first)[0].source, 'first')
    delayed.resolve(snapshot)
    if (left < 2) await assert.rejects(last, /budget exhausted/)
    else assert.deepEqual(await last, [])
    assert.equal(evidence.exhausted, true)
    assert.equal(evidence.collected.length, 17)
  }
})

for (const limit of [16, 5, 1]) test(`owner evidence survives repeated assistant suggestions at a limit of ${limit}`, async () => {
  const visit = source('visit', 'I actually went to Zephyrium last spring.')
  const suggestions = Array.from({ length: 20 }, (_, n) => {
    const row = source('suggestion-' + n, 'Where can I go?')
    row.messages.push({ role: 'assistant', content: 'Try Zephyrium.' })
    return row
  })
  const evidence = await createHistoryEvidence(read([visit, ...suggestions]), 'Zephyrium')
  const hits = limit === 16 ? evidence.preview : await evidence.search('Zephyrium', undefined, limit)
  assert.equal(hits.length, limit)
  assert.deepEqual(hits[0], { date, source: 'visit', attributed_to: 'user', text: visit.messages[0].content })
  if (limit > 1) assert.ok(hits.slice(1).every(hit => hit.attributed_to === 'assistant' && hit.text === 'Try Zephyrium.'))
  assert.equal((await evidence.search('Try', undefined, 1))[0].attributed_to, 'assistant')
})

test('many owner matches leave room for the best matching assistant reply', async () => {
  const questions = Array.from({ length: 20 }, (_, n) => source('question-' + n, 'Zephyrium trip ' + n))
  questions[0].messages.push({ role: 'assistant', content: 'We discussed Zephyrium station.' })
  const evidence = await createHistoryEvidence(read(questions), 'Zephyrium')
  for (const hits of [evidence.preview, await evidence.search('Zephyrium')]) {
    assert.equal(hits[0].attributed_to, 'user')
    assert.deepEqual(hits.filter(hit => hit.attributed_to === 'assistant'),
      [{ date, source: 'question-0', attributed_to: 'assistant', text: 'We discussed Zephyrium station.' }])
  }
  assert.equal((await evidence.search('Zephyrium', undefined, 1))[0].attributed_to, 'user')
})

test('search limits and ranking apply to statements and preserve the best matching evidence', async () => {
  const sources = Array.from({ length: 24 }, (_, n) => ({ ...source(String(n), 'Zephyr record ' + n), session: String(n) }))
  const evidence = await createHistoryEvidence(read(sources), 'Zephyr')
  assert.equal(evidence.preview.length, 16)
  await assert.rejects(evidence.search('Zephyr', undefined, 17))
  await assert.rejects(evidence.search(' '))
  await assert.rejects(evidence.search('x'.repeat(513)))
  assert.deepEqual(await evidence.search('Zephyr'), evidence.preview.slice(0, 5))
  assert.deepEqual(await evidence.search('Zephyr', undefined, 16), evidence.preview)
  assert.equal(evidence.exhausted, true)
  await assert.rejects(evidence.search('Zephyr'), /budget exhausted/)
  const row = source('user', 'The destination changed.')
  row.messages.push({ role: 'assistant', content: 'Try Dunhaven station.' })
  const targeted = await createHistoryEvidence(read([row]), 'Dunhaven')
  assert.equal((await targeted.search('Dunhaven', undefined, 1))[0].attributed_to, 'assistant')
})

test('an active Durable turn can recheck the journal without a nested submission', { timeout: 8000 }, async t => {
  let evidence
  const { session, requests } = await offlineSession({
    cwd: tmpdir(), ephemeral: true, customTools: createHistoryTools(() => evidence),
  }, (_context, n) => n === 2 ? assistant([{ type: 'toolCall', name: 'history_search', id: 'recall',
    arguments: { query: 'Seabrook' } }], 'toolUse') : assistant('Understood.'))
  t.after(() => session.dispose())
  const marker = 'Personal Agent request:\n'
  const entry = { kind: OWNER_HISTORY_ENTRY, data: { ownerOffset: marker.length, historyEligible: true } }
  await session.prompt(marker + 'Meet in Seabrook.', { entry })
  evidence = await createHistoryEvidence(session.readHistory, 'Seabrook')
  assert.equal(evidence.preview[0].text, 'Meet in Seabrook.')
  await session.prompt(marker + 'Where?', { entry: { ...entry, data: { ...entry.data, historyQuery: true } },
    memory: historyProjection(evidence) })
  assert.equal(requests.length, 3)
  const result = requests.at(-1).messages.findLast(message => message.role === 'toolResult')
  assert.ok(result && !result.isError)
  assert.match(JSON.stringify(result.content), /Meet in Seabrook/)
  await session.runtime.conversation.reset(undefined, BACKGROUND_CONTEXT)
  await assert.rejects(evidence.search('Seabrook'), /history changed/)
  assert.deepEqual((await createHistoryEvidence(session.readHistory, 'Seabrook')).preview, [])
})

test('the public benchmark reads the complete bank locally and keeps answer labels out of retrieval', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-history-evaluation-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'sample.json')
  const row = {
    question_id: 'q', question: 'Where was the Zephyr station?', answer: 'PRIVATE_REFERENCE',
    haystack_dates: ['2026/11/19 (Thu) 12:00', '2026/11/21 (Sat) 13:20'],
    haystack_session_ids: ['first', 'second'], answer_session_ids: ['first'],
    haystack_sessions: [[{ role: 'user', content: 'Zephyr station was at the pier.' }], [{ role: 'user', content: 'Evening walk.' }]],
  }
  for (const reference of ['first', 'second']) {
    await writeFile(file, JSON.stringify([{ ...row, answer_session_ids: [reference] }]))
    const { stdout } = await promisify(execFile)(process.execPath,
      ['scripts/test-memory-live.mjs', '--dataset=' + file, '--question=q'], {
        cwd: new URL('../', import.meta.url), timeout: 10000,
        env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, TMPDIR: dir, PI_OFFLINE: '1' },
      })
    const report = JSON.parse(stdout.trim().split('\n').at(-1))
    assert.equal(report.sessions, 2)
    assert.equal(report.referenceSources, 1)
    assert.equal(report.recalledReferenceSources, reference === 'first' ? 1 : 0)
    assert.doesNotMatch(stdout, /PRIVATE_REFERENCE|at the pier|Evening walk/)
  }
})
