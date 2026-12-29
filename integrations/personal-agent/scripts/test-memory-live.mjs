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
import { afterSearchCoverage, answerDeadlineMs, evaluateHistoryQuestion, previewCoverage } from './history-eval-durable.mjs'

const { values } = parseArgs({ options: {
  dataset: { type: 'string' }, question: { type: 'string' }, all: { type: 'boolean' }, 'as-of-question': { type: 'boolean' },
  'answer-model': { type: 'string' }, 'answer-timeout-ms': { type: 'string' },
} })
if (values.all && (values.question !== undefined || values['answer-model'] !== undefined)) {
  throw Error('Use --all for local retrieval only. Select one --question for a model request.')
}
if (!values.dataset || (!values.all && !values.question) || values['answer-model'] !== undefined && !/^[^/\s]+\/\S+$/.test(values['answer-model'])) {
  throw Error('Select a public LongMemEval dataset and question ID. For generation, select --answer-model=provider/id.')
}
if (!values['answer-model'] && values['answer-timeout-ms'] !== undefined) throw Error('An answer timeout requires --answer-model.')
const timeoutMs = answerDeadlineMs(values['answer-timeout-ms'])
const input = JSON.parse(await readFile(values.dataset, 'utf8'))
const rows = values.all ? input : input.filter(row => row.question_id === values.question)
assert(rows.length && new Set(rows.map(row => row.question_id)).size === rows.length, 'Unknown or duplicate benchmark question')
// Validate the whole selection before emitting scores or opening a model.
const asOfQuestion = values['as-of-question']
const questions = rows.map(row => {
  assert(Array.isArray(row.haystack_dates) && row.haystack_dates.length === row.haystack_sessions.length, 'Missing benchmark dates')
  assert.equal(row.haystack_session_ids.length, row.haystack_sessions.length)
  return { row, dates: row.haystack_dates.map(benchmarkDate), cutoff: asOfQuestion ? benchmarkDate(row.question_date) : undefined }
})
const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'odk-history-acceptance-')))
let db = createSAG2({ stateDir })
const openNotes = () => createMemoryStore({ scope: db.scope(stateDir, 'notes'), stateDir })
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

  const reports = []
  for (const question of questions) {
    const output = await evaluate(question)
    reports.push(output)
    console.log(JSON.stringify(output))
  }
  if (values.all) {
    const scorable = reports.filter(r => r.referenceSources > 0)
    const times = reports.map(row => row.retrievalMs).sort((a, b) => a - b)
    const percentile = fraction => times[Math.ceil(times.length * fraction) - 1]
    console.log(JSON.stringify({
      questions: reports.length,
      questionsWithReferences: scorable.length,
      completeSessionRecall: scorable.filter(r => r.recalledReferenceSources === r.referenceSources).length,
      someSessionRecall: scorable.filter(r => r.recalledReferenceSources > 0).length,
      fullyLabeled: scorable.filter(r => r.labeledReferenceSources === r.referenceSources).length,
      completeLabelRecall: scorable.filter(r => r.recalledLabeledReferenceSources === r.referenceSources).length,
      ...(asOfQuestion && {
        asOfQuestion,
        excludedSessions: reports.reduce((sum, r) => sum + r.excludedSessions, 0),
        excludedReferenceSources: reports.reduce((sum, r) => sum + r.excludedReferenceSources, 0),
        questionsWithExcludedSessions: reports.filter(r => r.excludedSessions > 0).length,
        questionsWithExcludedReferences: reports.filter(r => r.excludedReferenceSources > 0).length,
      }),
      p50Ms: percentile(0.5), p95Ms: percentile(0.95),
    }))
  }
} finally {
  try { db.close() } finally { await rm(stateDir, { recursive: true, force: true }) }
}

function benchmarkDate(raw) {
  const parts = typeof raw === 'string' && /^(\d{4})\/(\d{2})\/(\d{2}) \((\w{3})\) (\d{2}):(\d{2})$/.exec(raw)
  assert(parts, 'Missing or invalid benchmark date')
  const date = `${parts[1]}-${parts[2]}-${parts[3]}T${parts[5]}:${parts[6]}:00Z`
  const time = new Date(date)
  assert(Number.isFinite(time.getTime()) && time.toISOString() === date.replace('Z', '.000Z')
    && time.toUTCString().startsWith(parts[4]), 'Invalid benchmark date')
  return date
}

async function evaluate({ row, dates, cutoff }) {
  // Preserve original ordinals. The preview and every follow-up share this snapshot.
  const sources = dates.flatMap((date, index) => {
    if (cutoff && date > cutoff) return []
    const id = String(index + 1)
    const messages = row.haystack_sessions[index].map(({ role, content }) => ({ role, content }))
    return [{ id, session: id, date, messages }]
  }).sort((a, b) => a.date.localeCompare(b.date))
  const snapshot = { generation: 'benchmark', sources }
  const statements = sources.reduce((sum, source) => sum + source.messages.length, 0)
  const started = performance.now()
  const evidence = await createHistoryEvidence(async () => snapshot, row.question)
  try {
    const { preview } = evidence
    const retrievalMs = performance.now() - started
    assert(statements > 0 || (cutoff && dates.length && !sources.length))
    const output = {
      questionId: row.question_id, sessions: sources.length, statements, recalled: preview.length, retrievalMs,
      ...previewCoverage(row, preview),
    }
    if (cutoff) {
      // Only scoring sees labels. Keep excluded references in the original denominators.
      const excluded = new Set(row.haystack_session_ids.filter((_, i) => dates[i] > cutoff))
      output.asOfQuestion = true
      output.excludedSessions = dates.length - sources.length
      output.excludedReferenceSources = [...new Set(row.answer_session_ids)].filter(id => excluded.has(id)).length
    }
    if (values['answer-model']) {
      const answerStarted = performance.now()
      const modelRuntime = withOpenDeskOSClient(await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, signal: AbortSignal.timeout(45000) }))
      try {
        const evaluation = await evaluateHistoryQuestion({ cwd: stateDir, modelRuntime, settingsManager: SettingsManager.create(stateDir),
          selected: values['answer-model'], schemaModel: process.env.ODK_PI_JSON_SCHEMA_MODEL,
          evidence, question: row.question, questionDate: row.question_date, timeoutMs }, row.answer)
        Object.assign(output, evaluation, { afterSearch: afterSearchCoverage(row, evidence) })
        if (evaluation.answerStatus !== 'complete') process.exitCode = 1
        output.model = values['answer-model']
        output.reference = row.answer
        output.answerMs = performance.now() - answerStarted
      } finally { await modelRuntime.dispose() }
    }
    return output
  } finally { evidence.close() }
}
