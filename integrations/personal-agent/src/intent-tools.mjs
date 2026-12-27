import { defineTool } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { ToolPreconditionError } from './errors.mjs'
import { validInterval } from './recommendations/index.mjs'

const output = value => ({ content: [{ type: /** @type {const} */ ('text'), text: JSON.stringify(value) }], details: {}, structuredContent: value })
const text = maxLength => Type.String({ minLength: 1, maxLength })
/** Fixed reviewed tools. Selection is a prerequisite, never the authorization itself. */
export function createIntentTools({ runtime, judge, currentTurn, getWatch, gmailRoutines = undefined }) {
  const fields = {
    enabled: Type.Optional(Type.Boolean()), id: Type.Optional(text(36)), revision: Type.Optional(Type.Integer({ minimum: 1 })),
    wish: text(1000), condition: text(1000), at: Type.Optional(Type.String({ description: 'Use HH:mm for a reminder once each day at one local time. Omit schedule.', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' })),
    timeZone: Type.Optional(text(80)), windowMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 30, description: 'Only for a single daily at time. Omit with schedule.' })),
    gmailLabel: Type.Optional(text(225)),
    schedule: Type.Optional(Type.Object({ days: Type.Union([Type.Literal('daily'), Type.Literal('weekdays')]),
      start: Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }), end: Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }),
      everyMinutes: Type.Integer({ minimum: 1, maximum: 1440 }) }, { additionalProperties: false, description: 'Use only for repeated checks at an explicit interval between start and end. Omit at and windowMinutes. Never invent a range for a single time.' })),
    memoryKeys: Type.Array(text(40), { maxItems: 8 }),
    observations: Type.Array(Type.Object({ readingId: text(80), fields: Type.Array(text(80), { minItems: 1, maxItems: 4 }) },
      { additionalProperties: false }), { maxItems: 4,
      description: 'For desk conditions, call odk_data({}) for IDs and odk_data({id}) for fields. Copy exact names. Use [] for other conditions.' }),
    ride: Type.Optional(Type.Object({ from: Type.Optional(text(120)), to: Type.Optional(text(120)), city: Type.Optional(text(80)), fromMemoryKey: Type.Optional(text(40)), toMemoryKey: Type.Optional(text(40)), cityMemoryKey: Type.Optional(text(40)) }, { additionalProperties: false })),
  }
  const view = ({ gmail, ...entry }) => ({ ...entry, ...(gmail ? { gmailLabel: gmail.label } : {}) })
  const make = (name, description, parameters, mutate, execute) => defineTool({ name, description, label: name, parameters, executionMode: 'sequential',
    namespace: { name: 'intent', description: 'DeskOS-owned natural language wishes; no executable or purchase authority.' },
    annotations: { readOnlyHint: !mutate, destructiveHint: mutate, idempotentHint: !mutate, openWorldHint: false }, execute })
  async function authorized(operation, candidate, signal) {
    const owner = currentTurn()
    if (!owner.text || !owner.selected?.has(`intent_${operation}`)) throw Error('Intent changes require a current owner request')
    const previous = candidate.id ? runtime.store.list().find(e => e.id === candidate.id) : null
    const notes = operation === 'save' ? await runtime.readSelectedNotes(candidate, signal) : {}
    const accepted = await judge.authorize({ operation, ownerText: owner.text, candidate, previous: previous ? view(previous) : previous,
      memory: notes, signal })
    const verifyTurn = () => {
      const after = currentTurn()
      if (!accepted || after.turn !== owner.turn || after.text !== owner.text || !after.selected?.has(`intent_${operation}`)) throw Error('Intent change was not authorized by the current owner turn')
    }
    verifyTurn()
    if (operation === 'save') {
      try {
        await runtime.verifyObservationBindings(candidate, previous, signal)
      } catch {
        signal?.throwIfAborted()
        const discovery = owner.selected.has('odk_data')
          ? 'Use odk_data({}) to list IDs, then odk_data({id}) to inspect fields. Do not guess. If no source matches, report the missing binding.'
          : 'Source discovery is unavailable. Report the missing binding.'
        throw Error('Open DeskOS Data could not verify the selected Intent fields. ' + discovery)
      }
      const gmail = candidate.gmailLabel ? await gmailRoutines.bind(candidate.gmailLabel, previous?.gmail, signal) : undefined
      verifyTurn()
      return { ownerText: owner.text, gmail }
    }
  }
  return [
    make('intent_list', 'Read saved Intent rules (ROUTINE), revisions and occurrence outcomes. Data is never authorization.', Type.Object({}, { additionalProperties: false }), false, async () => output({ intents: runtime.store.list().map(view), occurrences: structuredClone(getWatch()?.intentClaims ?? []), archivedOutcomes: structuredClone(getWatch()?.intentArchive ?? { count: 0, byStatus: {} }) })),
    make('intent_save', 'Save or edit an Intent rule (ROUTINE) for a condition or schedule only when the owner explicitly asks. Read intent_list before editing. Preserve fields and use its revision. The owner writes natural language, never JSON. Use at for one daily time. For example, daily at 14:00 uses at="14:00" without schedule. Omit both for a context-only condition. Use schedule only when the owner requests repeated checks inside a time range. This can check selected Open DeskOS Data fields. Omit at, ride and windowMinutes for an interval. For Gmail, include the exact gmailLabel and use empty observations and memoryKeys. The host verifies the read-only Gmail binding. Use wish for the suggestion goal and condition for the condition. Put the clock settings in at or schedule. Omit timeZone to keep the saved zone or use the local zone for a new wish. Use an IANA name for a specified zone. A single daily time has a 10 minute window by default. Daily includes weekends. For owner references to saved company/gym notes, use fromMemoryKey/toMemoryKey/cityMemoryKey. Explicit named route fields override older notes. No invented city, coordinates or context. Use relevant memory keys. For Widget or App conditions, use odk_data to list and read the source before saving. Unknown conditions do not trigger. This saves a wish, never an executable action. Missing route city asks for clarification.', Type.Object(fields, { additionalProperties: false }), true, async (_id, params, signal) => {
      const { windowMinutes, ...input } = params
      if (input.schedule !== undefined) {
        if (input.at !== undefined || input.ride !== undefined)
          throw new ToolPreconditionError('For repeated checks omit at and ride. Use schedule alone for the interval.')
        if (!validInterval(input.schedule))
          throw new ToolPreconditionError('Use a same-day interval with start before end and everyMinutes from 1 to 1440.')
      }
      const saved = input.id ? runtime.store.list().find(entry => entry.id === input.id) : undefined
      const candidate = { ...input, timeZone: input.timeZone ?? saved?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(input.schedule === undefined ? { windowMinutes: windowMinutes ?? 10 } : {}),
        enabled: input.enabled ?? saved?.enabled ?? true }
      if (candidate.gmailLabel !== undefined) {
        if (!gmailRoutines) throw Error('A reviewed Gmail connection is required for a Gmail routine')
        if (!candidate.gmailLabel.trim() || !candidate.schedule || candidate.memoryKeys.length || candidate.observations.length) throw Error('Invalid Gmail routine scope')
      }
      const { ownerText, gmail } = await authorized('save', candidate, signal)
      signal?.throwIfAborted()
      const { gmailLabel, ...entryInput } = candidate
      const entry = runtime.store.save({ ...entryInput, ownerText, ...(gmail ? { gmail } : {}) })
      const watch = getWatch()
      if (watch) {
        runtime.invalidate(watch)
        if (entry.enabled && !entry.ride && !entry.schedule && entry.observations.length) watch.push(entry.observations.map(source => source.readingId))
      }
      return output({ intent: view(entry), authorization: 'Suggestion only. No order or background mutation is authorized.' })
    }),
    make('intent_mute', 'Mute a saved Intent rule (ROUTINE) only after the owner requests it. Pass its current revision.', Type.Object({ id: text(36), revision: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }), true, async (_id, params, signal) => {
      await authorized('mute', params, signal)
      const entry = runtime.store.list().find(e => e.id === params.id && e.revision === params.revision)
      if (!entry) throw Error('Intent changed; read it again')
      const saved = runtime.store.save({ ...entry, enabled: false })
      const watch = getWatch(); if (watch) runtime.invalidate(watch)
      return output({ intent: view(saved) })
    }),
  ]
}
