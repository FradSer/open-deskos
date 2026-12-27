// Ported from yetone/alma electron/turnContext.ts and server-go/internal/turnprep/head.go
// at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
// Language rules from electron/turn-prompt.ts and electron/server.ts at the same revision.
export const LANGUAGE_RULE = 'Reply in the same language the user writes in.'
export const TASK_LANGUAGE_RULE = "Write it in the same language as the user's message (or the agent's reply if the user text has no words)."

// Alma electron/turn-prompt.ts at 2485bc6a2bc094ae3319a59f6db0b7f4d41b3663,
// minimalAlmaSystemPrompt and the local clock from promptClock. The host
// supplies a fresh reminder for each submission, including after midnight.
export const CORE_BEHAVIOR = `Be concise and direct. Follow the requested format exactly. When asked for only a value, give that value once, without labels or decoration.
Never fabricate tool outputs, file contents, or command results.
Never expose credentials in replies.`

export function dateReminder(now) {
  const two = n => String(n).padStart(2, '0')
  const currentDate = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
  const currentTime = now.toTimeString().split(' ')[0]
  const currentWeekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][now.getDay()]
  const timezoneOffset = -now.getTimezoneOffset()
  const offsetHours = Math.floor(Math.abs(timezoneOffset) / 60)
  const offsetMinutes = Math.abs(timezoneOffset) % 60
  const offsetSign = timezoneOffset >= 0 ? '+' : '-'
  const userTimezone = `UTC${offsetSign}${offsetHours}${offsetMinutes ? ':' + two(offsetMinutes) : ''}`
  return `<reminder>Authoritative Local DateTime: ${currentDate} ${currentTime} (${currentWeekday}, ${userTimezone}). If the user says "today/今天/今年/latest", use this date context and do not invent an old year.</reminder>`
}

// Work on the provider view. A journal entry retains the complete public
// references for its own turn. Private memory is never a saved context.
export function applyTurnContext(message, { memory = '', dynamic = '' }) {
  if (memory) {
    if (typeof message.content === 'string') message.content = memory + '\n\n' + message.content
    else message.content = [{ type: 'text', text: memory }, ...message.content]
  }
  if (!dynamic) return
  const block = '[Context: ' + dynamic + ']\n\n'
  if (typeof message.content === 'string') message.content = block + message.content
  else {
    const first = message.content.findIndex(p => p?.type === 'text' && typeof p.text === 'string')
    if (first >= 0) {
      const part = message.content[first]
      message.content = [...message.content.slice(0, first), { ...part, text: block + part.text }, ...message.content.slice(first + 1)]
    } else message.content = [{ type: 'text', text: block.trimEnd() }, ...message.content]
  }
}

export function newOnceBlocks(once, earlier) {
  return once.filter(block => {
    const tag = block.slice(0, block.indexOf('>') + 1)
    for (let i = earlier.length - 1; i >= 0; i--) {
      if (earlier[i].dynamic.includes('\n\n' + tag)) return !earlier[i].dynamic.includes('\n\n' + block)
    }
    return true
  })
}

const start = '[Context: \n\n<agent_packages>\n'
const envelopeEnd = ']\n\n'
const end = '\n</agent_packages>' + envelopeEnd

export function packageReference(catalog) {
  if (!catalog) return ''
  const message = { content: '' }
  applyTurnContext(message, { dynamic: '\n\n<agent_packages>\n' + catalog.trim() + '\n</agent_packages>' })
  return message.content
}

// Only a host prefix qualifies. Leave every owner-supplied suffix intact.
// Work from the actual retained turns so reset and compaction are automatic.
export function placePackageContexts(messages) {
  const earlier = []
  return messages.map(message => {
    if (message.role !== 'user') return message
    const parts = Array.isArray(message.content) ? message.content : undefined
    const text = parts ? parts[0]?.text : message.content
    if (typeof text !== 'string' || !text.startsWith(start)) return message
    const stop = text.indexOf(end, start.length)
    if (stop < 0) return message
    const dynamic = text.slice('[Context: '.length, stop + end.length - envelopeEnd.length)
    if (newOnceBlocks([dynamic.trim()], earlier).length) {
      earlier.push({ dynamic })
      return message
    }
    const rest = text.slice(stop + end.length)
    return { ...message, content: parts ? [{ ...parts[0], text: rest }, ...parts.slice(1)] : rest }
  })
}

/** Put current host admission after reference data, directly before the actual owner request.
 * This changes presentation only. The tool runtime still enforces the admission.
 * @param {{referenceContext?: string, toolContext?: string, request: string}} value
 */
export function composeOwnerPrompt({ referenceContext = '', toolContext = '', request }) {
  if (typeof request !== 'string' || typeof referenceContext !== 'string' || typeof toolContext !== 'string') throw Error('Invalid owner prompt context')
  return `${referenceContext}${referenceContext && !referenceContext.endsWith('\n') ? '\n' : ''}${toolContext}${toolContext && !toolContext.endsWith('\n') ? '\n' : ''}Personal Agent request:\n${request}`
}

// Persist Alma once blocks and the exact request. Tool grants, task lists and
// live delivery references belong only to the provider view of the active turn.
export function retainedOwnerPrompt(referenceContext, request) {
  const stop = referenceContext.startsWith(start) ? referenceContext.indexOf(end, start.length) : -1
  const catalog = stop < 0 ? '' : referenceContext.slice(0, stop + end.length)
  return composeOwnerPrompt({ referenceContext: catalog, request })
}

// Read old host envelopes without enabling their instructions. Only inspect
// lines before the first request marker. Quoted envelopes belong to the owner.
export function withoutPreviousAdmission(text) {
  const marker = 'Personal Agent request:\n'
  const offset = text.indexOf(marker)
  if (offset <= 0 || text[offset - 1] !== '\n') return text
  const prefix = text.slice(0, offset)
  if (!/^(?:(?:Model-selected|Host-admitted) workflow: [\w.-]+\.(?: This selects a handler, not authorization\.)?|Available tools for this turn: \[.*\]\.)$/m.test(prefix)) return text
  return retainedOwnerPrompt(prefix, text.slice(offset + marker.length))
}
