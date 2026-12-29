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

for (const limit of [16, 5, 1]) test(`owner evidence survives repeated assistant suggestions at a limit of ${limit}`, async t => {
  const visit = source('visit', 'I actually went to Zephyrium last spring.')
  const suggestions = Array.from({ length: 20 }, (_, n) => {
    const row = source('suggestion-' + n, 'Where can I go?')
    row.messages.push({ role: 'assistant', content: 'Try Zephyrium.' })
    return row
  })
  const evidence = await createHistoryEvidence(read([visit, ...suggestions]), limit === 16 ? 'Zephyrium' : 'Missing')
  t.after(evidence.close)
  const hits = limit === 16 ? evidence.preview : await evidence.search('Zephyrium', undefined, limit)
  assert.equal(hits.length, limit)
  assert.deepEqual(hits[0], { date, source: 'visit', attributed_to: 'user', text: visit.messages[0].content })
  if (limit > 1) assert.ok(hits.slice(1).every(hit => hit.attributed_to === 'assistant' && hit.text === 'Try Zephyrium.'))
  assert.equal((await evidence.search('Try', undefined, 1))[0].attributed_to, 'assistant')
})

test('many owner matches leave room for the best matching assistant reply', async t => {
  const questions = Array.from({ length: 20 }, (_, n) => source('question-' + n, 'Zephyrium trip ' + n))
  questions[0].messages.push({ role: 'assistant', content: 'We discussed Zephyrium station.' })
  const evidence = await createHistoryEvidence(read(questions), 'Zephyrium')
  const other = await createHistoryEvidence(read(questions), 'Missing')
  t.after(evidence.close)
  t.after(other.close)
  for (const hits of [evidence.preview, await other.search('Zephyrium')]) {
    assert.equal(hits[0].attributed_to, 'user')
    assert.deepEqual(hits.filter(hit => hit.attributed_to === 'assistant'),
      [{ date, source: 'question-0', attributed_to: 'assistant', text: 'We discussed Zephyrium station.' }])
  }
  assert.equal((await evidence.search('Zephyrium', undefined, 1))[0].attributed_to, 'user')
})

for (const measurement of [false, true]) test('a full preview keeps supporting ' + (measurement ? 'values' : 'replies') + ' without evicting sources', async t => {
  const first = source('first', 'ember quartz 13%')
  const extra = { role: measurement ? 'user' : 'assistant', content: (measurement ? 'quartz 42% ' : 'quartz adjacent ') + 'long '.repeat(42) }
  first.messages.push(extra)
  const matches = Array.from({ length: 20 }, (_, i) => source(String(i), 'quartz ' + i))
  const last = source('last', 'Another question.')
  last.messages.push({ role: 'assistant', content: 'quartz quartz quartz' })
  const query = (measurement ? 'how much ' : '') + 'ember quartz'
  for (const repeated of [false, true]) {
    const middle = repeated ? [{ id: 'repeat', date, messages: matches.flatMap(item => item.messages) }] : matches
    const evidence = await createHistoryEvidence(read([first, ...middle, last]), query)
    t.after(evidence.close)
    const { preview } = evidence
    assert.equal(preview.length, 16)
    assert.equal(new Set(preview.map(hit => hit.source)).size, repeated ? 3 : 16)
    assert.equal(preview[0].text, first.messages[0].content)
    assert.equal(preview.at(-1).source, 'last')
    assert.equal(preview.some(hit => hit.text === extra.content && hit.attributed_to === extra.role), repeated)
    if (repeated) {
      first.messages.pop()
      await assert.rejects(evidence.revalidate(), /history changed/)
    }
  }
})

test('a reply across passages replaces only duplicate text in its own source', async t => {
  for (const duplicate of [false, true]) {
    const first = source('first', 'ember quartz')
    const reply = 'quartz adjacent '.padEnd(1100, 'a')
    first.messages.push({ role: 'assistant', content: reply })
    for (let i = 0; i < 18; i++) first.messages.push({ role: 'user', content: 'quartz ' + (duplicate ? 'again' : i) })
    const other = source('other', 'Another question.')
    other.messages.push({ role: 'assistant', content: 'quartz quartz quartz' })
    const evidence = await createHistoryEvidence(read([first, other]), 'ember quartz')
    t.after(evidence.close)
    assert.equal(evidence.preview.length, 16)
    assert.equal(evidence.preview[0].text, 'ember quartz')
    assert.equal(evidence.preview.at(-1).source, 'other')
    assert.equal(evidence.preview.some(q => q.text === reply), duplicate)
  }
})

test('repeating the preview query reads the next ranked statements within two searches', async t => {
  const sources = Array.from({ length: 24 }, (_, n) => ({ ...source(String(n), 'Zephyr record ' + n), session: String(n) }))
  const evidence = await createHistoryEvidence(read(sources), 'Zephyr')
  assert.equal(evidence.preview.length, 16)
  await assert.rejects(evidence.search('Zephyr', undefined, 17))
  await assert.rejects(evidence.search(' '))
  await assert.rejects(evidence.search('x'.repeat(513)))
  t.after(evidence.close)
  const first = await evidence.search('  ZEPHYR  ')
  const second = await evidence.search('Zephyr', undefined, 16)
  assert.deepEqual(first.map(hit => hit.source), ['7', '6', '5', '4', '3'])
  assert.deepEqual(second.map(hit => hit.source), ['2', '1', '0'])
  assert.equal(evidence.collected.length, 24)
  assert.equal(evidence.exhausted, true)
  await assert.rejects(evidence.search('Zephyr'), /budget exhausted/)
})

test('a reference names a record without revealing its contents before the lookup', async t => {
  const rows = [source('index', 'The rehearsal booking appears in the entry named Indigo.'),
    ...Array.from({ length: 15 }, (_, i) => source('other' + i, 'Rehearsal planning log ' + i)),
    source('record', 'Indigo: room 17.')]
  const evidence = await createHistoryEvidence(read(rows), 'rehearsal booking')
  t.after(evidence.close)
  assert.ok(evidence.preview.some(item => item.source === 'index'))
  assert.ok(!evidence.preview.some(item => item.source === 'record'))
  const [tool] = createHistoryTools(() => evidence)
  assert.match(tool.description, /search by its exact name/i)
  assert.match(tool.description, /reference alone does not establish/i)
  const result = await tool.execute('lookup', { query: 'Indigo' })
  assert.ok(JSON.parse(result.content[0].text).some(item => item.source === 'record' && item.text === 'Indigo: room 17.'))
  assert.equal(result.details.privateData, true)
})

test('the first search skips oversized and withdrawn matches before applying its default limit', async t => {
  const rows = Array.from({ length: 16 }, (_, n) => sized(String(n), 'Zephyr ', 31 * 1024 / 16))
  for (let n = 0; n < 5; n++) rows.push(source('long' + n, 'Cobalt '.repeat(8) + '—'.repeat(450)))
  rows.push(source('small', 'Cobalt trail.'), source('withdrawn', 'Cobalt '.repeat(6)))
  const evidence = await createHistoryEvidence(read(rows), 'Zephyr')
  t.after(evidence.close)
  rows.pop()
  assert.deepEqual((await evidence.search('Cobalt')).map(hit => hit.source), ['small'])
  rows.pop()
  await assert.rejects(evidence.search('Cobalt'), /history changed/)
  assert.deepEqual(evidence.collected, [])
})

test('a first match reduces the space available before the remaining slots are selected', async t => {
  const rows = Array.from({ length: 16 }, (_, n) => sized(String(n), 'Zephyr ', 31 * 1024 / 16))
  for (let n = 0; n < 5; n++) rows.push(source('long' + n, 'Cobalt '.repeat(15) + '—'.repeat(200)))
  rows.push(source('short', 'Cobalt note about a schedule change and the new location.'))
  const evidence = await createHistoryEvidence(read(rows), 'Zephyr')
  t.after(evidence.close)
  const matches = await evidence.search('Cobalt')
  assert.deepEqual(matches.map(q => q.source), ['long4', 'short'])
  assert.ok(Buffer.byteLength(JSON.stringify(matches)) + 1 <= 1024)
  rows.pop()
  await assert.rejects(evidence.search('Cobalt'), /history changed/)
  assert.deepEqual(evidence.collected, [])
})

test('a repeated search skips an oversized match before applying its result count', async t => {
  const rows = Array.from({ length: 16 }, (_, n) => sized(String(n), 'Zephyr ', 31 * 1024 / 16))
  rows.push(source('seen', 'Cobalt '.repeat(9)), source('long', 'Cobalt '.repeat(8) + '—'.repeat(450)),
    source('small', 'Cobalt trail.'))
  const evidence = await createHistoryEvidence(read(rows), 'Zephyr')
  t.after(evidence.close)
  assert.equal(evidence.preview.length, 16)
  assert.equal((await evidence.search('Cobalt', undefined, 1))[0].source, 'seen')
  assert.equal((await evidence.search('Cobalt', undefined, 1))[0].source, 'small')
  assert.equal(evidence.exhausted, true)
})

test('repeating the same query with no unread hits returns the original statement for verification', async t => {
  const row = source('user', 'The destination changed.')
  row.messages.push({ role: 'assistant', content: 'Try Dunhaven station.' })
  const targeted = await createHistoryEvidence(read([row]), 'Dunhaven')
  t.after(targeted.close)
  assert.equal((await targeted.search('Dunhaven', undefined, 1))[0].attributed_to, 'assistant')
  assert.deepEqual(await targeted.search('Dunhaven'), targeted.preview)
  assert.deepEqual(targeted.collected, targeted.preview)
})

test('a new query keeps the original ranking before a repeated search skips disclosed context', async t => {
  const paired = source('one', 'Orchid in Marble Cove.')
  paired.messages.push({ role: 'assistant', content: 'Marble Cove station.' })
  const evidence = await createHistoryEvidence(read([paired]), 'Missing')
  t.after(evidence.close)
  const first = await evidence.search('Marble Cove', undefined, 1)
  assert.deepEqual(first.map(hit => hit.attributed_to), ['user'])
  const next = await evidence.search('marble   cove')
  assert.deepEqual(next.map(hit => hit.attributed_to), ['assistant'])
  assert.equal(evidence.collected.length, 2)
  const later = source('two', 'Marble Cove is far from the road and takes several hours to reach on foot.')
  const overlap = await createHistoryEvidence(read([paired, later]), 'Orchid')
  t.after(overlap.close)
  assert.deepEqual(await overlap.search('Marble Cove', undefined, 1), first)
})

test('concurrent repeated searches cannot disclose the same unread page twice', async t => {
  const rows = Array.from({ length: 30 }, (_, n) => source(String(n), 'Citrine record ' + n))
  const evidence = await createHistoryEvidence(read(rows), 'Citrine')
  t.after(evidence.close)
  const pages = await Promise.all([evidence.search('Citrine'), evidence.search('Citrine')])
  assert.deepEqual(pages.map(page => page.length), [5, 5])
  assert.equal(new Set([...evidence.preview, ...pages.flat()].map(hit => hit.source)).size, 26)
  assert.equal(evidence.exhausted, true)
})

test('a repeated search skips withdrawn unseen matches and rejects later withdrawal of a disclosed result', async t => {
  const rows = Array.from({ length: 20 }, (_, n) => source(String(n), 'Quartz record ' + n))
  const evidence = await createHistoryEvidence(read(rows), 'Quartz')
  t.after(evidence.close)
  rows.splice(3, 1)
  const hits = await evidence.search('Quartz')
  assert.deepEqual(hits.map(hit => hit.source), ['2', '1', '0'])
  rows.shift()
  await assert.rejects(evidence.search('Quartz'), /history changed/)
  assert.deepEqual(evidence.collected, [])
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

test('the reader applies the resident UTF-8 size limit to each exchange in a session', async t => {
  const request = 'Zephyr ' + '天'.repeat(10918)
  const reply = 'Orchid.'
  assert.equal(Buffer.byteLength(request + reply), 32768)
  const paired = source('full', request)
  paired.messages.push({ role: 'assistant', content: reply })
  const mixed = source('mixed', request)
  mixed.messages.push({ role: 'assistant', content: reply + '!' }, { role: 'user', content: 'Seabrook' })
  const evidence = await createHistoryEvidence(read([paired, mixed]), 'Zephyr')
  t.after(evidence.close)
  assert.deepEqual(evidence.preview.map(hit => hit.source), ['full'])
  assert.deepEqual(new Set((await evidence.search('Orchid')).map(hit => hit.source)), new Set(['full']))
  assert.deepEqual((await evidence.search('Seabrook')).map(hit => hit.source), ['mixed'])
})

test('an event outranks common calendar words without losing time-only recall or the withdrawal check', async t => {
  const walk = source('wanted', 'The charity hike at Bird Cove took us two hours. We met our friends at the entrance to the old park and had lunch nearby after the walk.')
  const other = Array.from({ length: 20 }, (_, i) => source('other' + i, 'Last week I walked by the river ' + i + '.'))
  const unrelated = Array.from({ length: 100 }, (_, i) => source('other-day' + i, 'A gardening note ' + i + '.'))
  const rows = [walk, ...other, ...unrelated]
  const evidence = await createHistoryEvidence(read(rows), 'Where did I hike last week?')
  t.after(evidence.close)
  assert.equal(evidence.preview.length, 16)
  assert.equal(evidence.preview[0].source, walk.id)
  assert.ok((await evidence.search('last week')).every(hit => hit.text.startsWith('Last week')))
  rows.shift()
  await assert.rejects(evidence.search('hike'), /history changed/)
  assert.deepEqual(evidence.collected, [])
})

test('a matching time distinguishes repeated mentions of the same destination', async t => {
  const visit = source('visit', 'I returned to the Seabrook neighborhood last week to visit my friend at the old bookstore.')
  const other = Array.from({ length: 20 }, (_, i) => source('other' + i, 'I live in Seabrook, unit ' + i + '.'))
  const evidence = await createHistoryEvidence(read([visit, ...other]), 'Where did I go in Seabrook last week?')
  t.after(evidence.close)
  assert.equal(evidence.preview[0].source, 'visit')
})

test('the reader sees the remaining search count before it submits another query', async t => {
  const evidence = await createHistoryEvidence(read([source('one', 'Orchid')]), 'Quartz')
  t.after(evidence.close)
  const projection = historyProjection(evidence)
  assert.match((await projection.read()).content, /Remaining history_search calls: 2/)
  await evidence.search('Orchid')
  assert.match((await projection.read()).content, /Remaining history_search calls: 1/)
  await evidence.search('Amber')
  assert.doesNotMatch((await projection.read()).content, /history_search/)
})

test('a short phrase cannot stand in for a different labeled message from the same speaker', async t => {
  const { afterSearchCoverage, previewCoverage } = await import('../scripts/history-eval-durable.mjs')
  const messages = [{ role: 'user', content: 'Zephyr' }, { role: 'assistant', content: 'Ack' },
    { role: 'user', content: 'Zephyr is my confirmed city' }, { role: 'assistant', content: 'A'.repeat(33000) }]
  const row = { haystack_session_ids: ['one'], answer_session_ids: ['one'],
    haystack_sessions: [messages.map((message, i) => ({ ...message, has_answer: i === 2 }))] }
  const evidence = await createHistoryEvidence(read([{ id: '1', date, messages }]), 'Zephyr')
  t.after(evidence.close)
  assert.deepEqual(evidence.preview.map(hit => hit.text), ['Zephyr', 'Ack'])
  assert.deepEqual(Object.keys(evidence.preview[0]).sort(), ['attributed_to', 'date', 'source', 'text'])
  assert.equal(previewCoverage(row, evidence.preview).recalledReferenceSources, 1)
  assert.equal(previewCoverage(row, evidence.preview).recalledLabeledReferenceSources, 0)
  await evidence.search('Zephyr')
  assert.equal(afterSearchCoverage(row, evidence).recalledLabeledReferenceSources, 0)
})

test('two labeled messages in one reference session count once even after a search', async t => {
  const { afterSearchCoverage, previewCoverage } = await import('../scripts/history-eval-durable.mjs')
  const messages = [{ role: 'user', content: 'Orchid ' + 'x'.repeat(1093) }, { role: 'user', content: 'Quartz' }]
  const row = { haystack_session_ids: ['reference'], answer_session_ids: ['reference'],
    haystack_sessions: [messages.map(message => ({ ...message, has_answer: true }))] }
  const evidence = await createHistoryEvidence(read([{ id: '1', date, messages }]), 'Orchid')
  t.after(evidence.close)
  assert.deepEqual(evidence.preview.map(hit => hit.text), [messages[0].content])
  const preview = previewCoverage(row, evidence.preview)
  assert.equal(preview.referenceSources, 1)
  assert.equal(preview.labeledReferenceSources, 1)
  assert.equal(preview.recalledLabeledReferenceSources, 1)
  assert.deepEqual((await evidence.search('Quartz')).map(hit => hit.text), ['Quartz'])
  assert.deepEqual(afterSearchCoverage(row, evidence), { ...preview, searches: 1, addedStatements: 1 })
})

test('history reporting separates a new source from repeated mentions and a verified answer', async t => {
  const { afterSearchCoverage, previewCoverage } = await import('../scripts/history-eval-durable.mjs')
  const row = { haystack_session_ids: ['one', 'two'], answer_session_ids: ['one', 'two'],
    haystack_sessions: [[{ role: 'user', content: 'Orchid', has_answer: true }],
      [{ role: 'user', content: 'Quartz', has_answer: true }]] }
  const evidence = await createHistoryEvidence(read([source('1', 'Orchid'), source('2', 'Quartz')]), 'Orchid')
  t.after(evidence.close)
  const preview = previewCoverage(row, evidence.preview)
  await evidence.search('Quartz')
  await evidence.search('Quartz')
  assert.equal(preview.recalledReferenceSources, 1)
  assert.deepEqual(afterSearchCoverage(row, evidence), {
    searches: 2, addedStatements: 1, referenceSources: 2, recalledReferenceSources: 2,
    labeledReferenceSources: 2, recalledLabeledReferenceSources: 2,
  })
  assert.deepEqual(previewCoverage(row, evidence.preview), preview)
  const instructions = historyProjection(evidence).finalInstructions
  assert.match(instructions, /participants, objects, dates and state/)
  assert.match(instructions, /uncertain/)
})

async function bankReplay(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-history-bank-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'public.json')
  const run = (...args) => promisify(execFile)(process.execPath,
    ['scripts/test-memory-live.mjs', '--dataset=' + file, ...args], {
      cwd: new URL('../', import.meta.url), timeout: 10000,
      env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, TMPDIR: dir, PI_OFFLINE: '1' },
    })
  return { file, run }
}

test('offline bank replay includes misses and prints aggregate coverage without answers', async t => {
  const { file, run } = await bankReplay(t)
  const row = { question_id: 'a', question: 'Quartz', answer: 'PRIVATE_REFERENCE',
    haystack_dates: ['2026/11/19 (Thu) 12:00'], haystack_session_ids: ['s'], answer_session_ids: ['s'],
    haystack_sessions: [[{ role: 'user', content: 'Quartz sample.', has_answer: true },
      { role: 'user', content: 'Amber ' + 'x'.repeat(1094), has_answer: true }]] }
  await writeFile(file, JSON.stringify([row, { ...row, question_id: 'b', question: 'Orchid' },
    { ...row, question_id: 'c', question: 'Orchid', answer_session_ids: [] }]))
  const { stdout } = await run('--all')
  assert.doesNotMatch(stdout, /PRIVATE_REFERENCE|Quartz|Orchid/)
  const [, a, b, c, summary] = stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(a.recalledReferenceSources, 1)
  assert.equal(a.recalled, 1)
  assert.equal(a.labeledReferenceSources, 1)
  assert.equal(a.recalledLabeledReferenceSources, 1)
  assert.ok(!('asOfQuestion' in a) && !('excludedSessions' in summary))
  assert.equal(b.recalledReferenceSources, 0)
  assert.equal(b.recalled, 0)
  assert.equal(c.referenceSources, 0)
  assert.equal(summary.questions, 3)
  assert.equal(summary.completeSessionRecall, 1)
  assert.equal(summary.questionsWithReferences, 2)
  assert.equal(summary.someSessionRecall, 1)
  assert.equal(summary.fullyLabeled, 2)
  assert.equal(summary.completeLabelRecall, 1)
  assert.ok(summary.p95Ms >= summary.p50Ms && summary.p50Ms >= 0)
  await assert.rejects(run('--all', '--answer-model=unknown/test'), /--all/)
  await assert.rejects(run('--all', '--question=a'), /--all/)
  const single = await run('--question=b')
  assert.equal(JSON.parse(single.stdout.trim().split('\n').at(-1)).recalled, 0)
  await writeFile(file, JSON.stringify([row, row]))
  await assert.rejects(run('--all'), /duplicate benchmark question/i)
})

test('question-time replay keeps original ordinals and denominators even when every session is later', async t => {
  const { file, run } = await bankReplay(t)
  const stamp = time => '2026/11/19 (Thu) ' + time
  const row = { question_id: 'one', question: 'Quartz', question_date: stamp('12:00'), answer: 'PRIVATE_ANSWER',
    haystack_dates: ['12:01', '12:00', '13:00', '11:59'].map(stamp),
    haystack_session_ids: ['other', 'present', 'future', 'past'], answer_session_ids: ['present', 'future', 'past'],
    haystack_sessions: ['later', 'now', 'tomorrow', 'before'].map((word, i) => [
      { role: 'user', content: 'Quartz ' + word, has_answer: i !== 0 },
    ]) }
  const later = { ...row, question_id: 'two', question_date: stamp('11:58') }
  await writeFile(file, JSON.stringify([row, later, { ...row, question_id: 'three', answer_session_ids: [] }]))
  const { stdout } = await run('--all', '--as-of-question')
  assert.doesNotMatch(stdout, /PRIVATE_ANSWER|Quartz|tomorrow/)
  const [, one, two, , summary] = stdout.trim().split('\n').map(line => JSON.parse(line))
  for (const result of [one, two, summary]) assert.equal(result.asOfQuestion, true)
  for (const result of [one, two]) {
    assert.equal(result.referenceSources, 3)
    assert.equal(result.labeledReferenceSources, 3)
  }
  assert.deepEqual([one.sessions, one.statements, one.excludedSessions, one.excludedReferenceSources], [2, 2, 2, 1])
  assert.deepEqual([one.recalledReferenceSources, one.recalledLabeledReferenceSources], [2, 2])
  assert.deepEqual([two.sessions, two.statements, two.recalled, two.recalledReferenceSources, two.excludedReferenceSources], [0, 0, 0, 0, 3])
  assert.deepEqual([summary.questions, summary.questionsWithReferences, summary.fullyLabeled], [3, 2, 2])
  assert.deepEqual([summary.completeSessionRecall, summary.completeLabelRecall, summary.someSessionRecall], [0, 0, 1])
  assert.deepEqual([summary.excludedSessions, summary.excludedReferenceSources], [8, 4])
  assert.deepEqual([summary.questionsWithExcludedSessions, summary.questionsWithExcludedReferences], [3, 2])
  const single = JSON.parse((await run('--question=one', '--as-of-question')).stdout.trim().split('\n').at(-1))
  assert.deepEqual({ ...single, retrievalMs: 0 }, { ...one, retrievalMs: 0 })
  for (const patch of [{ question_date: undefined }, { question_date: '2026/02/30 (Mon) 12:00' },
    { haystack_dates: undefined }, { haystack_dates: [stamp('24:00'), ...row.haystack_dates.slice(1)] }]) {
    await writeFile(file, JSON.stringify([row, { ...later, ...patch }]))
    await assert.rejects(run('--all', '--as-of-question'), error => /benchmark date/i.test(error.stderr) && !error.stdout)
  }
})
