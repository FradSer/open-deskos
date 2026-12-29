import { ACTIVE_LESSONS, initialRecords, memoryDigest, TOTAL_LESSONS } from '../sag2.mjs'
import { sensitiveMemoryPattern } from '../memory.mjs'

const LIMIT = 1024 * 1024
const DIGEST = /^[a-f0-9]{64}$/
const ID = /^[a-f0-9]{32}$/

export const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key))
export const safeExperienceText = (value, limit) => typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value) <= limit && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) && !sensitiveMemoryPattern.test(value)
export const experienceDigest = memoryDigest

/** @typedef {{kind: 'hosted_check', version: number, profile: 'personal'|'coding'}} ExperienceScope */
/** @typedef {{target: 'mac'|'cm5', project: string, taskId: string, toolCallId: string}} CheckReceiptLocator */
/** @typedef {{tool: string, digest: string, receipt?: CheckReceiptLocator}} ExperienceSource */
/** @typedef {{title: string, body: string, sources: ExperienceSource[], scope?: ExperienceScope}} ExperienceCandidate */
/** @typedef {ExperienceCandidate & {id: string, createdAt: string, revision?: number, retired?: {at: string, replacedBy?: string}}} ExperienceEntry */

const sameScope = (a, b) => a?.kind === b?.kind && a?.version === b?.version && a?.profile === b?.profile
const validScope = scope => exactKeys(scope, ['kind', 'version', 'profile']) && scope.kind === 'hosted_check'
  && Number.isSafeInteger(scope.version) && scope.version > 0 && ['personal', 'coding'].includes(scope.profile)
const bounded = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value)
const validReceipt = receipt => exactKeys(receipt, ['target', 'project', 'taskId', 'toolCallId'])
  && ['mac', 'cm5'].includes(receipt.target) && bounded(receipt.project, 4096) && /^(?:\/|[a-z]:[\\/])/i.test(receipt.project)
  && typeof receipt.taskId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt.taskId)
  && bounded(receipt.toolCallId, 256)

export const experienceRevision = entry => experienceDigest(JSON.stringify([
  entry.id, entry.title, entry.body, entry.sources, entry.scope, entry.createdAt, entry.revision, entry.retired,
]))

function validateEntry(entry, stored = false) {
  if (!exactKeys(entry, ['title', 'body', 'sources', 'scope', ...(stored ? ['id', 'createdAt', 'revision', 'retired'] : [])])
    || !safeExperienceText(entry.title, 120) || !safeExperienceText(entry.body, 2048)
    || (entry.scope !== undefined && !validScope(entry.scope))
    || !Array.isArray(entry.sources) || entry.sources.length < 1 || entry.sources.length > 4
    || !entry.sources.every(source => exactKeys(source, ['tool', 'digest', 'receipt']) && /^[a-zA-Z0-9_.-]{1,100}$/.test(source.tool) && DIGEST.test(source.digest)
      && (entry.scope ? source.tool === 'coding_check' && validReceipt(source.receipt) : source.receipt === undefined))) {
    throw Error('Invalid or sensitive learned experience')
  }
  if (!stored) return
  if (!ID.test(entry.id) || !Number.isFinite(Date.parse(entry.createdAt))
    || (entry.revision !== undefined && (!Number.isSafeInteger(entry.revision) || entry.revision < 1))) throw Error('Invalid experience identity')
  const retired = entry.retired
  if (retired !== undefined && (!entry.revision || !exactKeys(retired, ['at', 'replacedBy'])
    || !Number.isFinite(Date.parse(retired.at)) || (retired.replacedBy !== undefined && !ID.test(retired.replacedBy)))) throw Error('Invalid experience retirement')
}

export function validateExperienceSnapshot(state) {
  if (!exactKeys(state, ['version', 'entries']) || state.version !== 1 || !Array.isArray(state.entries) || state.entries.length > TOTAL_LESSONS) throw Error('Invalid experience state')
  for (const entry of state.entries) validateEntry(entry, true)
  const byId = new Map(state.entries.map(entry => [entry.id, entry]))
  if (byId.size !== state.entries.length || state.entries.filter(entry => !entry.retired).length > ACTIVE_LESSONS) throw Error('Invalid experience inventory')
  for (const entry of state.entries) {
    const id = entry.retired?.replacedBy
    if (id && (entry.id === id || !byId.has(id) || !sameScope(entry.scope, byId.get(id).scope))) throw Error('Invalid experience replacement')
  }
  return state
}

/** Only host-verified sources can become searchable lessons. */
export function createExperienceStore({ scope, legacyFile = undefined, stateDir, onRead = undefined }) {
  let serial = Promise.resolve()

  function encode({ id, title, body, ...fields }) {
    return { id, text: title + '\n' + body, metadata: { title, ...fields } }
  }

  function decode(item) {
    const { title } = item.metadata
    if (!item.text.startsWith(title + '\n')) throw Error('Invalid lesson text')
    const entry = { ...item.metadata, id: item.id, body: item.text.slice(title.length + 1) }
    validateEntry(entry, true)
    return entry
  }

  const ready = initialRecords(scope, stateDir, 'experience', legacyFile, LIMIT,
    data => validateExperienceSnapshot(data).entries.map(encode))

  async function records(query = '', signal = undefined) {
    ready()
    const items = query.trim() ? await scope.search(query, { limit: TOTAL_LESSONS, signal }) : await scope.list({}, TOTAL_LESSONS + 1, signal)
    if (items.length > TOTAL_LESSONS) throw Error('Experience capacity reached')
    return items.map(item => ({ item, entry: decode(item) }))
  }

  /** @template T @param {() => Promise<T>} operation */
  function mutate(operation) {
    const work = serial.then(operation)
    serial = work.then(() => {}, () => {})
    return work
  }

  const store = {
    async load() { return { version: 1, entries: (await records()).map(row => row.entry) } },
    async search(query, signal = undefined) {
      const rows = await records(query, signal)
      onRead?.(scope, rows.filter(row => !row.entry.retired).map(row => row.item))
      return rows.map(row => row.entry)
    },
    /** Import host-verified fixture or operator records into the same private store. */
    async append(candidates, signal = undefined) {
      if (!Array.isArray(candidates) || candidates.length > 4) throw Error('Invalid experience batch')
      for (const entry of candidates) validateEntry(entry)
      return mutate(async () => {
        const entries = (await records()).map(row => row.entry)
        const added = []
        for (const candidate of candidates) {
          signal?.throwIfAborted()
          const body = candidate.body.trim()
          const key = candidate.scope ? JSON.stringify([candidate.scope.kind, candidate.scope.version, candidate.scope.profile, body]) : body
          const id = experienceDigest(key).slice(0, 32)
          if (entries.some(entry => entry.id === id)) continue
          if (entries.length >= TOTAL_LESSONS || entries.filter(entry => !entry.retired).length >= ACTIVE_LESSONS) throw Error('Experience capacity reached')
          const entry = { ...candidate, id, createdAt: new Date().toISOString() }
          const { text, metadata } = encode(entry)
          const result = await scope.put(id, text, metadata, { replace: false, signal })
          if (result.created) { added.push(id); entries.push(entry) }
        }
        return added
      })
    },
    async learn(facts, profile, signal) {
      const candidates = facts.filter(fact => safeExperienceText(fact.text, 2048)).map(fact => ({
        title: 'Verified hosted check',
        body: fact.text,
        sources: [{ tool: 'coding_check', digest: experienceDigest(fact.text), receipt: fact.receipt }],
        scope: { kind: 'hosted_check', version: 1, profile },
      }))
      const added = []
      for (let i = 0; i < candidates.length; i += 4) added.push(...await store.append(candidates.slice(i, i + 4), signal))
      return added
    },
    /** Operator-only compare and swap. Preserve the native record and source pointers. */
    async maintain({ action, id, expectedRevision, replacementId }) {
      if (!['withdraw', 'replace', 'restore'].includes(action) || !ID.test(id) || !DIGEST.test(expectedRevision)
        || (action === 'replace' ? !ID.test(replacementId) || replacementId === id : replacementId !== undefined)) throw Error('Invalid experience maintenance request')
      return mutate(async () => {
        const stored = await records()
        const row = stored.find(row => row.entry.id === id)
        const entry = row?.entry
        if (!entry || experienceRevision(entry) !== expectedRevision) throw Error('Experience changed; inspect its current revision')
        if (action === 'restore') {
          if (!entry.retired) throw Error('Experience is already active')
          if (stored.filter(({ entry }) => !entry.retired).length >= ACTIVE_LESSONS) throw Error('Active experience capacity reached')
          delete entry.retired
        } else {
          if (entry.retired) throw Error('Experience is already retired')
          if (action === 'replace') {
            const replacement = stored.find(row => row.entry.id === replacementId)?.entry
            if (!replacement || replacement.retired || !sameScope(entry.scope, replacement.scope)) throw Error('An active replacement in the same scope is required')
          }
          entry.retired = { at: new Date().toISOString(), ...(replacementId ? { replacedBy: replacementId } : {}) }
        }
        entry.revision = (entry.revision ?? 0) + 1
        const { text, metadata } = encode(entry)
        await scope.put(id, text, metadata, { expectedRevision: row.item.revision })
        return entry
      })
    },
  }
  return store
}
