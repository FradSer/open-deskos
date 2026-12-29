import { feedbackFor, feedbackPending } from './proactive-feedback-memory.mjs'
import { checkAlternatives, normalizeAdvice } from './alma-suggestions.mjs'
import { visibleUiText, validateSuggestionUI, walkUi } from './openui-contract.mjs'
import { scheduledRideDetails } from './intents.mjs'
import { randomUUID } from 'node:crypto'
import {privateRule,privateEventReceiptKey} from './private-proposal-sources.mjs'
import { generationKey, identifyCandidate, observationKey, readOnlyTopic, sameOccurrence } from './proactive-lifecycle.mjs'
import { judgmentFailureRecord, projectJudgmentDiagnostic } from '../errors.mjs'

const KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/
// Unresolved prompt/secret templates ({{x}}, ${x}, {%x%}, {x}) never name a host key.
const TEMPLATE_MARKER = /[{}]/
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => keys.includes(k))
const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max && !/[\x00-\x08]/.test(value)
const TECHNICAL_DETAIL = /sha[\s_-]*256|[0-9a-f]{32,}/i

/** Preserve the stable diagnostic code when a candidate has no Advice text. */
class MissingAdviceError extends Error {
  constructor() { super('Invalid generated suggestion: advice is required'); this.code = 'advice_required' }
}

function readingUnit({ field, value }) {
  if (typeof value !== 'number') return ''
  const name = String(field ?? '').split('.').at(-1)
  if (['temperatureC', 'lowC', 'highC'].includes(name)) return '°C'
  return name?.endsWith('Percent') ? '%' : ''
}

/**
 * The model sees only what it needs to write a candidate. Host bookkeeping and
 * per-observation metadata repeated on every row stay with the host; a reading's
 * shared state and time are declared once on its topic. The host keeps the full
 * input for validation and the scoped investigation tool.
 */
export function modelInput(input) {
  const { topics, formatCorrection, ...rest } = input ?? {}
  if (!Array.isArray(topics)) return input
  const projected = topics.map(topic => {
    const { cacheKey, observationKey, episodeSequence, urgent, delivery, at, intentCondition, scheduledRide, evidence, ...keep } = topic
    const rows = Array.isArray(evidence) ? evidence : []
    const state = rows[0]?.state
    const measuredAt = rows[0]?.measuredAt
    const uniform = rows.length > 0 && rows.every(row => row.state === state && row.measuredAt === measuredAt)
    return { ...keep,
      ...(keep.intentPreview === true && intentCondition ? { intentConditionMet: true } : {}),
      ...(uniform && state !== undefined ? { state } : {}),
      ...(uniform && measuredAt !== undefined ? { measuredAt } : {}),
      evidence: rows.map(row => {
        const { ruleId, ...reading } = row
        if (uniform) {
          delete reading.state
          delete reading.measuredAt
        }
        const unit = readingUnit(row)
        if (unit) reading.unit = unit
        return reading
      }) }
  })
  return { ...rest, topics: projected, ...(formatCorrection ? { formatCorrection } : {}) }
}

const normalize = value => value.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '').toLowerCase()

// Compare signed measurements in the evidence and the UI without changing
// the model's displayed text. Number() recognizes only the ASCII signs.
const numericSigns = value => value.replace(/[−－]/g, '-').replace(/＋/g, '+')

// Canonical numeric value from one token. Times (14:00) stay whole; thousands
// separators and decimal points are normalized; sign and exponent are kept.
function canonicalNumber(token) {
  const text = token.replace(/\s/g, '')
  if (/^[+-]?\d{1,2}:\d{2}(?::\d{2})?$/.test(text)) return text
  const cleaned = text.replace(/,(?=\d{3}(\D|$))/g, '').replace(/,(?=\d+$)/, '.')
  const n = Number(cleaned)
  return Number.isFinite(n) ? String(n) : null
}

// Host-issued ground values: numbers and ISO timestamps that an observation
// actually holds. Free prose, labels, badges and headings are presentation, not
// measured claims; they stay outside this binding.
function evidenceGrounds(entry) {
  const out = new Set()
  const collect = value => {
    if (typeof value === 'number' && Number.isFinite(value)) { out.add(String(value)); return }
    if (typeof value === 'boolean') { return }
    if (typeof value === 'string') {
      for (const token of numericSigns(value).match(/[+-]?\d[\d,.:]*/g) ?? []) {
        const n = canonicalNumber(token)
        if (n) out.add(n)
      }
      const trimmed = value.trim()
      if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(trimmed)) out.add(normalize(trimmed))
      return
    }
    if (value && typeof value === 'object') for (const item of Object.values(value)) collect(item)
  }
  collect(entry?.value)
  return out
}

function validateReadingUnits(ui, cited) {
  const sources = cited.map(entry => ({ unit: readingUnit(entry), values: evidenceGrounds(entry) }))
  if (!sources.some(source => source.unit)) return
  walkUi(ui, node => {
    if (node.type !== 'Reading' && node.type !== 'Metric') return
    const measurement = /^([+-]?\d+(?:[.,]\d+)?)\s*(°\s*C|℃|摄氏度|[%％])$/i.exec(numericSigns(node.props.value.trim()))
    if (!measurement) return
    const [, value, explicitUnit] = measurement
    const number = canonicalNumber(value)
    const units = new Set(sources.filter(source => source.values.has(number)).map(source => source.unit))
    const displayed = /[%％]/.test(explicitUnit) ? '%' : '°C'
    if (units.size && !units.has('') && !units.has(displayed)) throw Error('Card states a unit no cited observation supplies')
  })
}

// Canonical numeric or timestamp tokens that the owner can read as measurements.
function visibleClaims(strings) {
  const numbers = new Set(), times = new Set()
  for (const text of strings) {
    for (const token of numericSigns(String(text)).match(/[+-]?\d[\d,.:]*/g) ?? []) {
      const n = canonicalNumber(token)
      if (n) numbers.add(n)
    }
    const value = String(text).trim()
    if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) times.add(normalize(value))
  }
  return { numbers, times }
}

function validateCardText(s, evidence) {
  const text = s.ui ? visibleUiText(s.ui) : []
  const grounds = new Set(evidence.flatMap(entry => [...evidenceGrounds(entry)]))
  // OwnerStep is model-authored but excluded from visibleUiText. Bind it too.
  const shown = visibleClaims([s.advice, s.nextStep ?? '', ...text])
  for (const n of shown.numbers) if (!grounds.has(n)) {
    throw Object.assign(Error('Card states a number no cited observation supplies'), { code: 'unsupported_number' })
  }
  for (const t of shown.times) if (!grounds.has(t)) throw Error('Card states a time no cited observation supplies')
  return text
}

// Required disclosures belong to the source. The model owns the wording
// and layout of the remaining content, including its read-only next step.
function validateDisclosures(ids, cited, values) {
  for (const id of ids ?? []) {
    const fact = cited.find(row => row.id === id)
    if (!fact || values.filter(value => value === fact.value).length !== 1) {
      throw Error('Required display fact must be cited and shown exactly once')
    }
  }
}

/** OpenUI owns the tree; the host validates only its visible claims before publication. */
export function validateGeneratedBatch(raw, topics, maxCandidates) {
  if (!exact(raw, ['suggestions']) || !Array.isArray(raw.suggestions) || raw.suggestions.length > maxCandidates || Buffer.byteLength(JSON.stringify(raw)) > 16384) throw Error('Invalid generated suggestions')
  if (topics.some(topic => topic.scheduledRide && raw.suggestions.filter(suggestion => suggestion?.topicId === topic.id).length > 1)) {
    throw Error('Duplicate ride reminder')
  }
  const seen = new Set()
  return raw.suggestions.map(s => {
    if (s && typeof s === 'object' && !Array.isArray(s) && (typeof s.advice !== 'string' || !s.advice.trim())) throw new MissingAdviceError()
    const topic = topics.find(t => t.id === s.topicId)
    const key = `${s.topicId}:${s.key}`
    const intent = topic?.intentPreview === true
    const action = !intent && topic?.actions?.find(action => action.id === s.actionId)
    if (!exact(s, ['topicId', 'key', 'advice', intent ? 'nextStep' : 'actionId', 'evidenceIds', 'ui']) || !topic || typeof s.key !== 'string' || TEMPLATE_MARKER.test(s.key) || !KEY.test(s.key) || seen.has(key) || !text(s.advice, 400) || TECHNICAL_DETAIL.test(s.advice)
      || (intent ? !text(s.nextStep, 240) || /[\x00-\x1f\x7f]/.test(s.nextStep) || TECHNICAL_DETAIL.test(s.nextStep) : typeof s.actionId !== 'string' || !action)
      || !Array.isArray(s.evidenceIds) || !s.evidenceIds.length || s.evidenceIds.length > 8 || new Set(s.evidenceIds).size !== s.evidenceIds.length || !s.evidenceIds.every(id => topic.evidence.some(e => e.id === id))) throw Error('Invalid generated suggestion')
    // A frame carries at most eight facts. The observation key still binds
    // confirmation to the complete set, including fields omitted here.
    const cited = topic.evidence.filter(entry => s.evidenceIds.includes(entry.id))
    const evidence = topic.intentCondition || topic.evidence.length > 8 ? cited : topic.evidence
    if (s.ui) {
      validateSuggestionUI(s)
      walkUi(s.ui, node => {
        if (node.type === 'OptionSet') checkAlternatives(node.children ?? node.props.children)
      })
      validateReadingUnits(s.ui, cited)
    }
    const uiText = validateCardText(s, evidence)
    if (s.ui) validateDisclosures(topic.requiredEvidenceIds, cited, uiText)
    seen.add(key)
    return { ...s, nextStep: intent ? s.nextStep : action.label,
      evidence: evidence.map(entry => ({ ...entry })), uiText }
  })
}

/** Generation proposes; host validation binds facts; the watch separately schedules attention. */
export async function pollGenerated(watch, trigger, context, rules = watch.rules(), budget = watch.config.maxGenerationCalls ?? 4) {
  const interactionRevision = watch.interactionRevision
  const current = () => !watch.closed && !watch.responding && interactionRevision === watch.interactionRevision
  const revisions = new Map()
  const versions = new Map(rules.map(rule => [rule.id, JSON.stringify(rule)]))
  const topicCurrent = id => watch.rules().some(rule => rule.id === id && versions.get(id) === JSON.stringify(rule))
    && revisions.get(id)?.every(([source, revision]) => (watch.sourceRevisions.get(source) ?? 0) === revision)
  const topics = [], codingReceipts = [], localEvidence = new Map()
  let evidenceIndex = 0, cachedTopics = 0, generationCalls = 0
  const auditGeneration = record => {
    try { watch.onGeneration({ trigger: trigger.kind, at: new Date(watch.now()).toISOString(), ...record, generationCalls }) } catch { /* Diagnostics cannot change generation state. */ }
  }
  for (const rule of rules) {
    if (rule.intentRevision && watch.intents?.awaitingEvidence?.(rule.id)) continue
    if (rule.scheduledRide && !watch.intents?.canGenerate(watch, rule)) continue
    const dependencies = rule.coding ? [`pi-tasks.${rule.coding.target}`] : (rule.observations ?? rule.conditions).map(o => o.readingId)
    if (trigger.kind === 'service_push' && !dependencies.some(id => trigger.readingIds.includes(id))) continue
    revisions.set(rule.id, dependencies.map(source => [source, watch.sourceRevisions.get(source) ?? 0]))
    if (watch.config.suppressed.includes(rule.id) || (watch.config.snoozed[rule.id] ?? 0) > watch.now()) {
      watch.clearGenerationFailure(rule.id); continue
    }
    if (privateRule(rule) && (watch.privateSources?.shouldGenerate?.(rule) === false
      || watch.privateHandledEvents.has(privateEventReceiptKey(rule.privateSourceId,rule.privateEventKey)))) continue
    const readOnly = readOnlyTopic(rule)
    const actions = readOnly ? [] : watch.availableActions(rule)
    if (!readOnly && !actions.length) {
      delete watch.generationCache[rule.id]
      watch.clearGenerationFailure(rule.id)
      for (const p of watch.proposals) if (p.ruleId === rule.id && p.status === 'pending' && p.action !== null) p.status = 'expired'
      continue
    }
    let evidence, retainedEvidence
    if (rule.coding) {
      try {
        const identities = await watch.codingIdentities(rule)
        // Keep the source order. Previously offered turns refresh their
        // existing message only when no new completion is waiting.
        const waiting = [], retained = []
        for (const identity of identities) {
          const facts = await watch.codingEvidence(rule, identity)
          if (!current()) return
          if (!facts || !watch.fresh({ evidence: facts })) continue
          const batch = watch.pendingCoding(rule, identity) ? waiting : retained
          batch.push({ rule, identity, evidence: facts })
        }
        if (waiting.length && retained.length) retainedEvidence = retained.flatMap(r => r.evidence)
        evidence = []
        for (const receipt of waiting.length ? waiting : retained) {
          if (evidence.length + receipt.evidence.length > 8) break
          evidence.push(...receipt.evidence)
          codingReceipts.push(receipt)
        }
        if (!evidence.length) evidence = null
      } catch { evidence = null }
    } else evidence = await watch.evidence(rule)
    if (!current()) return
    if (!topicCurrent(rule.id)) continue
    if (!evidence) {
      for (const p of watch.proposals) if (p.ruleId === rule.id && p.status === 'pending') p.status = 'expired'
      delete watch.generationCache[rule.id]
      watch.clearGenerationFailure(rule.id)
      continue
    }
    const observed = observationKey(evidence)
    const previousEpisode = watch.observationEpisodes[rule.id]
    const episodeSequence = previousEpisode ? previousEpisode.sequence + Number(previousEpisode.key !== observed) : 0
    if (!Number.isSafeInteger(episodeSequence)) {
      watch.failedGeneration.add(rule.id)
      watch.generationError = '建议事件容量已满；请更新主题配置。已有记录已保留。'
      continue
    }
    watch.observationEpisodes[rule.id] = { key: observed, sequence: episodeSequence }
    for (const p of watch.proposals) if (p.ruleId === rule.id && p.status === 'pending') {
      // A different batch can replace a fresh offer only after successful generation.
      const source = retainedEvidence && p.evidence.every(old => retainedEvidence.some(e => e.readingId === old.readingId))
        ? retainedEvidence : evidence
      const freshEvidence = p.evidence.map(old => source.find(e => e.readingId === old.readingId && e.field === old.field))
      const sameValues = freshEvidence.every(Boolean) && observationKey(p.evidence) === observationKey(freshEvidence)
      if (!sameValues || (source === evidence && p.observationKey && p.observationKey !== observed)) p.status = 'expired'
      else p.evidence = freshEvidence.map((fresh, i) => ({ ...fresh, ...(p.evidence[i].id ? { id: p.evidence[i].id } : {}) }))
    }
    const feedbackMemory = rule.localCondition ? undefined : await feedbackFor(watch, rule)
    if (!current()) return
    if (!topicCurrent(rule.id)) continue
    const cacheVersion = 'model-selection-v6'
    const cacheKey = generationKey([cacheVersion, feedbackMemory, actions.map(({ id, label }) => ({ id, label })), JSON.stringify(rule), observed, episodeSequence, context.local.date,
      rule.delivery === 'routine' ? context.local.time >= rule.at : null, context.quiet])
    const cached = watch.generationCache[rule.id]
    const interval = watch.config.generationIntervalMs ?? 300000
    if (cached?.key === cacheKey && watch.now() >= cached.at && watch.now() - cached.at < interval) {
      cachedTopics++
      continue
    }
    // Older files grant permission to test the owner's conditions locally.
    // The provider may use the goal and outcome, never the readings or parameters.
    if (rule.localCondition) localEvidence.set(rule.id, evidence)
    const observations = rule.localCondition ? [{ field: 'ownerConditionMet', value: true }] : evidence
    const rows = observations.map(e => ({ id: `e${evidenceIndex++}`, ...e }))
    topics.push({ id: rule.id, goal: rule.goal,
      ...(readOnly ? { intentPreview: true } : { actions: actions.map(({ id, label }) => ({ id, label })) }),
      ...(rule.intentCondition ? { intentCondition: rule.intentCondition } : {}),
      ...(rule.localCondition ? { ownerConditionMet: true } : {}),
      ...(privateRule(rule) ? { sourceSnapshot: watch.privateSources.snapshot(rule) } : {}),
      ...(feedbackMemory ? { feedbackMemory } : {}), urgent: rule.urgent, delivery: rule.delivery, ...(rule.at ? { at: rule.at } : {}),
      ...(rule.scheduledRide ? { scheduledRide: true, requiredEvidenceIds: scheduledRideDetails(rows).map(row => row.id) } : {}),
      observationKey: observed, episodeSequence, cacheKey, evidence: rows })
  }
  if (!current()) return
  // Adapted from yetone/alma 3bf6b2f674418c2fb5240bb81598e7f439d32ed7,
  // server-go/internal/threadbriefs/pipeline.go enqueue/drain. See ../agent-tasks/ALMA-LICENSE.
  // Queue identities only. A heartbeat revisits every topic with current evidence.
  const ready = new Map(topics.map(topic => [topic.id, topic]))
  if (trigger.kind === 'heartbeat') {
    for (const id of watch.queuedTopics) if (!ready.has(id)) watch.queuedTopics.delete(id)
  }
  if (!topics.length) {
    if (cachedTopics) auditGeneration({ phase: 'cached', candidates: 0, topics: [], cachedTopics, budget })
    watch.emit(); return
  }
  for (const id of ready.keys()) watch.queuedTopics.add(id)
  const recentFor = selected => watch.proposals.filter(p => !p.privateData && p.ruleVersion === versions.get(p.ruleId)
    && selected.some(t => t.id === p.ruleId && !t.scheduledRide && !t.sourceSnapshot)).slice(-16)
    .map(({ ruleId, subject, advice, status, presented, feedback }) => ({ ruleId, key: subject.split(':').slice(1).join(':'), advice, status, presented, ...(feedback ? { feedback } : {}) }))
  const inputFor = selected => {
    const local = selected.some(t => t.ownerConditionMet)
    return { trigger: local ? { kind: trigger.kind, readingIds: [] } : trigger,
      context, topics: selected.map(({ sourceSnapshot, ...topic }) => topic),
      recent: local ? [] : recentFor(selected), maxCandidates: watch.config.maxCandidates ?? 8, signal: watch.controller.signal }
  }
  const fits = selected => Buffer.byteLength(JSON.stringify({ ...inputFor(selected), signal: undefined })) <= 32768
  const batches = []
  let batch = []
  for (const id of watch.queuedTopics) {
    const topic = ready.get(id)
    if (!topic) continue
    if (!fits([topic])) {
      watch.queuedTopics.delete(id)
      watch.failedGeneration.add(id)
      watch.generationError = '部分建议生成暂不可用。'
      continue
    }
    if (topic.scheduledRide || Object.hasOwn(topic, 'sourceSnapshot') || watch.isolatedTopics.has(topic.id)) {
      if (batch.length) { batches.push(batch); batch = [] }
      batches.push([topic])
      continue
    }
    if (batch.length && (batch[0].ownerConditionMet !== topic.ownerConditionMet
      || Boolean(batch[0].intentCondition) !== Boolean(topic.intentCondition) || !fits([...batch, topic]))) { batches.push(batch); batch = [] }
    batch.push(topic)
  }
  if (batch.length) batches.push(batch)
  let attempts = 0
  const fail = selected => {
    const applicable = selected.filter(t => topicCurrent(t.id))
    if (!applicable.length) return
    for (const topic of applicable) watch.failedGeneration.add(topic.id)
    watch.generationError = '部分建议生成暂不可用；其他建议仍可查看。'
  }
  const complete = async (selected, candidates) => {
    if (!current()) return
    const active = selected.filter(t => topicCurrent(t.id))
    for (const t of active) {
      watch.failedGeneration.delete(t.id)
      watch.isolatedTopics.delete(t.id)
      watch.generationCache[t.id] = { key: t.cacheKey, at: watch.now() }
    }
    if (!watch.failedGeneration.size) watch.generationError = ''
    const selectedProposals = []
    for (const candidate of candidates.filter(c => topicCurrent(c.ruleId))) {
      if (candidate.privateData === true && !await watch.privateSources?.validate(candidate.sourceSnapshot,watch.controller.signal)) continue
      if (!current()) return
      if (!topicCurrent(candidate.ruleId)) continue
      let existing = watch.proposals.findLast(p => sameOccurrence(p, candidate))
      if (!watch.fresh(candidate)) { if (existing?.status === 'pending') existing.status = 'expired'; continue }
      // Handled and uncertain occurrences are host-owned receipts, never model-overridable advice.
      if (watch.handledOccurrences[candidate.occurrenceKey] || (existing && ['ignored', 'completed', 'executing', 'unknown'].includes(existing.status))) continue
      if (watch.proposals.some(p => p.needKey === candidate.needKey && p.action !== null && ['executing', 'unknown'].includes(p.status))) continue
      for (const p of watch.proposals) if (p.ruleId === candidate.ruleId && p.status === 'pending'
        && p.subject === `${candidate.ruleId}:${candidate.key}` && !sameOccurrence(p, candidate)) p.status = 'expired'
      const record = { needKey: candidate.needKey, observationKey: candidate.observationKey, occurrenceKey: candidate.occurrenceKey,
        evidence: candidate.evidence, advice: candidate.advice, nextStep: candidate.nextStep,
        ui: candidate.ui,
        ...(candidate.privateData?{privateData:true,privateSourceId:candidate.privateSourceId,privateEventKey:candidate.privateEventKey,sourceSnapshot:structuredClone(candidate.sourceSnapshot)}:{}) }
      const rule = watch.rules().find(rule => rule.id === candidate.ruleId)
      if (!rule || JSON.stringify(rule) !== candidate.ruleVersion) continue
      const readOnly = readOnlyTopic(rule)
      const approved = readOnly ? undefined : watch.availableActions(rule).find(action => action.id === candidate.actionId)
      if (!readOnly && (!approved || candidate.nextStep !== approved.label)) {
        if (existing?.status === 'pending') existing.status = 'expired'
        delete watch.generationCache[rule.id]
        continue
      }
      if (existing && !readOnly && existing.action === null) continue
      const action = approved ? structuredClone({ tool: approved.tool, params: approved.params }) : null
      if (existing && !readOnly && (existing.status === 'expired' || existing.actionId !== approved.id
        || JSON.stringify(existing.action) !== JSON.stringify(action))) {
        existing.status = 'expired'
        existing = undefined
      }
      const id = existing?.id ?? randomUUID()
      const confirmation = action ? action.tool === 'memory_update' ? `记住 ${action.params.category}：${action.params.value}` : `确认执行 ${id}` : ''
      const binding = { action, confirmation, ...(approved ? { actionId: approved.id, nextStep: approved.label } : {}) }
      if (existing) {
        Object.assign(existing, record, binding, { status: 'pending' })
        selectedProposals.push(existing)
        if (rule?.scheduledRide) watch.intents.recordPublication(watch, rule)
        continue
      }
      const ridePreview = watch.intents?.details(candidate.ruleId)
      watch.proposals.push({ id, ruleId: candidate.ruleId, ruleVersion: candidate.ruleVersion, subject: `${candidate.ruleId}:${candidate.key}`,
        status: 'pending', ...record, ...binding, offered: false, presented: false, createdAt: new Date(watch.now()).toISOString(), result: '',
        ...(ridePreview ? { ridePreview } : {}) })
      if (watch.proposals.length > 64) {
        const removable = watch.proposals.findIndex(p => !feedbackPending(watch, p) && (p.status === 'expired'
          || (!p.occurrenceKey && ['ignored', 'completed'].includes(p.status))
          || (p.occurrenceKey && watch.handledOccurrences[p.occurrenceKey])))
        if (removable >= 0) watch.proposals.splice(removable, 1)
        else {
          watch.proposals.pop()
          delete watch.generationCache[candidate.ruleId]
          watch.generationError = '建议容量已满；请先处理已有建议。未删除已有建议或执行状态。'
          continue
        }
      }
      selectedProposals.push(watch.proposals.at(-1))
      if (rule?.scheduledRide) watch.intents.recordPublication(watch, rule)
    }
    // Preserve the model's order on refresh without changing receipt identities.
    // Only a successfully evaluated, still-current topic can withdraw its advice.
    const evaluated = new Set(active.filter(t => topicCurrent(t.id)).map(t => t.id))
    const retained = new Set(selectedProposals)
    let index = 0
    watch.proposals = watch.proposals.map(p => {
      if (retained.has(p)) return selectedProposals[index++]
      if (p.status === 'pending' && evaluated.has(p.ruleId)
          && !candidates.some(candidate => sameOccurrence(p, candidate))) p.status = 'expired'
      return p
    })
    for (const receipt of codingReceipts.filter(r => active.some(t => t.id === r.rule.id))) watch.consumeCoding(receipt.rule, receipt.identity, receipt.evidence)
    for (const topic of active.filter(t => t.sourceSnapshot && topicCurrent(t.id))) {
      const candidate = candidates.find(c => c.ruleId === topic.id)
      if (!candidate || watch.proposals.some(p => sameOccurrence(p, candidate))) {
        watch.privateSources?.consume?.(watch.rules().find(rule => rule.id === topic.id), Boolean(candidate))
      }
    }
  }
  const evaluate = async selected => {
    if (!current() || attempts >= budget) return
    selected = selected.filter(t => topicCurrent(t.id))
    if (!selected.length) return
    attempts++
    for (const t of selected) {
      watch.queuedTopics.delete(t.id)
      if (t.scheduledRide) watch.intents.startGeneration(t.id)
    }
    const topicIds = selected.map(t => t.id)
    let candidates, diagnostic, failurePhase = 'prompt'
    try {
      generationCalls++
      const raw = await watch.generate(inputFor(selected), value => { diagnostic = projectJudgmentDiagnostic(value) })
      if (!current()) return
      failurePhase = 'validate'
      const unique = new Map(), intentTopics = new Set(), seen = new Set()
      for (const s of validateGeneratedBatch(raw, selected, watch.config.maxCandidates ?? 8)) {
        if (!topicCurrent(s.topicId)) continue
        const occurrence = watch.intents?.key(s.topicId)
        if (occurrence) { if (intentTopics.has(s.topicId)) continue; intentTopics.add(s.topicId); s.key = occurrence }
        const evidence = localEvidence.get(s.topicId)
        const candidate = identifyCandidate(watch, evidence ? { ...s, evidence } : s, selected.find(t => t.id === s.topicId))
        const key = JSON.stringify([candidate.ruleId, observationKey(candidate.evidence), normalizeAdvice(candidate.advice)])
        if (seen.has(key) || !topicCurrent(s.topicId)) continue
        seen.add(key)
        unique.set(candidate.occurrenceKey, candidate)
      }
      candidates = [...unique.values()].map((c, i) => ({ ...c, id: `c${i}` }))
      auditGeneration({ phase: 'generated', candidates: candidates.length, topics: topicIds, cachedTopics, budget })
    } catch (error) {
      const timedOut = error?.code === 'generation_timeout'
      const cancelled = error?.code === 'generation_cancelled'
      auditGeneration({ phase: 'failed', topics: topicIds, failure: diagnostic ?? judgmentFailureRecord(failurePhase, error, { timedOut, cancelled }), cachedTopics, budget })
      if (!current()) return
      fail(selected)
      // A time budget covers the whole batch. Re-running each topic would start
      // fresh sessions against the same exhausted deadline and cannot succeed.
      if (!timedOut && !cancelled && selected.length > 1) {
        for (const t of selected) watch.isolatedTopics.add(t.id)
        for (const t of selected) { if (attempts >= budget) break; await evaluate([t]) }
      }
      return
    }
    try {
      await complete(selected, candidates)
    } catch (error) {
      auditGeneration({ phase: 'failed', topics: topicIds, failure: judgmentFailureRecord('normalize', error), cachedTopics, budget })
      if (current()) fail(selected)
    }
  }
  for (const selected of batches) { if (!current() || attempts >= budget) break; await evaluate(selected) }
  if (current()) auditGeneration({ phase: 'round', candidates: 0, topics: [], cachedTopics, budget, budgetUsed: attempts })
  if (current()) watch.emit()
}
