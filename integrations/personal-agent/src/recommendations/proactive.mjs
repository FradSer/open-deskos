import { estimateStepLabel, isIntentRuleId, isScheduledRideProposal, projectScheduledRideReminder } from './intents.mjs'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeFileSync, fsyncSync, closeSync } from 'node:fs'
import { readProactiveFile, openProactiveTemporary } from '../proactive-private.mjs'
import { isScheduleProposal } from './schedule-conflict.mjs'
import { pollGenerated } from './proactive-generation.mjs'
import { queueFeedback, scheduleFeedback, resumePrivateFeedback, validateFeedbackState, feedbackPending } from './proactive-feedback-memory.mjs'
import {privateRule,privateEventReceiptKey} from './private-proposal-sources.mjs'
import { GMAIL_ROUTINE_SUGGESTION_AGE_MS, isGmailRoutineSource, pruneGmailRoutineBindings } from './gmail-routines.mjs'
import { generationKey, observationKey, observationField as field, observationMeasuredAt, handledReceipt, proposalPriority, PROPOSAL_DECISIONS } from './proactive-lifecycle.mjs'
export { PROPOSAL_DECISIONS } from './proactive-lifecycle.mjs'

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const FIELD = /^(?:[A-Za-z][A-Za-z0-9_]*|\d+)(?:\.(?:[A-Za-z][A-Za-z0-9_]*|\d+))*$/
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const OPS = { lt: (a, b) => a < b, lte: (a, b) => a <= b, gt: (a, b) => a > b, gte: (a, b) => a >= b, eq: (a, b) => a === b }
const ACTIONS = new Set(['memory_update', 'user_app_install', 'coding_task_start', 'coding_task_history','private_source_review','private_source_prepare_reply'])
const pending = p => p.status === 'pending'
const storageError = error => error?.message === 'Handled recommendation receipt capacity reached'
  ? '建议历史容量已满。请修改或移除旧的建议主题配置，再重启服务。已有私有记录和未知执行状态均已保留。'
  : 'Suggestions unavailable: private proposal state could not be saved. No proposal action will run.'
const codingWorking = task => task.lifecycle === undefined
  ? task.activity === 'working' || task.state === 'running'
  : task.lifecycle === 'live' && task.activity === 'working'
const own = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).every(key => keys.includes(key))
const text = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit && !/[\x00-\x08]/.test(value)
function pathValid(value) {
  return typeof value === 'string' && value.length <= 256 && FIELD.test(value) && !value.split('.').some(part => ['__proto__', 'constructor', 'prototype'].includes(part))
}
/** Only an owner file creates rules. Plugin strings never enter this parser. */
export function validateOwnerConfig(config) {
  const fail = () => { throw Error('Invalid proactive owner configuration') }
  const generated = config?.version === 2
  if (!own(config, ['version', 'pollMs', 'maxAgeMs', 'cooldownMs', 'quietHours', 'rules', 'suppressed', 'snoozed', 'routineDays', ...(generated ? ['maxCandidates', 'maxPush', 'generationIntervalMs', 'attentionCooldownMs', 'maxGenerationCalls'] : [])]) || ![1, 2].includes(config.version)) fail()
  if (generated && (!Number.isInteger(config.maxCandidates) || config.maxCandidates < 1 || config.maxCandidates > 16 || !Number.isInteger(config.maxPush) || config.maxPush < 1 || config.maxPush > config.maxCandidates)) fail()
  for (const key of ['generationIntervalMs', 'attentionCooldownMs']) if (config[key] !== undefined && (!generated || !Number.isSafeInteger(config[key]) || config[key] < 0 || config[key] > 3600000)) fail()
  if (config.maxGenerationCalls !== undefined && (!generated || !Number.isInteger(config.maxGenerationCalls) || config.maxGenerationCalls < 1 || config.maxGenerationCalls > 16)) fail()
  for (const [key, minimum, maximum] of [['pollMs', 1000, 3600000], ['maxAgeMs', 1000, 86400000], ['cooldownMs', 60000, 604800000]]) {
    if (!Number.isSafeInteger(config[key]) || config[key] < minimum || config[key] > maximum) fail()
  }
  if (config.quietHours) {
    if (!own(config.quietHours, ['start', 'end', 'timeZone']) || !TIME.test(config.quietHours.start) || !TIME.test(config.quietHours.end) || !text(config.quietHours.timeZone, 80)) fail()
    try { new Intl.DateTimeFormat('en', { timeZone: config.quietHours.timeZone }).format() } catch { fail() }
  }
  if (!Array.isArray(config.rules) || config.rules.length > 32 || new Set(config.rules.map(r => r.id)).size !== config.rules.length) fail()
  for (const rule of config.rules) {
    if (generated) {
      if (!own(rule, ['id', 'goal', 'observations', 'delivery', 'urgent', 'at', 'coding', 'actions']) || !ID.test(rule.id) || !text(rule.goal, 1000) || !['immediate', 'routine', 'silent'].includes(rule.delivery) || typeof rule.urgent !== 'boolean' || (rule.delivery === 'routine' && !TIME.test(rule.at))) fail()
      if (rule.actions !== undefined) {
        if (!Array.isArray(rule.actions) || !rule.actions.length || rule.actions.length > 8 || new Set(rule.actions.map(a => a?.id)).size !== rule.actions.length) fail()
        for (const action of rule.actions) {
          if (!own(action, ['id', 'label', 'tool', 'params']) || typeof action.id !== 'string' || !ID.test(action.id) || !text(action.label, 240) || /[\x00-\x1f\x7f]/.test(action.label) || /sha[\s_-]*256|[0-9a-f]{32,}/i.test(action.label)
            || !ACTIONS.has(action.tool) || !action.params || typeof action.params !== 'object' || Array.isArray(action.params) || JSON.stringify(action.params).length > 4096) fail()
          if (action.tool === 'memory_update' && (!own(action.params, ['category', 'value']) || !/^[\p{L}\p{N}_-]{1,40}$/u.test(action.params.category) || !text(action.params.value, 1000) || /[\r\n]/.test(action.params.value))) fail()
        }
      }
      if (rule.coding) {
        if (rule.observations || !own(rule.coding, ['target', 'project', 'taskId']) || !['cm5', 'mac'].includes(rule.coding.target) || !text(rule.coding.project, 1024) || (rule.coding.taskId !== undefined && !/^([0-9a-f]{8}-)([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(rule.coding.taskId))) fail()
      } else if (!Array.isArray(rule.observations) || !rule.observations.length || rule.observations.length > 8) fail()
      for (const o of rule.observations ?? []) {
        if (!own(o, ['readingId', 'fields', 'measuredAtField', 'liveWhen']) || !ID.test(o.readingId) || !Array.isArray(o.fields) || !o.fields.length || o.fields.length > 8 || new Set(o.fields).size !== o.fields.length || !o.fields.every(pathValid) || (o.measuredAtField !== undefined && !pathValid(o.measuredAtField))) fail()
        if (o.liveWhen && (!own(o.liveWhen, ['field', 'value']) || !pathValid(o.liveWhen.field) || typeof o.liveWhen.value !== 'boolean')) fail()
      }
      continue
    }
    if (!own(rule, ['id', 'conditions', 'delivery', 'urgent', 'advice', 'at', 'action', 'coding']) || !ID.test(rule.id) || !text(rule.advice, 1000) || !['immediate', 'routine', 'silent'].includes(rule.delivery) || typeof rule.urgent !== 'boolean') fail()
    if (rule.delivery === 'routine' && !TIME.test(rule.at)) fail()
    if (rule.coding) {
      if (!own(rule.coding, ['target', 'project', 'taskId']) || !['cm5', 'mac'].includes(rule.coding.target) || !text(rule.coding.project, 1024) || (rule.coding.taskId !== undefined && !/^([0-9a-f]{8}-)([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(rule.coding.taskId)) || rule.conditions?.length || rule.action) fail()
    } else if (!Array.isArray(rule.conditions) || !rule.conditions.length || rule.conditions.length > 8) fail()
    for (const c of rule.conditions ?? []) {
      if (!own(c, ['readingId', 'field', 'measuredAtField', 'op', 'value']) || !ID.test(c.readingId) || !pathValid(c.field) || (c.measuredAtField !== undefined && !pathValid(c.measuredAtField)) || !Object.hasOwn(OPS, c.op)) fail()
      if (!['number', 'boolean', 'string'].includes(typeof c.value) || (typeof c.value === 'number' && !Number.isFinite(c.value)) || (c.op !== 'eq' && typeof c.value !== 'number') || (typeof c.value === 'string' && c.value.length > 256)) fail()
    }
    if (rule.action) {
      if (!own(rule.action, ['tool', 'params']) || !ACTIONS.has(rule.action.tool) || !rule.action.params || typeof rule.action.params !== 'object' || Array.isArray(rule.action.params) || JSON.stringify(rule.action.params).length > 4096) fail()
      if (rule.action.tool === 'memory_update' && (!own(rule.action.params, ['category', 'value']) || !/^[\p{L}\p{N}_-]{1,40}$/u.test(rule.action.params.category) || !text(rule.action.params.value, 1000) || /[\r\n]/.test(rule.action.params.value))) fail()
    }
  }
  if (!Array.isArray(config.suppressed) || config.suppressed.length > 32 || !config.suppressed.every(id => config.rules.some(r => r.id === id)) || !own(config.snoozed, config.rules.map(r => r.id)) || !Object.values(config.snoozed).every(Number.isSafeInteger)) fail()
  const routineDays = config.routineDays ?? {}
  if (!own(routineDays, config.rules.map(r => r.id)) || !Object.values(routineDays).every(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))) fail()
  return { ...structuredClone(config), routineDays: structuredClone(routineDays) }
}

export function loadProactiveConfig(file) {
  return validateOwnerConfig(JSON.parse(readProactiveFile(file, 65536)))
}

/** Atomic owner suppression updates; refuse a replaced or concurrently edited file. */
export function ownerConfigWriter(file, initial) {
  let expected = JSON.stringify(initial)
  return async config => {
    const current = loadProactiveConfig(file)
    if (JSON.stringify(current) !== expected) throw Error('Proactive owner configuration changed; restart service')
    const validated = validateOwnerConfig(config)
    const temporary = join(dirname(file), `.proactive-${randomUUID()}.tmp`)
    try {
      const fd = openProactiveTemporary(temporary)
      try { writeFileSync(fd, JSON.stringify(validated, null, 2) + '\n'); fsyncSync(fd) } finally { closeSync(fd) }
      await rename(temporary, file)
      expected = JSON.stringify(validated)
    } finally { await unlink(temporary).catch(() => {}) }
  }
}

function localTime(now, zone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const get = name => parts.find(p => p.type === name).value
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` }
}

/** The model decides which suggestions exist; code owns observations, delivery, facts and explicit actions. */
export class ProactiveWatch {
  constructor({ config, intents = undefined, privateSources = undefined, scheduleConflict = undefined, read, publish, save, phrase, execute, prepareReply = undefined, canExecute = undefined, generate = undefined, onGeneration = (_record) => {}, onFeedback = (_record) => {}, feedbackStore = undefined, feedbackMemoryEnabled = undefined, canRefineFeedbackMemory = (_proposal) => true, codingStatus = undefined, codingList = undefined, loadState = () => ({ version: 1, proposals: [] }), saveState = (_state) => {}, now = Date.now }) {
    this.config = validateOwnerConfig(config)
    this.intents = intents
    this.privateSources = privateSources
    this.scheduleConflict = scheduleConflict
    this.read = read
    this.publish = publish
    this.save = save
    this.phrase = phrase
    this.execute = execute
    this.prepareReply = prepareReply
    this.canExecute = canExecute
    this.generate = generate ?? (async () => { throw Error('Suggestion generation unavailable') })
    this.onGeneration = onGeneration
    this.onFeedback = onFeedback
    if (feedbackMemoryEnabled !== undefined && typeof feedbackMemoryEnabled !== 'boolean') throw Error('Invalid feedback memory selection')
    this.feedbackMemoryEnabled = feedbackMemoryEnabled ?? Boolean(feedbackStore)
    this.feedbackStore = feedbackStore
    this.canRefineFeedbackMemory = canRefineFeedbackMemory
    this.feedbackTimer = undefined
    this.feedbackInflight = undefined
    this.codingStatus = codingStatus
    this.codingList = codingList
    this.now = now
    this.saveState = saveState
    const restored = loadState()
    this.feedbackMemory = structuredClone(validateFeedbackState(restored.feedbackMemory ?? { version: 1, entries: [], jobs: [] }))
    this.generationCache = structuredClone(restored.generationCache ?? {})
    this.handledOccurrences = structuredClone(restored.handledOccurrences ?? {})
    this.privateHandledEvents = new Set(restored.privateHandledEvents ?? [])
    this.gmailRoutineState = structuredClone(restored.gmailRoutines ?? {})
    this.observationEpisodes = structuredClone(restored.observationEpisodes ?? {})
    this.isolatedTopics = new Set(restored.isolatedTopics ?? [])
    this.generationAttempts = new Map()
    this.generationSequence = 0
    this.lastAttentionAt = restored.lastAttentionAt ?? 0
    this.hasIntentState = Boolean(intents || restored.intentClaims)
    this.intentClaims = structuredClone(restored.intentClaims ?? [])
    this.intentWatermarks = structuredClone(restored.intentWatermarks ?? {})
    this.intentArchive = structuredClone(restored.intentArchive ?? { count: 0, byStatus: {} })
    this.ridePublications = structuredClone(restored.ridePublications ?? {})
    for (const claim of this.intentClaims) {
      if (['checking', 'preparing'].includes(claim.status)) claim.status = 'interrupted'
      else if (claim.status === 'ready') claim.status = 'expired'
    }
    this.scheduleState = scheduleConflict?.restore(restored.scheduleConflict)
    this.proposals = structuredClone(restored.proposals.filter(p => !isScheduleProposal(p)
      || scheduleConflict?.matches(p, this.scheduleState)))
    for (const job of this.feedbackMemory.jobs) {
      if (this.feedbackMemoryEnabled && feedbackStore && job.attempts < 2 && ['running', 'failed', 'unavailable'].includes(job.status)) job.status = 'queued'
      else if (job.status === 'running') job.status = 'failed'
      const proposal = this.proposals.find(item => item.id === job.proposalId)
      if (proposal?.feedbackLearning?.revision === job.revision) proposal.feedbackLearning.status = job.status
    }
    for (const p of this.proposals) {
      if (isScheduleProposal(p)) continue
      if (p.status === 'executing') { p.status = 'unknown'; p.result = '服务中断，执行结果未确认；请通过原工具核实，不要重复执行。' }
      const rule = this.rules().find(r => r.id === p.ruleId)
      const restoring = this.privateSources?.canRestore?.(p, this) && this.evidenceFresh(p)
      if (pending(p) && !restoring && (p.ruleVersion !== JSON.stringify(rule) || !this.authorizedAction(p, rule))) p.status = 'expired'
      if (pending(p) && !p.presented && (restoring || rule?.delivery === 'immediate')) p.offered = false
    }
    this.storageFailure = false
    this.busy = false
    this.revealAll = false
    this.running = false
    this.started = false
    this.closed = false
    this.controller = new AbortController()
    this.timer = undefined
    this.inflight = Promise.resolve()
    this.responding = false
    this.revision = 0
    this.interactionRevision = 0
    this.sourceRevisions = new Map()
    this.pushIds = new Set()
    this.pushTimer = undefined
    this.generationError = ''
    this.failedGeneration = new Set()
    this.seenTurns = new Map()
  }
  rules() { return [...this.config.rules, ...(this.intents?.rules() ?? []), ...(this.privateSources?.rules() ?? [])] }
  persist() {
    const active = new Set(this.rules().map(rule => rule.id))
    const versions = new Map(this.rules().map(rule => [rule.id, generationKey(JSON.stringify(rule))]))
    this.generationCache = Object.fromEntries(Object.entries(this.generationCache).filter(([id]) => active.has(id)))
    this.isolatedTopics = new Set([...this.isolatedTopics].filter(id => active.has(id)))
    for (const id of this.failedGeneration) if (!active.has(id)) this.clearGenerationFailure(id)
    for (const id of this.generationAttempts.keys()) if (!active.has(id)) this.generationAttempts.delete(id)
    this.observationEpisodes = Object.fromEntries(Object.entries(this.observationEpisodes).filter(([id]) => active.has(id)))
    this.handledOccurrences = Object.fromEntries(Object.entries(this.handledOccurrences).filter(([, record]) => versions.get(record.ruleId) === record.ruleVersionKey))
    for (const p of this.proposals) if (p.occurrenceKey && ['ignored', 'completed'].includes(p.status) && versions.get(p.ruleId) === generationKey(p.ruleVersion)) {
      if (!this.handledOccurrences[p.occurrenceKey] && Object.keys(this.handledOccurrences).length >= 1024) throw Error('Handled recommendation receipt capacity reached')
      this.handledOccurrences[p.occurrenceKey] = handledReceipt(p)
    }
    const privateHandled = new Set(this.privateHandledEvents)
    for (const p of this.proposals) if (p.privateData === true && !isGmailRoutineSource(p.privateSourceId) && ['ignored','completed'].includes(p.status)) {
      const key = privateEventReceiptKey(p.privateSourceId,p.privateEventKey)
      if (!privateHandled.has(key) && privateHandled.size >= 1024) throw Error('Handled private event capacity reached')
      privateHandled.add(key)
    }
    pruneGmailRoutineBindings(this.gmailRoutineState, this.proposals)
    this.saveState({ version: 1, feedbackMemory: structuredClone(this.feedbackMemory), privateHandledEvents: [...privateHandled], proposals: structuredClone(this.proposals), generationCache: structuredClone(this.generationCache), handledOccurrences: structuredClone(this.handledOccurrences), observationEpisodes: structuredClone(this.observationEpisodes), isolatedTopics: [...this.isolatedTopics], lastAttentionAt: this.lastAttentionAt, ...(this.scheduleState ? { scheduleConflict: structuredClone(this.scheduleState) } : {}), ...(this.hasIntentState ? { intentClaims: structuredClone(this.intentClaims), intentWatermarks: structuredClone(this.intentWatermarks), intentArchive: structuredClone(this.intentArchive) } : {}),
      ...(Object.keys(this.ridePublications).length ? { ridePublications: { ...this.ridePublications } } : {}),
      ...(Object.keys(this.gmailRoutineState).length ? { gmailRoutines: structuredClone(this.gmailRoutineState) } : {}) })
    this.privateHandledEvents = privateHandled
  }
  start() {
    if (this.started || this.closed) return
    this.started = true
    scheduleFeedback(this)
    this.scheduleDeadline()
    const poll = () => {
      this.inflight = this.tick().catch(() => { /* One failed source is unavailable, never a guessed reading. */ })
      void this.inflight.finally(() => { if (!this.closed) this.timer = setTimeout(poll, this.config.pollMs) })
    }
    poll()
  }
  async close() {
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.pushTimer)
    clearTimeout(this.scheduleTimer)
    clearTimeout(this.feedbackTimer)
    this.controller.abort()
    await Promise.allSettled([this.inflight, this.feedbackInflight])
    await Promise.all([this.privateSources?.close?.(), this.scheduleConflict?.close()])
  }
  setBusy(busy) {
    this.busy = busy
    if (!busy && !this.closed) this.emit(this.config.version !== 2 && !this.consumerRecovery?.size)
    if (!busy && this.pushIds.size) this.schedulePush()
  }
  push(readingIds) {
    if (this.closed || !Array.isArray(readingIds) || !readingIds.length || readingIds.length > 32 || !readingIds.every(id => typeof id === 'string' && ID.test(id))) return false
    const selected = this.selectedSources()
    const accepted = readingIds.filter(id => selected.has(id))
    if (!accepted.length) return false
    for (const id of new Set(accepted)) {
      this.pushIds.add(id)
      this.sourceRevisions.set(id, (this.sourceRevisions.get(id) ?? 0) + 1)
    }
    this.revision++
    if (accepted.includes(this.scheduleConflict?.calendarReadingId)) {
      const wasReady = this.scheduleConflict.isReady(this.now())
      this.scheduleConflict.invalidateCalendar()
      if (wasReady) this.emit()
    }
    this.schedulePush()
    return true
  }
  selectedSources() {
    return new Set([...(this.scheduleConflict ? [this.scheduleConflict.calendarReadingId] : []), ...(this.intents?.sources() ?? []), ...this.rules().flatMap(rule => rule.coding ? [`pi-tasks.${rule.coding.target}`] : (rule.observations ?? rule.conditions).map(c => c.readingId))])
  }
  schedulePush() {
    if (this.closed || this.pushTimer) return
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined
      if (this.closed || !this.pushIds.size) return
      if (this.running || this.responding || this.busy) { this.schedulePush(); return }
      const readingIds = [...this.pushIds].slice(0, 32)
      for (const id of readingIds) this.pushIds.delete(id)
      void this.tick({ kind: 'service_push', readingIds }).catch(() => {})
    }, 1000)
  }
  scheduleDeadline() {
    clearTimeout(this.scheduleTimer)
    if (!this.started || this.closed || this.storageFailure) return
    const scheduleAt = this.scheduleConflict?.nextWake(this) ?? Infinity
    const intentAt = Math.min(this.intents?.nextWake?.() ?? Infinity, this.privateSources?.nextWake?.(this) ?? Infinity)
    const next = Math.min(scheduleAt, intentAt)
    if (!Number.isFinite(next)) return
    const hasPendingSchedule = this.proposals.some(p => isScheduleProposal(p) && pending(p))
    const delay = Math.max(100, next - this.now())
    this.scheduleTimer = setTimeout(() => {
      // Host sleep can advance wall time without advancing the timer's clock.
      if (hasPendingSchedule && this.now() < next) { this.scheduleDeadline(); return }
      const trigger = { kind: intentAt <= scheduleAt ? 'intent_due' : 'schedule_due', readingIds: [] }
      // A source read or response may already own the Watch when a deadline passes.
      if (this.scheduleConflict?.hasExpiry(this) || this.intents?.hasExpiry?.()) this.emit()
      const work = this.running ? this.inflight.catch(() => {}).then(() => this.tick(trigger)) : this.tick(trigger)
      void work.catch(() => {}).finally(() => this.scheduleDeadline())
    }, hasPendingSchedule ? Math.min(1000, delay) : delay)
  }
  quiet() {
    const q = this.config.quietHours
    if (!q || q.start === q.end) return false
    const { time } = localTime(this.now(), q.timeZone)
    return q.start < q.end ? time >= q.start && time < q.end : time >= q.start || time < q.end
  }
  fresh(p) {
    if (isScheduleProposal(p)) return this.scheduleConflict?.isReady(this.now()) === true && !this.scheduleConflict.expire(p, this.now())
    if (p.privateData === true && !this.privateSources?.valid(p.sourceSnapshot)) return false
    if (isIntentRuleId(p.ruleId)) {
      if (!this.intents?.valid(p)) return false
      if (this.intents.scheduledRide?.(p.ruleId)) return true
    }
    return this.evidenceFresh(p)
  }
  evidenceFresh(p) {
    const maxAge = isGmailRoutineSource(p.privateSourceId) ? GMAIL_ROUTINE_SUGGESTION_AGE_MS : this.config.maxAgeMs
    const now = this.now()
    return p.evidence.every(e => e.state === 'live' && Number.isFinite(Date.parse(e.measuredAt)) && now >= Date.parse(e.measuredAt) && now - Date.parse(e.measuredAt) <= maxAge)
  }
  list() {
    for (const p of this.proposals) if (pending(p)) {
      if (isScheduleProposal(p)) {
        if (this.scheduleConflict.expire(p, this.now())) p.status = 'expired'
      } else if (p.privateData === true && !this.privateSources?.valid(p.sourceSnapshot) && this.privateSources?.canRestore?.(p, this)) {
        if (!this.evidenceFresh(p)) p.status = 'expired'
      } else if (!this.fresh(p) || (this.config.version === 2 && p.action !== null
          && !this.authorizedAction(p, this.rules().find(rule => rule.id === p.ruleId)))) p.status = 'expired'
    }
    return structuredClone(this.proposals.filter(p => !isScheduleProposal(p)
      || (this.scheduleConflict.isReady(this.now()) && (p.status !== 'expired' || p.offered)))
      .map(p => {
        const reminder = projectScheduledRideReminder(p, this.now())
        if (this.storageFailure || !this.intents?.canEstimateRide?.(p)) return reminder
        const rideEstimateLabel = estimateStepLabel(p.nextStep) ?? (/\p{Script=Han}/u.test(p.advice) ? '查看预估价' : 'Check current estimate')
        return { ...reminder, rideStartAvailable: true, rideStartLabel: '打车', rideEstimateAvailable: true, rideEstimateLabel }
      }))
  }
  async estimateRide(id, signal, ownsAgentTurn = false) {
    if (this.closed || this.storageFailure || (this.busy && !ownsAgentTurn) || this.responding || !this.intents) throw Error('Ride estimate unavailable')
    return this.intents.estimateRide(this.proposals.find(p => p.id === id), this, signal)
  }
  async startRide(id, signal, ownsAgentTurn = false) {
    if (this.closed || this.storageFailure || (this.busy && !ownsAgentTurn) || this.responding || !this.intents) throw Error('Ride unavailable')
    return this.intents.startRide(this.proposals.find(p => p.id === id), this, signal)
  }
  presentableProposals() {
    return this.list().filter(p => (p.privateData !== true || this.privateSources?.valid(p.sourceSnapshot) === true)
      && (!pending(p) || !this.failedGeneration.has(p.ruleId)))
  }
  async presented(ids) {
    const presentable = new Set(this.presentableProposals().map(p => p.id))
    const displayed = this.proposals.filter(p => presentable.has(p.id) && ids.includes(p.id) && pending(p) && p.offered && !p.presented && (p.snoozedUntil ?? 0) <= this.now())
    const routine = displayed.filter(p => this.rules().find(r => r.id === p.ruleId)?.delivery === 'routine')
    for (const p of displayed) {
      p.presented = true
      if (p.feedback === 'snooze' && (p.snoozedUntil ?? Infinity) <= this.now()) delete p.snoozedUntil
    }
    try { this.persist() } catch { this.emit(); return }
    if (routine.length) {
      if (this.responding) return
      this.responding = true
      try {
        const next = structuredClone(this.config)
        const { date } = localTime(this.now(), next.quietHours?.timeZone ?? 'UTC')
        for (const p of routine) next.routineDays[p.ruleId] = date
        await this.save(next)
        this.config = next
      } finally { this.responding = false }
    }
    this.emit()
  }
  consumerReady() {
    if (this.closed) return
    this.consumerRecovery = new Set(this.list().filter(p => pending(p) && p.offered && !p.presented).map(p => p.id))
    this.emit(false, true)
  }
  emit(interaction = false, consumerReady = false) {
    if (this.closed) return
    this.list()
    if (this.scheduleConflict?.isReady(this.now()) && !this.busy && !this.storageFailure && (interaction || !this.quiet())) {
      for (const p of this.proposals) if (isScheduleProposal(p) && pending(p) && !p.offered
          && !p.snoozedUntil) {
        p.offered = true
      }
    }
    this.scheduleDeadline()
    if (this.consumerRecovery) for (const id of this.consumerRecovery) {
      if (!this.proposals.some(p => p.id === id && pending(p) && p.offered && !p.presented)) this.consumerRecovery.delete(id)
    }
    const generated = this.config.version === 2
    const available = p => !isScheduleProposal(p) && (!generated || (!this.failedGeneration.has(p.ruleId) && (this.rules().find(r => r.id === p.ruleId)?.intentRevision || (p.action !== null && this.authorizedAction(p, this.rules().find(r => r.id === p.ruleId))))))
    const recovering = p => this.consumerRecovery?.has(p.id) && p.offered && !p.presented && this.deliverable(p, false, true)
    let eligible = this.busy || this.storageFailure || (!generated && this.generationError) ? [] : this.proposals.filter(p => pending(p) && available(p) && (p.snoozedUntil ?? 0) <= this.now() && (recovering(p) || (this.revealAll && this.recoverable(p)) || (!p.offered && (!consumerReady || p.feedback === 'snooze') && this.deliverable(p, interaction)) || (interaction && p.offered && !p.presented && this.recoverable(p))))
    if (generated) {
      eligible.sort((a, b) => proposalPriority(this, a, b))
      if (!interaction && this.now() >= this.lastAttentionAt && this.now() - this.lastAttentionAt < (this.config.attentionCooldownMs ?? 60000)) eligible = eligible.filter(recovering)
      eligible = eligible.slice(0, this.config.maxPush)
    }
    if (interaction && this.revealAll && !this.busy && !this.storageFailure && !this.generationError) eligible.push(...this.proposals.filter(p => p.status === 'expired' && p.ridePreview?.handle))
    const priority = p => pending(p) && !p.offered ? 0 : pending(p) || p.rideEstimateAvailable === true ? 1 : 2
    const display = []
    for (const p of this.presentableProposals().sort((a, b) => priority(a) - priority(b) || (generated ? proposalPriority(this, a, b) : 0))) {
      if (Buffer.byteLength(JSON.stringify([...display, p])) > 48000) continue
      display.push(p)
    }
    const recovery = eligible.length > 0 && eligible.every(recovering)
    const popup = !this.busy && eligible.some(p => display.some(d => d.id === p.id))
    if (popup) for (const p of eligible) if (display.some(d => d.id === p.id)) {
      p.offered = true
      if (!recovering(p) && this.rules().find(r => r.id === p.ruleId)?.delivery === 'routine') p.routineDay = localTime(this.now(), this.config.quietHours?.timeZone ?? 'UTC').date
      Object.assign(display.find(d => d.id === p.id), { offered: p.offered, ...(p.routineDay ? { routineDay: p.routineDay } : {}) })
    }
    if (popup && !interaction && !recovery && generated) this.lastAttentionAt = this.now()
    try { this.persist() } catch (error) {
      this.storageFailure = true
      this.publish({ proposals: display.filter(p => !isScheduleProposal(p) && !isScheduledRideProposal(p)),
        popup: false, interaction, hiddenCount: this.proposals.length - display.length, error: storageError(error) })
      return
    }
    if (popup) {
      this.revealAll = false
      for (const p of eligible) if (display.some(d => d.id === p.id)) this.consumerRecovery?.delete(p.id)
    }
    this.publish({ proposals: display, popup, interaction, ...(recovery ? { recovery: true } : {}), hiddenCount: this.proposals.length - display.length,
      ...(this.generationError ? { error: this.generationError, ...(generated ? { partialFailure: true } : {}) } : {}) })
  }
  interact(revealAll = false) { this.revealAll ||= revealAll; this.emit(true) }
  recoverable(p) {
    const rule = this.rules().find(r => r.id === p.ruleId)
    const clock = localTime(this.now(), this.config.quietHours?.timeZone ?? 'UTC')
    const resumed = p.feedback === 'snooze' && typeof p.snoozedUntil === 'number' && p.snoozedUntil <= this.now()
    return rule && (p.snoozedUntil ?? 0) <= this.now() && !this.config.suppressed.includes(rule.id) && (resumed || rule.delivery !== 'routine' || (clock.time >= rule.at && this.config.routineDays[rule.id] !== clock.date))
  }
  uncertainAction(action, except = undefined) {
    return this.proposals.some(p => p !== except && p.action !== null && ['executing', 'unknown'].includes(p.status)
      && isDeepStrictEqual(p.action, { tool: action.tool, params: action.params }))
  }
  availableActions(rule, except = undefined) {
    return (rule.actions ?? []).filter(action => {
      if (this.uncertainAction(action, except)) return false
      if (action.tool === 'private_source_prepare_reply') return typeof this.prepareReply === 'function' && privateRule(rule) && this.privateSources?.canExecuteReview(action.params) === true
      if (action.tool === 'private_source_review') return privateRule(rule) && this.privateSources?.canExecuteReview(action.params) === true
      try { return this.canExecute?.(structuredClone({ tool: action.tool, params: action.params })) === true } catch { return false }
    })
  }
  async preparePrivateReply(params, context) {
    if (typeof this.prepareReply !== 'function' || !context.isCurrent()) throw Error('Reply preparation unavailable')
    const reviewed = await this.privateSources.executeReview(params, context)
    if (!context.isCurrent()) throw Error('Private source changed before reply preparation')
    const draft = await this.prepareReply({ source: reviewed.text, signal: context.signal })
    if (!context.isCurrent() || typeof draft?.text !== 'string' || !draft.text.trim() || draft.text.length > 4096) throw Error('Private reply draft unavailable')
    const verified = await this.privateSources.executeReview(params, context)
    if (!context.isCurrent() || verified.text !== reviewed.text) throw Error('Private source changed during reply preparation')
    return { outcome: 'completed', text: draft.text, receipt: { tool: 'private_source_prepare_reply',
      sourceId: params.sourceId, eventKey: context.sourceSnapshot.eventKey, readOnly: true, privateData: true,
      unsent: true, presentation: 'conversation' } }
  }
  authorizedAction(p, rule) {
    if (!rule) return false
    if (privateRule(rule)) {
      const action = this.availableActions(rule, p).find(action => action.id === p.actionId)
      return p.privateData === true && this.privateSources?.valid(p.sourceSnapshot) === true && !!action && p.ruleVersion === JSON.stringify(rule) && p.nextStep === action.label
        && JSON.stringify(p.action) === JSON.stringify({tool:action.tool,params:action.params})
    }
    if (rule.intentRevision) return p.action === null
    if (this.config.version === 2) {
      // Legacy read-only receipts retain feedback, but never acquire a new action.
      if (p.action === null) return true
      const action = this.availableActions(rule, p).find(action => action.id === p.actionId)
      return !!action && p.ruleVersion === JSON.stringify(rule) && p.nextStep === action.label
        && JSON.stringify(p.action) === JSON.stringify({ tool: action.tool, params: action.params })
    }
    if (!rule.coding) return JSON.stringify(p.action ?? null) === JSON.stringify(rule.action ?? null)
    const params = p.action?.params
    const scope = rule.coding
    return p.action?.tool === 'coding_task_history' && params?.target === scope.target && params.taskId === p.subject &&
      (!scope.taskId || params.taskId === scope.taskId) && typeof params.project === 'string' &&
      (params.project === scope.project || (!scope.taskId && params.project.startsWith(scope.project.replace(/\/$/, '') + '/'))) &&
      Object.keys(params).every(key => ['target', 'project', 'taskId'].includes(key))
  }
  deliverable(p, interaction = false, recovery = false) {
    const rule = this.rules().find(r => r.id === p.ruleId)
    if (!rule || this.config.suppressed.includes(rule.id) || (p.snoozedUntil ?? 0) > this.now()) return false
    const resumed = p.feedback === 'snooze' && typeof p.snoozedUntil === 'number' && p.snoozedUntil <= this.now()
    if (rule.delivery === 'routine' && !resumed) {
      const clock = localTime(this.now(), this.config.quietHours?.timeZone ?? 'UTC')
      if (clock.time < rule.at || this.config.routineDays[rule.id] === clock.date || (!recovery && this.proposals.some(q => q.ruleId === rule.id && q.routineDay === clock.date))) return false
    }
    if (interaction) return true
    if ((this.config.snoozed[rule.id] ?? 0) > this.now() || (this.quiet() && !rule.urgent)) return false
    if (rule.delivery === 'silent' || (!recovery && this.config.version === 1 && this.proposals.some(q => q !== p && q.ruleId === p.ruleId && pending(q) && q.offered))) return false
    return true
  }
  async evidence(rule, enforceCriteria = false) {
    if (privateRule(rule)) return this.privateSources?.evidence(rule) ?? null
    if (rule.intentRevision) return this.intents?.evidence(rule.id) ?? null
    if (rule.observations) {
      const evidence = []
      for (const o of rule.observations) {
        let reading
        try { reading = await this.read(o.readingId, this.controller.signal) } catch { return null }
        if (reading?.state !== 'live' || reading.id !== o.readingId || (o.liveWhen && field(reading.value, o.liveWhen.field) !== o.liveWhen.value)) return null
        for (const name of o.fields) {
          const value = field(reading.value, name)
          const measuredAt = observationMeasuredAt(reading, name, o.measuredAtField)
          if (typeof measuredAt !== 'string' || !['number', 'string', 'boolean'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value)) || (typeof value === 'string' && value.length > 256)) return null
          evidence.push({ readingId: o.readingId, field: name, value, state: 'live', measuredAt, ruleId: rule.id })
        }
      }
      return this.fresh({ evidence }) ? evidence : null
    }
    const readings = new Map()
    const ids = [...new Set(rule.conditions.map(c => c.readingId))]
    const results = await Promise.allSettled(ids.map(id => this.read(id, this.controller.signal)))
    results.forEach((r, i) => { if (r.status === 'fulfilled') readings.set(ids[i], r.value) })
    const evidence = []
    for (const c of rule.conditions) {
      const reading = readings.get(c.readingId)
      if (reading?.state !== 'live' || (reading.id !== undefined && reading.id !== c.readingId)) return null
      const value = field(reading.value, c.field)
      if (typeof value !== typeof c.value || (typeof value === 'number' && !Number.isFinite(value)) || (typeof value === 'string' && value.length > 256) || (enforceCriteria && !OPS[c.op](value, c.value))) return null
      const measuredAt = observationMeasuredAt(reading, c.field, c.measuredAtField)
      if (typeof measuredAt !== 'string') return null
      evidence.push({ readingId: c.readingId, field: c.field, value, state: reading.state, measuredAt, ruleId: rule.id })
    }
    return this.fresh({ evidence }) ? evidence : null
  }
  observeTask(target, task) {
    if (!task) return
    for (const rule of this.config.rules) {
      const scope = rule.coding
      if (!scope || scope.target !== target || (scope.taskId && scope.taskId !== task.taskId) ||
          typeof task.project !== 'string' || !(task.project === scope.project || (!scope.taskId && task.project.startsWith(scope.project.replace(/\/$/, '') + '/')))) continue
      const key = `${rule.id}:${task.taskId}`
      const previous = this.seenTurns.get(key)
      if (codingWorking(task) || task.lifecycle === 'launching') this.seenTurns.set(key, {
        working: codingWorking(task), updatedAt: task.updatedAt, finished: false,
        lastTurnId: task.lastTurnId,
        deliveredTurnId: previous?.deliveredTurnId,
      })
    }
  }
  async codingEvidence(rule, identity) {
    if (!this.codingStatus) return null
    let task
    try { task = await this.codingStatus(identity, this.controller.signal) } catch { return null }
    const key = `${rule.id}:${identity.taskId}`
    if (task?.taskId !== identity.taskId || task.project !== identity.project) return null
    const previous = this.seenTurns.get(key)
    const working = codingWorking(task)
    const finished = task.turnOutcome === 'finished' && (task.activity === 'idle' || (task.lifecycle === 'ended' && task.state === 'finished') ||
      task.lifecycle === 'interrupted')
    const newTerminalTurn = previous !== undefined && typeof task.lastTurnId === 'string' && task.lastTurnId !== previous.lastTurnId
    const finishedPending = finished && (!task.lastTurnId || task.lastTurnId !== previous?.deliveredTurnId) &&
      (previous?.working || newTerminalTurn || (previous?.finishedPending &&
        (task.lastTurnId !== undefined || previous.lastTurnId !== undefined
          ? typeof task.lastTurnId === 'string' && previous.lastTurnId === task.lastTurnId
          : previous.updatedAt === task.updatedAt)))
    this.seenTurns.set(key, { working, updatedAt: task.updatedAt, finished, finishedPending,
      lastTurnId: task.lastTurnId, deliveredTurnId: previous?.deliveredTurnId,
    })
    const existing = this.proposals.some(p => p.ruleId === rule.id && p.subject === identity.taskId && pending(p))
    if (!finished || (!finishedPending && !existing)) return null
    return [{ readingId: `pi-tasks:${rule.coding.target}:${task.taskId}`, field: 'turnOutcome', value: 'finished', state: 'live', measuredAt: task.updatedAt, ruleId: rule.id },
      { readingId: `pi-tasks:${rule.coding.target}:${task.taskId}`, field: 'verification', value: task.verification ?? 'not_run', state: 'live', measuredAt: task.updatedAt, ruleId: rule.id }]
  }
  consumeCoding(rule, identity, evidence) {
    if (!rule.coding) return
    const receipt = this.seenTurns.get(`${rule.id}:${identity.taskId}`)
    if (receipt?.updatedAt === evidence[0].measuredAt) {
      receipt.finishedPending = false
      receipt.deliveredTurnId = receipt.lastTurnId
    }
  }
  /**
   * Clear the failure of a rule the current round does not generate for.
   *
   * A failure is evidence about the round that established it. A rule that has no
   * fresh evidence, or that the owner muted, is not generated again, so its older
   * failure is not evidence about now. Retaining it would block every other topic.
   */
  clearGenerationFailure(ruleId) {
    if (!this.failedGeneration.delete(ruleId)) return
    if (!this.failedGeneration.size) this.generationError = ''
  }
  async readProposals() {
    await this.inflight
    if (this.closed || this.storageFailure || (this.generationError && (this.config.version !== 2 || !this.presentableProposals().some(pending)))) throw Error('Suggestions unavailable')
    this.interact(true)
    if (this.storageFailure) throw Error('Suggestions unavailable')
    return this.presentableProposals()
  }
  tick(trigger = { kind: 'heartbeat', readingIds: [] }) {
    const selected = this.selectedSources()
    if (!trigger || Object.keys(trigger).some(key => !['kind', 'readingIds'].includes(key)) || !['heartbeat', 'service_push', 'schedule_due', 'intent_due'].includes(trigger.kind) || !Array.isArray(trigger.readingIds) || trigger.readingIds.length > 32 || (trigger.kind !== 'service_push' && trigger.readingIds.length) || (trigger.kind === 'service_push' && !trigger.readingIds.length) || !trigger.readingIds.every(id => typeof id === 'string' && ID.test(id) && selected.has(id))) return Promise.reject(Error('Invalid generation trigger'))
    trigger = { kind: trigger.kind, readingIds: [...new Set(trigger.readingIds)] }
    if (this.closed || this.storageFailure || this.responding) return Promise.resolve()
    if (this.running) return this.inflight
    this.running = true
    this.inflight = this.pollRules(trigger).finally(() => { this.running = false; if (this.pushIds.size) this.schedulePush() })
    return this.inflight
  }
  async pollRules(trigger) {
    if (this.scheduleConflict) {
      await this.scheduleConflict.refresh(this, trigger)
      if (this.closed || this.responding) return
      this.emit()
    }
    if (trigger.kind === 'schedule_due') return
    if (trigger.kind === 'intent_due') {
      await this.intents?.prepare(this, { timedOnly: true })
      await this.privateSources?.prepare(this.controller.signal, this, { scheduledOnly: true })
      if (!this.closed && !this.responding) await pollGenerated(this, trigger, {
        now: new Date(this.now()).toISOString(), local: localTime(this.now(), this.config.quietHours?.timeZone ?? 'UTC'),
        quiet: this.quiet(), busy: this.busy,
      }, [...(this.intents?.rules({ timedOnly: true }) ?? []), ...(this.privateSources?.rules({ scheduledOnly: true }) ?? [])])
      return
    }
    await this.privateSources?.prepare(this.controller.signal, this, { includeScheduled: trigger.kind !== 'service_push' })
    resumePrivateFeedback(this)
    await this.intents?.prepare(this, trigger.kind === 'service_push' ? { readingIds: trigger.readingIds } : undefined)
    if (this.closed || this.responding) return
    if (this.config.version === 1 && (this.intents || this.privateSources)) await pollGenerated(this, trigger, { now: new Date(this.now()).toISOString(), local: localTime(this.now(), this.config.quietHours?.timeZone ?? 'UTC'), quiet: this.quiet(), busy: this.busy }, [...(this.intents?.rules() ?? []), ...(this.privateSources?.rules() ?? [])])
    if (this.config.version === 2) return pollGenerated(this, trigger, { now: new Date(this.now()).toISOString(), local: localTime(this.now(), this.config.quietHours?.timeZone ?? 'UTC'), quiet: this.quiet(), busy: this.busy })
    const revision = this.revision
    const candidates = []
    for (const rule of this.config.rules) {
      const dependencies = rule.coding ? [`pi-tasks.${rule.coding.target}`] : rule.conditions.map(c => c.readingId)
      if (trigger.kind === 'service_push' && !dependencies.some(id => trigger.readingIds.includes(id))) continue
      if (this.closed || this.responding || revision !== this.revision) return
      if (this.config.suppressed.includes(rule.id) || (this.config.snoozed[rule.id] ?? 0) > this.now()) { this.clearGenerationFailure(rule.id); continue }
      let identities = [rule.coding]
      if (rule.coding && !rule.coding.taskId) {
        try {
          const tasks = await this.codingList?.(rule.coding, this.controller.signal) ?? []
          identities = tasks.filter(task => typeof task.project === 'string' &&
            (task.project === rule.coding.project || task.project.startsWith(rule.coding.project.replace(/\/$/, '') + '/')) &&
            /^([0-9a-f]{8}-)([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(task.taskId))
            .map(task => ({ target: rule.coding.target, project: task.project, taskId: task.taskId }))
        } catch { identities = [] }
      }
      if (this.closed || this.responding || revision !== this.revision) return
      if (!identities.length) { this.clearGenerationFailure(rule.id); continue }
      for (const identity of identities) {
        if (this.closed || this.responding || revision !== this.revision) return
        const evidence = rule.coding ? await this.codingEvidence(rule, identity) : await this.evidence(rule, true)
        if (this.closed || this.responding || revision !== this.revision) return
        const current = this.proposals.find(p => p.ruleId === rule.id && p.subject === (identity?.taskId ?? rule.id) && pending(p))
        if (!evidence || !this.fresh({ evidence })) {
          if (current && !rule.coding) current.status = 'expired'
          // A rule the round does not generate for cannot hold an older failure.
          this.clearGenerationFailure(rule.id)
          continue
        }
        if (this.proposals.some(p => p.ruleId === rule.id && p.subject === (identity?.taskId ?? rule.id) && (['executing', 'unknown'].includes(p.status) || (p.status === 'completed' && this.now() - Date.parse(p.completedAt) < this.config.cooldownMs)))) continue
        candidates.push({ id: `c${candidates.length}`, ruleId: rule.id, rule, identity, current, advice: rule.advice, criteria: rule.conditions ?? [], evidence })
      }
    }
    if (this.closed || this.responding || revision !== this.revision) return
    for (const c of candidates) this.clearGenerationFailure(c.ruleId)
    if (!this.failedGeneration.size) this.generationError = ''
    for (const { rule, identity, current, evidence } of candidates) {
        if (this.closed || this.responding || revision !== this.revision) return
        if (!this.fresh({ evidence })) { if (current) current.status = 'expired'; this.consumeCoding(rule, identity, evidence); continue }
        if (current) { current.evidence = evidence; this.consumeCoding(rule, identity, evidence); continue }
        const id = randomUUID()
        const action = rule.coding ? { tool: 'coding_task_history', params: identity } : rule.action
        const confirmation = action?.tool === 'memory_update'
          ? `记住 ${action.params.category}：${action.params.value}` : `确认执行 ${id}`
        const proposal = { id, ruleId: rule.id, ruleVersion: JSON.stringify(rule), subject: identity?.taskId ?? rule.id, status: 'pending', evidence, advice: rule.advice,
          action: action ?? null, confirmation: action ? confirmation : '', offered: false, presented: false, createdAt: new Date(this.now()).toISOString(), result: '' }
        try { proposal.advice = await this.phrase({ evidence: structuredClone(evidence), advice: rule.advice, signal: this.controller.signal }) } catch { proposal.advice = rule.advice }
        if (typeof proposal.advice !== 'string' || !proposal.advice.trim()) proposal.advice = rule.advice
        proposal.advice = proposal.advice.slice(0, 1000)
        if (this.closed || this.responding || revision !== this.revision || this.config.suppressed.includes(rule.id) || (this.config.snoozed[rule.id] ?? 0) > this.now()) continue
        if (!this.fresh(proposal)) proposal.status = 'expired'
        this.proposals.push(proposal)
        this.consumeCoding(rule, identity, evidence)
        if (this.proposals.length > 64) {
          const removable = this.proposals.findIndex(p => !feedbackPending(this, p) && !['pending', 'executing', 'unknown'].includes(p.status))
          if (removable >= 0) this.proposals.splice(removable, 1)
          else this.proposals.pop()
        }
    }
    this.emit()
  }
  async respond(id, decision, confirmation = '', ownsAgentTurn = false) {
    if (!PROPOSAL_DECISIONS.includes(decision)) throw Error('Invalid proposal decision')
    const p = this.proposals.find(p => p.id === id)
    const generationBlocked = this.generationError && (this.config.version !== 2 || this.failedGeneration.has(p?.ruleId))
    if (this.closed || this.storageFailure || (decision === 'accept' && generationBlocked) || this.responding || (this.busy && !ownsAgentTurn)) throw Error('Proposal response busy or unavailable')
    if (isScheduleProposal(p)) {
      if (!this.fresh(p) || !pending(p) || !p.offered || !['ignore', 'snooze'].includes(decision)) throw Error('Suggestion response unavailable')
      if (decision === 'ignore') this.scheduleConflict.dismiss(this, p)
      else {
        p.feedback = 'snooze'
        p.snoozedUntil = this.now() + this.config.cooldownMs
        p.offered = false
        p.presented = false
      }
      this.emit()
      if (this.storageFailure) throw Error('Suggestion response unavailable')
      return structuredClone(p)
    }
    const feedbackRetry = decision !== 'accept' && p?.feedbackLearning?.decision === decision && ['failed', 'unavailable'].includes(p?.feedbackLearning?.status)
    const completedFeedback = p?.status === 'completed' && (['useful', 'irrelevant', 'incorrect'].includes(decision) || feedbackRetry)
    if (!p || (!pending(p) && !feedbackRetry && !completedFeedback)) throw Error('Proposal no longer pending')
    if (p.action !== null && decision === 'done') throw Error('Feedback completion is only available for read-only recommendations')
    if (completedFeedback && p.feedback === decision && p.feedbackLearning?.decision === decision
      && ['queued', 'running', 'applied'].includes(p.feedbackLearning.status)) return structuredClone(p)
    this.revision++
    this.interactionRevision++
    this.responding = true
    let completed = false
    try {
      if (completedFeedback || ['done', 'snooze', 'useful', 'irrelevant', 'incorrect'].includes(decision) || (decision === 'ignore' && this.config.version === 2)) {
        const committed = structuredClone(p), handled = structuredClone(this.handledOccurrences), feedbackMemory = structuredClone(this.feedbackMemory)
        queueFeedback(this, p, decision)
        p.feedback = decision
        if (!completedFeedback) {
          if (decision === 'done') { p.status = 'completed'; p.completedAt = new Date(this.now()).toISOString() }
          else if (['ignore', 'irrelevant', 'incorrect'].includes(decision)) p.status = 'ignored'
          else if (decision === 'snooze') {
            p.snoozedUntil = this.now() + this.config.cooldownMs
            p.offered = false
            p.presented = false
          }
        }
        try { this.persist() } catch (error) {
          for (const key of Object.keys(p)) delete p[key]
          Object.assign(p, committed)
          this.handledOccurrences = handled
          this.feedbackMemory = feedbackMemory
          this.storageFailure = true
          this.generationError = storageError(error)
          throw error
        }
      } else if (['ignore', 'mute'].includes(decision)) {
        if (isIntentRuleId(p.ruleId)) {
          if (decision === 'mute') this.intents.mute(p.ruleId)
          for (const related of this.proposals) if (related.ruleId === p.ruleId && pending(related)) related.status = 'ignored'
          queueFeedback(this, p, decision)
          this.persist()
          completed = true
          return structuredClone(p)
        }
        const next = structuredClone(this.config)
        if (decision === 'mute') next.suppressed = [...new Set([...next.suppressed, p.ruleId])]
        next.snoozed[p.ruleId] = this.now() + next.cooldownMs
        await this.save(next)
        this.config = next
        p.status = 'ignored'
        queueFeedback(this, p, decision)
        if (decision === 'mute') for (const related of this.proposals) if (related.ruleId === p.ruleId && pending(related)) related.status = 'ignored'
      } else if (decision === 'accept') {
        if (!p.presented) throw Error('Proposal must be presented before confirmation')
        if (!p.action || confirmation !== p.confirmation) throw Error('Exact confirmation required')
        const rule = this.rules().find(r => r.id === p.ruleId)
        if (!this.authorizedAction(p, rule)) { p.status = 'expired'; throw Error('Proposal action no longer authorized') }
        const expectedConfirmation = p.action.tool === 'memory_update' ? `记住 ${p.action.params.category}：${p.action.params.value}` : `确认执行 ${p.id}`
        if (confirmation !== expectedConfirmation) throw Error('Exact owner action confirmation required')
        const sources = rule.coding ? [`pi-tasks.${rule.coding.target}`] : (rule.observations ?? rule.conditions).map(source => source.readingId)
        const revisions = [...new Set(sources)].map(source => [source, this.sourceRevisions.get(source) ?? 0])
        const sourcesCurrent = () => revisions.every(([source, revision]) => (this.sourceRevisions.get(source) ?? 0) === revision)
        const bindingCurrent = () => {
          if (this.closed || this.controller.signal.aborted || !this.proposals.includes(p) || !sourcesCurrent() || !this.fresh(p)) return false
          const selected = this.rules().find(current => current.id === p.ruleId)
          return !!selected && p.ruleVersion === JSON.stringify(selected) && p.confirmation === confirmation && this.authorizedAction(p, selected)
        }
        const evidence = rule.coding ? (this.fresh(p) ? p.evidence : null) : await this.evidence(rule, true)
        if (!evidence) { p.status = 'expired'; throw Error('Proposal expired; read fresh data before another action') }
        if ((this.config.version === 2 || p.privateData === true) && p.actionId && observationKey(evidence) !== p.observationKey) {
          p.status = 'expired'; throw Error('Proposal observations changed; generate a fresh action')
        }
        // Source reads can outlive this Watch or its selected capability.
        if (this.closed || this.controller.signal.aborted) throw Error('Proposal Watch stopped during confirmation')
        if (!sourcesCurrent()) { p.status = 'expired'; throw Error('Proposal source changed during confirmation') }
        p.evidence = evidence
        if (!bindingCurrent()) { p.status = 'expired'; throw Error('Proposal action no longer authorized') }
        const isCurrent = () => {
          try { return p.status === 'executing' && bindingCurrent() } catch { return false }
        }
        // Reserve before awaiting: any failure is uncertain and cannot replay this action.
        p.status = 'executing'
        this.persist()
        this.emit()
        if (this.storageFailure) throw Error('Private proposal state unavailable; action was not executed')
        try {
          if (!isCurrent()) throw Error('Proposal Watch stopped or action changed before execution')
          const result = p.action.tool === 'private_source_prepare_reply'
            ? await this.preparePrivateReply(structuredClone(p.action.params), { signal: this.controller.signal, isCurrent, sourceSnapshot: structuredClone(p.sourceSnapshot) })
            : p.action.tool === 'private_source_review'
            ? await this.privateSources.executeReview(structuredClone(p.action.params),{signal:this.controller.signal,isCurrent,sourceSnapshot:structuredClone(p.sourceSnapshot)})
            : await this.execute(p.action.tool, structuredClone(p.action.params), confirmation, { signal: this.controller.signal, isCurrent })
          if (typeof result === 'string') {
            p.result = result.slice(0, 4096); p.status = 'completed'
          } else {
            if (!result || !['completed', 'accepted', 'unknown', 'failed'].includes(result.outcome) || typeof result.text !== 'string'
              || (result.receipt !== undefined && (typeof result.receipt !== 'object' || result.receipt === null || JSON.stringify(result.receipt).length > 8192))) throw Error('Invalid execution receipt')
            p.execution = { outcome: result.outcome, ...(result.receipt !== undefined ? { receipt: structuredClone(result.receipt) } : {}) }
            const prefix = { completed: '', accepted: '指令已受理，执行结果仍需核实。', unknown: '执行结果未确认，请核实原操作，不要重复执行。', failed: '操作失败；请核实原操作，不要重复执行。' }[result.outcome]
            p.result = `${prefix}${result.text}`.slice(0, 4096)
            p.status = result.outcome === 'completed' ? 'completed' : 'unknown'
          }
          if (p.status === 'completed') p.completedAt = new Date(this.now()).toISOString()
        } catch {
          p.status = 'unknown'
          p.result = '执行结果未确认；请通过原工具核实，不要重复执行。'
        }
        this.persist()
        if (!privateRule(rule)) {
          const next = structuredClone(this.config)
          next.snoozed[p.ruleId] = this.now() + next.cooldownMs
          try { await this.save(next); this.config = next } catch { p.result += '\n未能保存限频配置，请检查 owner 配置。' }
        }
      } else throw Error('Invalid proposal decision')
      completed = true
    } finally {
      this.responding = false
      this.emit()
      if (completed && !this.storageFailure) scheduleFeedback(this)
      if (completed && !this.storageFailure) {
        try { void Promise.resolve(this.onFeedback({ decision, at: new Date(this.now()).toISOString(), ruleId: p.ruleId,
          })).catch(() => {}) } catch { /* Diagnostics cannot change a committed response. */ }
      }
    }
    return structuredClone(p)
  }
}
