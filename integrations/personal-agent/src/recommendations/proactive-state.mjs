import { isScheduleProposal, validScheduleProposal, validScheduleState } from './schedule-conflict.mjs'
import { validateFeedbackState, validateFeedbackLearning } from './proactive-feedback-memory.mjs'
import { isJudgmentModel } from '../judgment-client.mjs'
import {validPrivateSourceSnapshot} from './private-proposal-sources.mjs'
import { validRidePreview } from '../didi/preview.mjs'
import { INTENT_OUTCOMES, isIntentRuleId } from './intents.mjs'
import { validGmailRoutineState } from './gmail-routines.mjs'
import { lstatSync, realpathSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readProactiveFile, checkProactivePath, createProactiveDirectory, openProactiveTemporary } from '../proactive-private.mjs'

const LIMIT = 2 * 1024 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const UI_MAX_BYTES = 16384
const UI_MAX_DEPTH = 8
const plainObject = value => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** A proposal may carry one OpenUI tree: typed plain JSON, no functions, at most eight nested nodes. */
export function validOpenUITree(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node) || !plainObject(node) || typeof node.type !== 'string' || !node.type) return false
  let serialized
  try { serialized = JSON.stringify(node) } catch { return false }
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > UI_MAX_BYTES) return false
  // Iterative: props objects and children arrays are transparent, so depth counts
  // nested component nodes. Cycles and non-JSON values fail the checks above.
  const stack = [[node, 1]]
  while (stack.length) {
    const [value, depth] = stack.pop()
    const kind = typeof value
    if (['function', 'symbol', 'bigint', 'undefined'].includes(kind)) return false
    if (value === null) continue
    if (kind === 'number') { if (!Number.isFinite(value)) return false; continue }
    if (kind !== 'object') { if (kind !== 'string' && kind !== 'boolean') return false; continue }
    const isNode = !Array.isArray(value) && typeof value.type === 'string'
    if (!Array.isArray(value) && !plainObject(value)) return false
    if (isNode && depth > UI_MAX_DEPTH) return false
    // The Shell frame applies the same structural bounds; keep both ends in step.
    if (isNode && Object.hasOwn(value, 'children')) {
      if (!Array.isArray(value.children) || value.children.some(child => !child || typeof child !== 'object' || Array.isArray(child) || typeof child.type !== 'string')) return false
    }
    if (isNode && value.props !== undefined && value.props !== null && (typeof value.props !== 'object' || Array.isArray(value.props) || !plainObject(value.props))) return false
    for (const child of Object.values(value)) stack.push([child, isNode ? depth + 1 : depth])
  }
  return true
}

function validIntentCheckSlot({ date, checkSlot }) {
  if (typeof checkSlot !== 'string' || !checkSlot.startsWith(date + ':')) return false
  const minute = checkSlot.slice(11)
  return /^\d{4}$/.test(minute) && Number(minute) < 1440
}

function validate(state) {
  if (!state || state.version !== 1 || !Array.isArray(state.proposals) || state.proposals.length > 64 || new Set(state.proposals.map(p => p.id)).size !== state.proposals.length) throw Error('Invalid private proposal state')
  if (state.scheduleConflict !== undefined && !validScheduleState(state.scheduleConflict)) throw Error('Invalid calendar conflict checkpoint')
  if (state.gmailRoutines !== undefined && !validGmailRoutineState(state.gmailRoutines)) throw Error('Invalid Gmail routine checkpoint')
  if (state.feedbackMemory !== undefined) validateFeedbackState(state.feedbackMemory)
  if (state.privateHandledEvents !== undefined && (!Array.isArray(state.privateHandledEvents) || state.privateHandledEvents.length>1024 || new Set(state.privateHandledEvents).size!==state.privateHandledEvents.length || !state.privateHandledEvents.every(k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k)))) throw Error('Invalid handled private event receipts')
  if (state.observationEpisodes !== undefined && (!state.observationEpisodes || typeof state.observationEpisodes !== 'object' || Array.isArray(state.observationEpisodes) || Object.keys(state.observationEpisodes).length > 64
    || !Object.entries(state.observationEpisodes).every(([id, episode]) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) && episode && Object.keys(episode).sort().join(',') === 'key,sequence'
      && typeof episode.key === 'string' && /^[0-9a-f]{64}$/.test(episode.key) && Number.isSafeInteger(episode.sequence) && episode.sequence >= 0))) throw Error('Invalid recommendation observation episodes')
  if (state.isolatedTopics !== undefined && (!Array.isArray(state.isolatedTopics) || state.isolatedTopics.length > 64 || new Set(state.isolatedTopics).size !== state.isolatedTopics.length || !state.isolatedTopics.every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)))) throw Error('Invalid isolated recommendation topics')
  if (state.handledOccurrences !== undefined && (!state.handledOccurrences || typeof state.handledOccurrences !== 'object' || Array.isArray(state.handledOccurrences) || Object.keys(state.handledOccurrences).length > 1024
    || !Object.entries(state.handledOccurrences).every(([key, receipt]) => receipt && Object.keys(receipt).sort().join(',') === 'fingerprint,needKey,observationKey,occurrenceKey,ruleId,ruleVersionKey,status,subject'
      && ['fingerprint', 'needKey', 'observationKey', 'occurrenceKey', 'ruleVersionKey'].every(field => typeof receipt[field] === 'string' && /^[0-9a-f]{64}$/.test(receipt[field]))
      && key === receipt.occurrenceKey && typeof receipt.ruleId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(receipt.ruleId)
      && typeof receipt.subject === 'string' && receipt.subject.length <= 256 && ['ignored', 'completed'].includes(receipt.status)))) throw Error('Invalid handled recommendation receipts')
  if (state.lastAttentionAt !== undefined && (!Number.isSafeInteger(state.lastAttentionAt) || state.lastAttentionAt < 0 || state.lastAttentionAt > 8640000000000000)) throw Error('Invalid proposal attention checkpoint')
  if (state.generationCache !== undefined && (!state.generationCache || typeof state.generationCache !== 'object' || Array.isArray(state.generationCache) || Object.keys(state.generationCache).length > 64 || !Object.entries(state.generationCache).every(([id, item]) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) && item && Object.keys(item).sort().join(',') === 'at,key' && typeof item.key === 'string' && item.key.length <= 8192 && Number.isSafeInteger(item.at) && item.at >= 0 && item.at <= 8640000000000000))) throw Error('Invalid proposal generation checkpoint')
  if (state.intentClaims !== undefined && (!Array.isArray(state.intentClaims) || state.intentClaims.length > 256 || new Set(state.intentClaims.map(c => c.key)).size !== state.intentClaims.length || !state.intentClaims.every(c => c && Object.keys(c).every(k => ['key', 'intentId', 'revision', 'date', 'status', 'updatedAt', 'model', 'contextHash', 'checkSlot'].includes(k)) && typeof c.key === 'string' && c.key.length <= 120 && UUID.test(c.intentId) && Number.isInteger(c.revision) && c.revision > 0 && /^\d{4}-\d{2}-\d{2}$/.test(c.date) && c.key === `${c.intentId}:${c.revision}:${c.date}` && INTENT_OUTCOMES.includes(c.status) && Number.isFinite(Date.parse(c.updatedAt)) && (c.contextHash === undefined || /^[0-9a-f]{64}$/.test(c.contextHash)) && (c.checkSlot === undefined || validIntentCheckSlot(c)) && (c.model === undefined || isJudgmentModel(c.model))))) throw Error('Invalid Intent occurrence state')
  if (state.intentWatermarks !== undefined && (!state.intentWatermarks || typeof state.intentWatermarks !== 'object' || Array.isArray(state.intentWatermarks) || Object.keys(state.intentWatermarks).length > 16 || !Object.entries(state.intentWatermarks).every(([id, w]) => UUID.test(id) && w && Object.keys(w).sort().join(',') === 'date,revision' && Number.isInteger(w.revision) && w.revision > 0 && /^\d{4}-\d{2}-\d{2}$/.test(w.date)))) throw Error('Invalid Intent date watermark')
  if (state.ridePublications !== undefined && (!state.ridePublications || typeof state.ridePublications !== 'object'
    || Array.isArray(state.ridePublications) || Object.keys(state.ridePublications).length > 16
    || !Object.entries(state.ridePublications).every(([id, date]) => UUID.test(id) && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)))) throw Error('Invalid scheduled ride publication state')
  if (state.intentArchive !== undefined && (!state.intentArchive || Object.keys(state.intentArchive).sort().join(',') !== 'byStatus,count' || !Number.isSafeInteger(state.intentArchive.count) || state.intentArchive.count < 0 || !state.intentArchive.byStatus || typeof state.intentArchive.byStatus !== 'object' || Array.isArray(state.intentArchive.byStatus) || !Object.entries(state.intentArchive.byStatus).every(([status, count]) => INTENT_OUTCOMES.includes(status) && Number.isSafeInteger(count) && count >= 0) || Object.values(state.intentArchive.byStatus).reduce((sum, n) => sum + n, 0) !== state.intentArchive.count)) throw Error('Invalid Intent archive summary')
  for (const p of state.proposals) {
    if ((isScheduleProposal(p) || p.sources !== undefined || p.scheduleExpiresAt !== undefined)
        && !validScheduleProposal(p)) throw Error('Invalid calendar conflict proposal')
    if (p.feedbackLearning !== undefined) validateFeedbackLearning(p.feedbackLearning)
    if (p.ui !== undefined && !validOpenUITree(p.ui)) throw Error('Invalid proposal OpenUI tree')
    if (['needKey', 'observationKey', 'occurrenceKey'].some(key => p[key] !== undefined && !/^[0-9a-f]{64}$/.test(p[key]))
      || (p.reason !== undefined && (typeof p.reason !== 'string' || p.reason.length > 600 || /[\x00-\x08]/.test(p.reason)))
      || (p.nextStep !== undefined && (typeof p.nextStep !== 'string' || !p.nextStep.trim() || p.nextStep.length > 240 || /[\x00-\x1f\x7f]/.test(p.nextStep)))
      || (p.actionId !== undefined && (typeof p.actionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(p.actionId) || p.action === null))
      || (p.execution !== undefined && (!p.execution || Object.keys(p.execution).some(key => !['outcome', 'receipt'].includes(key)) || !['completed', 'accepted', 'unknown', 'failed'].includes(p.execution.outcome) || JSON.stringify(p.execution).length > 10000 || (p.execution.receipt !== undefined && (typeof p.execution.receipt !== 'object' || p.execution.receipt === null))))
      || (p.feedback !== undefined && !['done', 'snooze', 'useful', 'irrelevant', 'incorrect', 'ignore'].includes(p.feedback))
      || (p.snoozedUntil !== undefined && (!Number.isSafeInteger(p.snoozedUntil) || p.snoozedUntil < 0 || p.snoozedUntil > 8640000000000000))) throw Error('Invalid proposal occurrence or feedback')
    if (p.ridePreview !== undefined && (p.action !== null || !isIntentRuleId(p.ruleId) || !validRidePreview(p.ridePreview))) throw Error('Invalid read-only ride preview')
    if ((['private_source_review','private_source_prepare_reply'].includes(p.action?.tool)||p.sourceSnapshot!==undefined)&&p.privateData!==true) throw Error('Missing private source provenance')
    if (p.privateData !== undefined && (p.privateData!==true || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(p.privateSourceId) || !/^[a-f0-9]{64}$/.test(p.privateEventKey) || !validPrivateSourceSnapshot(p.sourceSnapshot) || p.sourceSnapshot.sourceId!==p.privateSourceId || p.sourceSnapshot.eventKey!==p.privateEventKey)) throw Error('Invalid private source provenance')
    if (p.action?.tool === 'private_source_prepare_reply' && p.status === 'completed') {
      const receipt = p.execution?.receipt
      if (p.execution?.outcome !== 'completed' || !receipt || Object.keys(receipt).sort().join(',') !== 'eventKey,presentation,privateData,readOnly,sourceId,tool,unsent'
        || receipt.tool !== p.action.tool || receipt.sourceId !== p.privateSourceId || receipt.eventKey !== p.privateEventKey
        || receipt.readOnly !== true || receipt.privateData !== true || receipt.unsent !== true || receipt.presentation !== 'conversation') throw Error('Invalid private reply receipt')
    }
    if (!UUID.test(p.id) || typeof p.ruleId !== 'string' || typeof p.subject !== 'string' || typeof p.ruleVersion !== 'string' ||
        !['pending', 'ignored', 'expired', 'executing', 'completed', 'unknown'].includes(p.status) ||
        typeof p.advice !== 'string' || p.advice.length > 1000 || typeof p.confirmation !== 'string' || p.confirmation.length > 2048 || typeof p.result !== 'string' || p.result.length > 8192 || !Number.isFinite(Date.parse(p.createdAt)) ||
        (p.status === 'completed' && !Number.isFinite(Date.parse(p.completedAt))) ||
        (p.routineDay !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(p.routineDay)) ||
        (p.action !== null && (!p.action || !['memory_update', 'user_app_install', 'coding_task_start', 'coding_task_history','private_source_review','private_source_prepare_reply'].includes(p.action.tool) || typeof p.action.params !== 'object')) ||
        typeof p.offered !== 'boolean' || typeof p.presented !== 'boolean' || !Array.isArray(p.evidence) || p.evidence.length > 8 ||
        !p.evidence.every(e => e && typeof e.readingId === 'string' && typeof e.field === 'string' && typeof e.ruleId === 'string' && typeof e.state === 'string' && typeof e.measuredAt === 'string' && ['string', 'number', 'boolean'].includes(typeof e.value))) throw Error('Invalid private proposal state')
  }
  return state
}

/** Synchronous bounded checkpoints reserve an action before its existing tool runs. */
export function proposalStateStore(file) {
  const directory = dirname(file)
  function privateDirectory() {
    createProactiveDirectory(directory)
    if (process.platform === 'win32') {
      checkProactivePath(directory)
      return
    }
    const info = lstatSync(directory)
    if (!info.isDirectory() || realpathSync(directory) !== directory || info.uid !== process.getuid?.() || (info.mode & 0o077)) throw Error('Unsafe private proposal directory')
  }
  return {
    load() {
      privateDirectory()
      try { lstatSync(file) } catch (error) {
        if (error.code === 'ENOENT') return { version: 1, proposals: [] }
        throw error
      }
      return validate(JSON.parse(readProactiveFile(file, LIMIT)))
    },
    save(state) {
      privateDirectory()
      const content = JSON.stringify(validate(state))
      if (Buffer.byteLength(content) > LIMIT) throw Error('Private proposal state limit exceeded')
      const temporary = join(directory, `.state-${randomUUID()}.tmp`)
      try {
        const fd = openProactiveTemporary(temporary)
        try { writeFileSync(fd, content); fsyncSync(fd) } finally { closeSync(fd) }
        renameSync(temporary, file)
        if (process.platform === 'win32') return
        const directoryFd = openSync(directory, 'r')
        try { fsyncSync(directoryFd) } finally { closeSync(directoryFd) }
      } finally { try { unlinkSync(temporary) } catch {} }
    },
  }
}
