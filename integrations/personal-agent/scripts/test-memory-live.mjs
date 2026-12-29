import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { createHistoryEvidence } from '../src/history-evidence.mjs'
import { createSAG2 } from '../src/sag2.mjs'
import { createMemoryStore } from '../src/memory.mjs'
import { ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent'
import { withOpenDeskOSClient } from '../src/model-client-identity.mjs'
import { answerDeadlineMs, evaluateHistoryQuestion, previewCoverage } from './history-eval-durable.mjs'

const { values } = parseArgs({ options: {
  dataset: { type: 'string' }, question: { type: 'string' },
  'answer-model': { type: 'string' }, 'answer-timeout-ms': { type: 'string' },
} })
if (!values.dataset || !values.question || values['answer-model'] !== undefined && !/^[^/\s]+\/\S+$/.test(values['answer-model'])) {
  throw Error('Select a public LongMemEval dataset and question ID. For generation, select --answer-model=provider/id.')
}
if (!values['answer-model'] && values['answer-timeout-ms'] !== undefined) throw Error('An answer timeout requires --answer-model.')
const timeoutMs = answerDeadlineMs(values['answer-timeout-ms'])
const input = JSON.parse(await readFile(values.dataset, 'utf8'))
const row = input.find(row => row.question_id === values.question)
assert(row, 'Unknown benchmark question')
const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'odk-history-acceptance-')))
let db = createSAG2({ stateDir })
const openNotes = () => createMemoryStore({ scope: db.scope(stateDir, 'notes'), stateDir })
let evidence
try {
  const notes = openNotes()
  notes.beginTurn('remember drink: oolong tea after lunch')
  await notes.update({ category: 'drink', value: 'oolong tea after lunch' })
  assert.equal((await notes.search('what tea after lunch?')).entries[0].value, 'oolong tea after lunch')
  notes.beginTurn('remember drink: water after lunch')
  await notes.update({ category: 'drink', value: 'water after lunch' })
  db.close()
  db = createSAG2({ stateDir })
  const reopened = openNotes()
  assert.deepEqual(JSON.parse(await reopened.read()), { drink: 'water after lunch' })
  reopened.beginTurn('forget drink')
  await reopened.forget({ category: 'drink' })
  db.close()
  db = createSAG2({ stateDir })
  assert.deepEqual(JSON.parse(await openNotes().read()), {})
  console.log(JSON.stringify({ notes: 'save, search, update, delete and restart passed' }))

  // Only public dated statements enter the reader. Source labels can encode
  // answer information, so map opaque ordinals back to those labels after recall.
  assert.equal(row.haystack_dates.length, row.haystack_sessions.length)
  assert.equal(row.haystack_session_ids.length, row.haystack_sessions.length)
  const sources = row.haystack_dates.map((raw, index) => {
    const parts = /^(\d{4})\/(\d{2})\/(\d{2}) \(\w{3}\) (\d{2}):(\d{2})$/.exec(raw)
    assert(parts, 'Unknown benchmark date format')
    const date = `${parts[1]}-${parts[2]}-${parts[3]}T${parts[4]}:${parts[5]}:00Z`
    assert(Number.isFinite(Date.parse(date)), 'Invalid benchmark date')
    const id = String(index + 1)
    const messages = row.haystack_sessions[index].map(({ role, content }) => ({ role, content }))
    return { id, session: id, date, messages }
  }).sort((a, b) => a.date.localeCompare(b.date))
  const snapshot = { generation: 'benchmark', sources }
  const statements = sources.reduce((sum, source) => sum + source.messages.length, 0)
  const started = performance.now()
  evidence = await createHistoryEvidence(async () => snapshot, row.question)
  const { preview } = evidence
  const retrievalMs = performance.now() - started
  assert(statements > 0 && preview.length > 0)
  const output = {
    questionId: row.question_id, sessions: sources.length, statements, recalled: preview.length, retrievalMs,
    ...previewCoverage(row, preview),
  }
  if (values['answer-model']) {
    const answerStarted = performance.now()
    const modelRuntime = withOpenDeskOSClient(await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, signal: AbortSignal.timeout(45000) }))
    try {
      const evaluation = await evaluateHistoryQuestion({ cwd: stateDir, modelRuntime, settingsManager: SettingsManager.create(stateDir),
        selected: values['answer-model'], evidence, question: row.question, questionDate: row.question_date, timeoutMs }, row.answer)
      Object.assign(output, evaluation)
      if (evaluation.answerStatus !== 'complete') process.exitCode = 1
      output.model = values['answer-model']
      output.reference = row.answer
      output.answerMs = performance.now() - answerStarted
    } finally { await modelRuntime.dispose() }
  }
  console.log(JSON.stringify(output))
} finally {
  evidence?.close()
  try { db.close() } finally { await rm(stateDir, { recursive: true, force: true }) }
}
