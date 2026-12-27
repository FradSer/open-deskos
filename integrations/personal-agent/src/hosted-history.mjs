import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { parseSessionEntries, SessionManager } from '@earendil-works/pi-coding-agent'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { AssistantEntry, ToolResultEntry, UserEntry } from '@earendil-works/pi-durable'
import { boundedText } from './task-service.mjs'
import { HOSTED_VIEW as VIEW, RECORD_LIMIT } from './task-store.mjs'
import { importLegacyContext } from './durable-legacy-context.mjs'
import { checkProactivePath, protectProactivePath } from './proactive-private.mjs'

export const CHECK_ENTRY = 'odk-coding-check'
const NO_FOLLOW = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW

// The v1 response carries both events and entries plus an up-to-80 KiB task.
// Charge escaped JSON and keep the duplicated page below the 256 KiB wire cap.
const HISTORY_BYTES = RECORD_LIMIT
const EVENT_BODY_BYTES = { result: 64 * 1024, assistant: 16 * 1024, user: 8 * 1024, thinking: 4 * 1024, tool: 4 * 1024 }

function boundedEvent(kind, text, extra = {}) {
  if (typeof text !== 'string' || !text.trim()) return undefined
  const original = text.trim()
  const limit = EVENT_BODY_BYTES[kind] ?? EVENT_BODY_BYTES.result
  let remaining = limit - Buffer.byteLength(JSON.stringify({ kind, text: '', ...extra, truncated: true }))
  let bounded = ''
  for (const character of boundedText(original, limit)) {
    const cost = Buffer.byteLength(JSON.stringify(character)) - 2
    if (cost > remaining) break
    bounded += character
    remaining -= cost
  }
  bounded = bounded.replace(/\s+$/, '')
  if (!bounded) return undefined
  return { kind, text: bounded, ...extra, ...(bounded !== original ? { truncated: true } : {}) }
}

function formatToolCall(name, input) {
  const toolName = typeof name === 'string' && name.trim() ? name.trim() : 'tool'
  let body = ''
  try { body = typeof input === 'string' ? input : JSON.stringify(input, null, 2) }
  catch { body = '[unserializable arguments]' }
  return `${toolName}${body ? `\n${body}` : ''}`
}

/** Map one complete persisted Pi message entry onto bounded Session Events. */
export function sessionEventsFromEntry(entry) {
  if (entry?.type === 'custom' && entry.customType === CHECK_ENTRY && entry.data?.codingCheck) {
    const serialized = JSON.stringify({ codingCheck: entry.data.codingCheck })
    if (Buffer.byteLength(serialized) > 8 * 1024) return []
    const event = boundedEvent('result', [serialized, entry.data.output].filter(Boolean).join('\n\n'), { toolName: 'coding_check',
      toolCallId: boundedText(String(entry.data.toolCallId), 256),
      parentToolCallId: boundedText(String(entry.data.parentToolCallId), 256), isError: entry.data.isError === true, codingCheck: entry.data.codingCheck,
      ...(entry.data.outputTruncated === true || typeof entry.data.output !== 'string' ? { truncated: true } : {}) })
    return event ? [event] : []
  }
  if (!entry || entry.type !== 'message' || !entry.message || typeof entry.message !== 'object') return []
  const message = entry.message
  const content = Array.isArray(message.content) ? message.content : typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : []
  if (message.role === 'toolResult') {
    const output = content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n\n')
    const toolName = typeof message.toolName === 'string' && message.toolName.trim() ? boundedText(message.toolName.trim(), 256) : undefined
    // Only the host tool result can supply this prefix. Put it ahead of output so
    // truncating a verbose command does not erase the evidence in details.
    let header = ''
    if (toolName === 'coding_check' && message.details?.codingCheck) {
      const serialized = JSON.stringify({ codingCheck: message.details.codingCheck })
      if (Buffer.byteLength(serialized) <= 8 * 1024) header = serialized
    }
    const toolCallId = typeof message.toolCallId === 'string' ? boundedText(message.toolCallId, 256) : undefined
    const nestedCalls = toolName === 'codemode' && Array.isArray(message.details?.calls)
      ? { complete: message.isError === false, calls: message.details.calls.map(({ id, name, status }) => ({ id: toolCallId + '/c' + id, name, status })) }
      : message.nestedCalls ? { complete: message.nestedCalls.complete === true,
        calls: message.nestedCalls.calls?.map(({ id, name, status }) => ({ id, name, status })) } : undefined
    const event = boundedEvent('result', [header, output].filter(Boolean).join('\n\n'), {
      ...(toolName ? { toolName } : {}), ...(toolCallId ? { toolCallId } : {}),
      ...(typeof message.isError === 'boolean' ? { isError: message.isError } : {}),
      ...(header ? { codingCheck: message.details.codingCheck } : {}),
      ...(header && message.structuredContent?.truncated === true ? { truncated: true } : {}),
      ...(nestedCalls ? { nestedCalls } : {}),
    })
    return event ? [event] : []
  }
  const events = []
  if (message.role === 'user') {
    const text = content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n\n')
    const event = boundedEvent('user', text)
    if (event) events.push(event)
    return events
  }
  if (message.role !== 'assistant') return events
  for (const part of content) {
    if (part?.type === 'thinking') {
      const event = boundedEvent('thinking', part.thinking)
      if (event) events.push(event)
    } else if (part?.type === 'toolCall') {
      const event = boundedEvent('tool', formatToolCall(part.name, part.arguments), { toolName: boundedText(String(part.name), 256), toolCallId: boundedText(String(part.id), 256) })
      if (event) events.push(event)
    }
  }
  const reply = content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n\n')
  const event = boundedEvent('assistant', reply)
  if (event) events.push(event)
  return events
}

function historyPage(entries, after = 0, limit = 64) {
  const start = Number.isSafeInteger(after) && after >= 0 ? after : 0
  const count = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 64
  const boundary = entries.length
  const events = []
  let bytes = 0
  let scanned = start
  let physicalEntries = 0
  while (scanned < boundary && physicalEntries < count) {
    const position = scanned + 1
    const entry = entries[scanned]
    const entryEvents = entry.type === VIEW ? entry.events : sessionEventsFromEntry(entry)
    const mapped = entryEvents.length > 0 ? [{ position, events: entryEvents }] : []
    const cost = entry.type === VIEW && entry.oversized ? Infinity : Buffer.byteLength(JSON.stringify(mapped))
    if (physicalEntries > 0 && bytes + cost > HISTORY_BYTES) break
    if (physicalEntries === 0 && cost > HISTORY_BYTES) {
      // One entry larger than the whole page budget cannot be split or skipped:
      // returning the same position as `continuation` would loop forever, so
      // refuse with a reason the coordinator can report instead.
      throw new Error(`Hosted Pi 历史条目 ${position} 超出有界预算，未返回该条内容；可用 position=${position} 读取后续历史`)
    }
    events.push(...mapped)
    bytes += cost
    scanned++
    physicalEntries++
  }
  const continuation = scanned < boundary ? scanned : null
  return { events, entries: events, boundary, continuation }
}

function privateFile(info) {
  if (!info.isFile() || info.nlink !== 1 || process.platform !== 'win32' &&
      (info.uid !== process.getuid() || info.mode & 0o022)) throw Error('原会话文件不可安全恢复')
}

/** A Console can page a closed session without opening a Harness or enabling scheduling. */
export function readHostedHistory(sessionFile, after, limit) {
  if (!sessionFile) return historyPage([], after, limit)
  checkProactivePath(sessionFile)
  const fd = openSync(sessionFile, constants.O_RDONLY | NO_FOLLOW)
  try {
    privateFile(fstatSync(fd))
    return historyPage(parseSessionEntries(readFileSync(fd, 'utf8')).slice(1), after, limit)
  } finally { closeSync(fd) }
}

// Only these committed Durable entries produce Console events. In particular,
// the imported context and compaction summaries cannot become user requests.
function projection(entry) {
  let events = []
  if (entry.kind === CHECK_ENTRY) events = sessionEventsFromEntry({ type: 'custom', customType: CHECK_ENTRY, data: entry.data })
  else if ([UserEntry.kind, AssistantEntry.kind, ToolResultEntry.kind].includes(entry.kind)) {
    events = (entry.model ?? []).flatMap(message => sessionEventsFromEntry({ type: 'message', message }))
  }
  const row = { type: VIEW, entryId: entry.id, events }
  return Buffer.byteLength(JSON.stringify(row)) > HISTORY_BYTES ? { ...row, events: [], oversized: true } : row
}

/** Check the immutable binding before the Harness can persist new project instructions.
 * @param {{id:string, file:string, project:string, durable:boolean}} source
 * @param {import('@earendil-works/pi-durable').Conversation} conversation
 */
export async function validateHostedIdentity(source, conversation) {
  const { items } = await conversation.entries({ order: 'ascending' }, 2, undefined, BACKGROUND_CONTEXT)
  if (!source.durable) {
    if (items.length) throw Error('原会话身份不匹配')
    return
  }
  // Only the inert legacy context may precede the identity entry.
  const marker = items[0]?.kind === 'odk.legacy-context' ? items[1] : items[0]
  const identity = marker?.data
  if (marker?.kind !== 'odk.hosted-session' || !identity || typeof identity !== 'object' || Array.isArray(identity) ||
      identity.id !== source.id || identity.file !== source.file || identity.project !== source.project ||
      typeof identity.previous !== 'number' || !Number.isSafeInteger(identity.previous) || identity.previous < 0) throw Error('原会话身份不匹配')
  return identity.previous
}

/**
 * The recorded path remains an append-only, bounded Console projection. Pi Durable
 * alone supplies execution state. Reopen catches up a crash between the two writes.
 * @param {{id:string, file:string, project:string, resume:boolean, durable:boolean, previous?:number}} source
 * @param {import('@earendil-works/pi-durable').Conversation} conversation
 * @param {import('@earendil-works/pi-ai').Model<import('@earendil-works/pi-ai').Api>} model
 * @param {(event:object)=>void} [onEvent]
 */
export async function openHostedHistory(source, conversation, model, onEvent) {
  const { id, file, project, resume, durable } = source
  const context = BACKGROUND_CONTEXT
  const handle = await open(file, constants.O_RDWR | constants.O_APPEND | NO_FOLLOW |
    (resume ? 0 : constants.O_CREAT | constants.O_EXCL), 0o600)
  try {
    let raw
    if (!resume) {
      protectProactivePath(file)
      raw = JSON.stringify({ type: 'session', version: 3, id, cwd: project, runtime: 'pi-durable',
        timestamp: new Date().toISOString() }) + '\n'
      await handle.writeFile(raw)
      await handle.sync()
    }
    checkProactivePath(file)
    privateFile(await handle.stat())
    raw ??= await handle.readFile('utf8')
    const [header, ...entries] = /** @type {any[]} */ (parseSessionEntries(raw))
    if (header?.id !== id || header?.cwd !== project) throw Error('原会话身份不匹配')
    if (!durable) {
      if (resume && (header.runtime || entries.some(entry => entry.type === VIEW))) throw Error('原会话缺少 Durable 记录')
      const legacy = resume ? SessionManager.open(file) : undefined
      if (legacy && legacy.getSessionId() !== id) throw Error('原会话身份不匹配')
      await importLegacyContext(conversation, legacy, model)
      await conversation.commit(tx => tx.appendEntry(conversation.id, { kind: 'odk.hosted-session',
        data: { id, file, project, previous: entries.length } }), context)
    }
    if (durable && (source.previous === undefined || source.previous > entries.length)) throw Error('原会话身份不匹配')
    const existing = entries.splice(source.previous ?? entries.length)
    if (existing.some(entry => entry.type !== VIEW)) throw Error('原会话历史不匹配')
    // An incomplete last row has no position. Preserve every original byte.
    if (!raw.endsWith('\n')) await handle.writeFile('\n')
    let last, next = 0
    async function flush(publish) {
      let cursor
      const query = { order: /** @type {const} */ ('ascending'), minEntryId: last }
      do {
        const page = await conversation.entries(query, 64, cursor, context)
        for (const entry of page.items) {
          if (entry.id === last) continue
          const row = projection(entry)
          if (next < existing.length) {
            if (JSON.stringify(existing[next++]) !== JSON.stringify(row)) throw Error('原会话历史不匹配')
          } else {
            await handle.writeFile(JSON.stringify(row) + '\n')
            await handle.sync()
          }
          entries.push(row)
          last = entry.id
          if (publish && row.events.length) onEvent?.({ position: entries.length, events: row.events })
        }
        cursor = page.next
      } while (cursor)
    }
    await flush(false)
    if (next !== existing.length) throw Error('原会话历史不匹配')
    const watch = await conversation.watch(context, { min: 1, max: 2 })
    let writing = Promise.resolve()
    const sync = () => (writing = writing.then(() => flush(true)))
    watch.start(call => {
      if (call.kind === 'value' && call.value.entries.at(-1)?.id !== last) return sync()
    })
    return {
      sync,
      boundary: () => entries.length,
      history: (after, limit) => historyPage(entries, after, limit),
      async close() {
        try { await watch.stop(); await sync() }
        finally { await handle.close() }
      },
    }
  } catch (error) {
    await handle.close()
    throw error
  }
}
