import { createHash } from 'node:crypto'
import { AlmaBriefPipeline } from './recommendations/index.mjs'
import { GenerationRegistry } from './alma/generation-registry.mjs'
import { generationDeadlineMs } from './alma/isolated-generation.mjs'
import { DEFAULT_OVERVIEW_PREFERENCES, isExcludedOverviewSource } from './overview-preferences.mjs'
import { projectHydraSnapshot } from './producer-readings.mjs'
import {
  HOME_MAX_CHARACTERS, resolveHomeTemplate, homeFactVariables, compileHomeSelection,
  generateHomeSelection, normalizeHomeSelection, parseHomeSelection, homeSelectionFormat,
  homeSelectionInstructions, withOwnerFacts, rebindHomeSelection, stripHomeJoiner,
} from './home-template.mjs'
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const STATES = new Set(['live', 'stale', 'unavailable', 'unconfigured', 'unauthorized', 'error'])
const ICONS = new Set(['sessions', 'plants', 'weather', 'mail', 'calendar', 'tasks', 'reading', 'portfolio', 'quota', 'apps', 'status'])
const MAX_AGE_MS = 15 * 60 * 1000
const MIN_GENERATION_INTERVAL_MS = 15 * 60 * 1000
const MAX_RETRY_INTERVAL_MS = 30 * 60 * 1000
const MEASUREMENT_TIMES = new Set(['asOf', 'measuredAt', 'updatedAt', 'publishedAt'])

function homeDeclaration(home) {
  if (home === undefined) return undefined
  if (!home || typeof home !== 'object' || Array.isArray(home)
    || Object.keys(home).some(key => !['mode', 'priority', 'icon', 'fields'].includes(key))
    || !['required', 'optional', 'hidden'].includes(home.mode)
    || !Number.isInteger(home.priority) || home.priority < 0 || home.priority > 100 || !ICONS.has(home.icon)
    || !Array.isArray(home.fields) || home.fields.length > 16 || new Set(home.fields).size !== home.fields.length
    || home.fields.some(field => typeof field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(field))) throw Error('Invalid home declaration')
  return { ...home, fields: [...home.fields] }
}

function semanticValue(value) {
  if (Array.isArray(value)) return value.map(semanticValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !MEASUREMENT_TIMES.has(key)).map(([key, data]) => [key, semanticValue(data)]))
}

// yetone/alma 3bf6b2f674418c2fb5240bb81598e7f439d32ed7
// server-go/internal/threadbriefs/pipeline.go collectMaterial and runBriefJob.
// See ./agent-tasks/ALMA-LICENSE. Hash every eligible structured fact here.
// Truncating the input like a chat transcript could conceal a changed reading.
const materialHash = (value, replacer = undefined) => createHash('sha256').update(JSON.stringify(value, replacer)).digest('hex').slice(0, 32)
const contentFingerprint = readings => materialHash(semanticValue(readings))
// Numerical measurements can update a binding. A changed record identity
// requires rebinding, even when its ID is also a number.
const layoutFingerprint = readings => materialHash(semanticValue(readings), (key, value) =>
  typeof value === 'number' && !['id', 'sessionId', 'taskId'].includes(key) ? { measurement: true } : value)
const partialValue = value => typeof value === 'string' ? value.length > 8192 : Boolean(value && typeof value === 'object'
  && (value.truncated === true || value.incomplete === true || Object.values(value).some(partialValue)))

function failureKind(stage, error, code, status) {
  if (status === 429) return 'provider_rate_limited'
  if (status >= 500) return 'provider_server_error'
  if (status >= 400) return 'provider_request_rejected'
  if (code && /^E[A-Z0-9_]+$/.test(code)) return 'transport_failure'
  if (error?.name === 'TimeoutError' || error?.message === 'Suggestion generation timed out') return 'generation_timeout'
  if (error?.name === 'SyntaxError') return 'invalid_model_json'
  if (stage === 'readings') return 'reading_failure'
  if (stage === 'validate') return 'invalid_model_output'
  return 'generation_failure'
}

export const homeInstructions = homeSelectionInstructions

// All batches and their corrections share the original Overview deadline.
export function generateBriefing({ readings, now, previous, preferences, signal }, { generate, lifetime, timeoutMs }) {
  const duration = generationDeadlineMs(timeoutMs)
  const deadlineAt = Date.now() + duration
  const deadline = AbortSignal.timeout(duration)
  const combined = AbortSignal.any(signal ? [lifetime, deadline, signal] : [lifetime, deadline])
  return generateHomeSelection(readings, {
    now, previous, preferences, signal: combined,
    choose: (request, variables, batchSignal) => generate({
      instructions: homeInstructions,
      parse: parseHomeSelection,
      signal: batchSignal, timeoutMs: Math.max(1000, deadlineAt - Date.now()),
      formatCorrection: error => error?.code === 'home_character_budget'
        ? `Your previous selection exceeded ${request.maxCharacters} characters across both items. For a smaller selection, choose one displayable selector. ${homeSelectionFormat}`
        : homeSelectionFormat,
      serialize: input => JSON.stringify({
        task: homeSelectionFormat, ...input,
        variables: input.formatCorrection ? input.variables.filter(fact => fact.displayable) : input.variables,
      }),
      validate: raw => {
        const selected = normalizeHomeSelection(raw, variables)
        if (selected.items.some(item => item.sources.some(index => !request.variables[index].displayable))) throw Error('Home selection exceeds display budget')
        validateHomeBriefing(compileHomeSelection(selected, variables), readings, now, preferences)
      },
    }, request),
  })
}

/** Validate whole statements; truncation could change their factual meaning. */
export function validateHomeBriefing(template, readings, now, preferences) {
  const { items } = resolveHomeTemplate(template, readings, now, preferences)
  if (items.reduce((sum, item) => sum + item.text.length, 0) > HOME_MAX_CHARACTERS) {
    throw Object.assign(Error('Home sentence too long'), { code: 'home_character_budget' })
  }
  return items.map(item => {
    if (!item.text.trim() || /[\x00-\x08\x0b-\x1f]/.test(item.text)) throw Error('Invalid home statement')
    if (item.segments.some(segment => !ICONS.has(segment.icon) || !segment.text.trim())) throw Error('Invalid home segments')
    const sources = item.readingIds.map(id => {
      const source = readings.find(r => r.id === id)
      if (!source) throw Error('Unknown home source')
      return { id: source.id, label: source.label, state: source.state,
        ...(Number.isFinite(source.updatedAt) ? { updatedAt: source.updatedAt } : {}) }
    })
    return { text: item.text, sources, segments: item.segments.map(segment => ({ ...segment })) }
  })
}

function displayItems(selection, readings, now, preferences) {
  const template = withOwnerFacts(selection, readings, now, preferences)
  return validateHomeBriefing(template, readings, now, preferences)
}

// Withdrawn sources lose their selection. Temporary read failures remain in the catalog.
function retainVisibleSelection(raw, readings, visible, now, preferences = DEFAULT_OVERVIEW_PREFERENCES) {
  const ids = new Set(visible.map(source => source.id))
  if (raw.items.every(item => item.readingIds.every(id => ids.has(id)))) return raw
  const facts = homeFactVariables(readings, now, preferences)
  const items = raw.items.flatMap(item => {
    const sources = item.segments.flatMap(segment => {
      const example = stripHomeJoiner(segment.text)
      const index = facts.findIndex(fact => fact.example === example && ids.has(fact.id))
      return index < 0 ? [] : [index]
    })
    return sources.length ? [{ sources }] : []
  })
  return items.length ? compileHomeSelection({ items }, facts) : null
}

/** A read-only, replaceable home synthesis, independent of voice and proposals. */
export class HomeBriefing {
  constructor({ list, read, generate, publish, onFailure = (_failure) => {}, now = Date.now, readTimeoutMs = 10000, preferences = DEFAULT_OVERVIEW_PREFERENCES }) {
    this.template = null
    this.templateCreatedAt = 0
    this.templateLayout = ''
    this.templateReadings = null
    this.templateReadingsAt = 0
    this.nextGenerationAt = 0
    this.generationFailures = 0
    this.list = list
    this.read = read
    this.generate = generate
    this.publish = publish
    this.onFailure = onFailure
    this.now = now
    this.readTimeoutMs = readTimeoutMs
    this.preferences = preferences
    this.hydra = null
    this.coverage = undefined
    this.frame = { state: 'unavailable', items: [], generatedAt: 0, omittedSources: 0 }
    this.revision = 0
    this.fingerprint = ''
    this.closed = false
    this.started = false
    this.pipeline = new AlmaBriefPipeline()
    this.generations = new GenerationRegistry()
    this.refreshSources = null
    this.controller = null
  }

  get pending() { return this.pipeline.current ?? null }

  emit(state, extra = {}) {
    if (this.closed) return
    const coverage = Object.hasOwn(extra, 'items') ? this.coverage : this.frame.coverage ?? this.coverage
    const { hydra: previousHydra, ...base } = this.frame
    this.frame = { ...base, state, ...extra, ...(this.hydra ? { hydra: this.hydra } : {}) }
    if (coverage) this.frame.coverage = { ...coverage, selectedSources: new Set(this.frame.items.flatMap(item => item.sources.map(source => source.id))).size }
    this.publish(this.frame)
  }

  start() {
    if (this.started || this.closed) return
    this.started = true
    this.pipeline.startTimer(60000, () => { void this.refresh() })
  }

  invalidate() {
    if (this.closed) return
    this.revision++
    this.schedule()
  }

  schedule() {
    if (this.started) this.pipeline.schedule('overview', 1000, () => { void this.refresh() })
  }

  recordHydra(readings) {
    const source = readings.find(reading => reading.id === 'odk.tile.hydra')
    this.hydra = source ? projectHydraSnapshot(source.value, this.now(), source.state) : null
  }

  publishDeferred(readings, omittedSources, loading = false) {
    this.recordHydra(readings)
    const now = this.now()
    let selection
    if (this.template && this.templateReadings) {
      this.template = retainVisibleSelection(this.template, this.templateReadings, readings, this.templateReadingsAt, this.preferences)
      try {
        if (this.template) selection = rebindHomeSelection(this.template, this.templateReadings, readings, now, this.templateReadingsAt, this.preferences)
      } catch { /* An obsolete selection cannot supply new facts. */ }
    }
    const items = displayItems(selection ?? { items: [] }, readings, now, this.preferences)
    // A temporary outage can change visible bindings without changing the
    // material hash. Recheck the selected identities when the source returns.
    this.fingerprint = ''
    const retained = selection && (selection.items.length || !this.template.items.length)
    const fresh = retained && !this.generationFailures && now - this.templateCreatedAt < MAX_AGE_MS
    const state = loading ? 'loading' : this.generationFailures ? 'error'
      : !items.length ? fresh ? 'empty' : 'stale'
      : items.every(item => item.sources.every(source => source.state === 'live')) ? 'live' : 'stale'
    this.emit(state, { items, generatedAt: fresh ? this.templateCreatedAt : 0, omittedSources })
  }

  async readSource(id, signal, revision = this.revision) {
    const controller = new AbortController()
    const abort = () => controller.abort(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    let timer, cancel
    const cancelled = new Promise((_, reject) => {
      cancel = () => reject(Error('Home source unavailable'))
      controller.signal.addEventListener('abort', cancel, { once: true })
      if (controller.signal.aborted) cancel()
      timer = setTimeout(() => controller.abort(), this.readTimeoutMs)
    })
    const read = Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      if (revision === this.revision) return this.read(id, controller.signal)
    })
    try { return await Promise.race([read, cancelled]) }
    finally { clearTimeout(timer); signal.removeEventListener('abort', abort); controller.signal.removeEventListener('abort', cancel) }
  }

  // As in threadbriefs/pipeline.go collectMaterial, gather eligible facts
  // without committing them. The owner of the generation checks the revision.
  async collectMaterial(signal) {
    const revision = this.revision
    const catalog = await this.list(signal)
    signal.throwIfAborted()
    if (revision !== this.revision) return
    if (!Array.isArray(catalog)) throw Error('Invalid source catalog')
    const eligible = catalog.filter(e => e && e.home?.mode !== 'hidden' && !isExcludedOverviewSource(e, this.preferences))
    const entries = eligible.filter(e => typeof e.id === 'string' && ID.test(e.id)
      && typeof e.label === 'string' && e.label.trim() && e.label.length <= 128 && !/[\x00-\x1f]/.test(e.label))
      .map(entry => ({ ...entry, ...(entry.home !== undefined ? { home: homeDeclaration(entry.home) } : {}) }))
    const results = new Array(entries.length)
    let cursor = 0
    await Promise.all(Array.from({ length: Math.min(4, entries.length) }, async () => {
      while (cursor < entries.length && !signal.aborted && revision === this.revision) {
        const index = cursor++
        try { results[index] = { status: 'fulfilled', value: await this.readSource(entries[index].id, signal, revision) } }
        catch { results[index] = { status: 'rejected' } }
      }
    }))
    signal.throwIfAborted()
    if (revision !== this.revision) return
    const readings = []
    let failedSources = 0, incompleteSources = 0
    for (const [index, result] of results.entries()) {
      const entry = entries[index]
      const value = result.status === 'fulfilled' ? result.value : null
      const valid = value && value.id === entry.id && STATES.has(value.state)
        && (value.value === null || (typeof value.value === 'object' && !Array.isArray(value.value)))
      const home = { ...(entry.home ? { home: entry.home } : {}),
        ...(typeof entry.serviceId === 'string' && ID.test(entry.serviceId) && entry.serviceId !== entry.id ? { serviceId: entry.serviceId } : {}) }
      const selected = valid && value.value && entry.home ? Object.fromEntries(entry.home.fields.filter(field => Object.hasOwn(value.value, field)).map(field => [field, value.value[field]])) : value?.value
      let source = valid ? { id: entry.id, label: entry.label, kind: entry.kind, state: value.state, value: selected, ...home,
        ...(Number.isFinite(value.updatedAt) && value.updatedAt >= 0 && value.updatedAt <= 8640000000000000 ? { updatedAt: value.updatedAt } : {}) }
        : { id: entry.id, label: entry.label, kind: entry.kind, state: 'unavailable', value: null, ...home }
      if (Buffer.byteLength(JSON.stringify(source)) > 65536) source = { ...source, state: 'error', value: null }
      if (!valid || source.state !== 'live') failedSources++
      if (partialValue(source.value)) incompleteSources++
      readings.push(source)
    }
    const omittedSources = eligible.length - readings.length
    const coverage = { totalSources: entries.length + omittedSources, readSources: entries.length, failedSources, incompleteSources }
    return { revision, readings, omittedSources, coverage }
  }

  refresh() {
    if (this.closed) return Promise.resolve()
    if (this.pending) this.refreshSources?.()
    return this.pipeline.enqueue('overview', () => !this.closed, () => this.runBriefJob())
  }

  runBriefJob() {
    const revision = this.revision
    const controller = new AbortController()
    this.controller = controller
    const current = () => !this.closed && !controller.signal.aborted && this.controller === controller
    const snapshot = async () => {
      const first = await this.collectMaterial(controller.signal)
      return current() && first?.revision !== this.revision ? this.collectMaterial(controller.signal) : first
    }
    const accept = material => {
      if (!current()) return false
      if (material?.revision !== this.revision) {
        // A second invalidation defers this check until the next scheduled read.
        this.hydra = null
        this.coverage = undefined
        this.emit('stale', { items: [], generatedAt: 0, omittedSources: 0, coverage: undefined })
        return false
      }
      this.coverage = material.coverage
      return true
    }
    return (async () => {
      let stage = 'readings'
      let attempted = false
      let generating = false
      try {
        // Keep current measurements independent of a slow model. Reuse the
        // owned read operation, coalesce pushes, and retain the model request.
        this.refreshSources = () => {
          if (!generating || !current()) return
          const claim = Symbol('refresh')
          if (!this.generations.claimIdle('sources', claim)) return
          const generation = this.generations.own('sources', claim, claim)
          void this.collectMaterial(controller.signal).then(fresh => {
            if (!current() || !generating || !this.generations.isCurrent(generation)) return
            if (fresh?.revision !== this.revision) { this.schedule(); return }
            this.coverage = fresh.coverage
            this.publishDeferred(fresh.readings, fresh.omittedSources, true)
          }).catch(() => {
            if (current() && generating) this.emit(this.frame.items.length ? 'stale' : 'unavailable')
          }).finally(() => { this.generations.end('sources', claim, generation.gid) })
        }
        const initial = await snapshot()
        if (!accept(initial)) return
        const { readings, omittedSources } = initial
        this.recordHydra(readings)
        if (this.template && this.templateReadings) this.template = retainVisibleSelection(this.template, this.templateReadings, readings, this.templateReadingsAt, this.preferences)
        if (!readings.length) {
          this.fingerprint = ''
          this.emit(omittedSources ? 'unavailable' : 'empty', { items: [], generatedAt: 0, omittedSources })
          return
        }
        const layout = layoutFingerprint(readings)
        if (this.generationFailures && this.now() < this.nextGenerationAt) {
          this.publishDeferred(readings, omittedSources)
          return
        }
        if (!this.generationFailures && this.template && this.templateLayout === layout && this.now() - this.templateCreatedAt < MAX_AGE_MS) {
          try {
            const fingerprint = contentFingerprint(readings)
            const items = displayItems(this.template, readings, this.now(), this.preferences)
            const state = items.length ? 'live' : 'empty'
            if (fingerprint !== this.fingerprint || this.frame.state !== state || this.frame.omittedSources !== omittedSources) this.emit(state, { items, generatedAt: this.templateCreatedAt, omittedSources })
            this.fingerprint = fingerprint
            return
          } catch { /* Rebind current facts through the deferred path. */ }
        }
        if (this.now() < this.nextGenerationAt) {
          this.publishDeferred(readings, omittedSources)
          return
        }
        this.publishDeferred(readings, omittedSources, true)
        if (!accept(initial)) return
        stage = 'generate'
        attempted = true
        generating = true
        const capturedAt = this.now()
        const selection = await this.generate({ readings, omittedSources, now: capturedAt, previous: this.frame.items,
          preferences: this.preferences, signal: controller.signal })
        generating = false
        if (!current()) return
        // Always confirm the measurements, even when a source did not push.
        stage = 'readings'
        const latest = await snapshot()
        if (!accept(latest)) return
        stage = 'validate'
        const selectedTemplate = retainVisibleSelection(selection, readings, latest.readings, capturedAt, this.preferences)
        let raw = selectedTemplate ?? { items: [] }
        let selectionChanged = layoutFingerprint(latest.readings) !== layout || latest.omittedSources !== omittedSources
        if (!selectionChanged) {
          try { resolveHomeTemplate(raw, latest.readings, this.now(), this.preferences) }
          catch { selectionChanged = true }
        }
        if (selectionChanged) raw = rebindHomeSelection(raw, readings, latest.readings, this.now(), capturedAt, this.preferences)
        this.recordHydra(latest.readings)
        const items = displayItems(raw, latest.readings, this.now(), this.preferences)
        const lost = selection.items.length > 0 && !raw.items.length
        this.template = structuredClone(selectedTemplate)
        this.templateLayout = selectionChanged ? '' : layout
        this.templateCreatedAt = this.now()
        this.templateReadings = structuredClone(readings)
        this.templateReadingsAt = capturedAt
        this.generationFailures = 0
        this.fingerprint = contentFingerprint(latest.readings)
        this.emit(lost ? 'stale' : items.length ? 'live' : 'empty', { items, generatedAt: lost ? 0 : this.templateCreatedAt, omittedSources: latest.omittedSources })
        if (selectionChanged) this.schedule()
      } catch (error) {
        if (current()) {
          if (attempted) {
            this.generationFailures = Math.min(4, this.generationFailures + 1)
            this.nextGenerationAt = this.now() + Math.min(MAX_RETRY_INTERVAL_MS, MIN_GENERATION_INTERVAL_MS * 2 ** (this.generationFailures - 1))
          }
          const name = typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(error.name) ? error.name : 'Error'
          const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(error.code) ? error.code : undefined
          const rawStatus = error?.status ?? error?.statusCode
          const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : undefined
          const failure = { stage, kind: failureKind(stage, error, code, status), name, ...(code ? { code } : {}), ...(status ? { status } : {}) }
          try { this.onFailure(failure) } catch { /* Diagnostics cannot affect briefing recovery. */ }
          if (['generate', 'validate'].includes(stage)) {
            try {
              const fresh = await snapshot()
              if (!accept(fresh)) return
              this.publishDeferred(fresh.readings, fresh.omittedSources)
              return
            } catch { /* Unavailable bindings cannot be reused. */ }
          }
          this.emit('error', { items: [], generatedAt: 0 })
        }
      } finally {
        generating = false
        const refresh = this.generations.current('sources')
        if (refresh) this.generations.end('sources', refresh.turnId, refresh.gid)
        this.refreshSources = null
        if (attempted) this.nextGenerationAt = Math.max(this.nextGenerationAt, this.now() + MIN_GENERATION_INTERVAL_MS)
      }
    })().finally(() => {
      if (revision !== this.revision && !this.closed) this.schedule()
    })
  }

  close() {
    this.closed = true
    this.pipeline.close()
    this.controller?.abort()
  }
}
