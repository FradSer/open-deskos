'use strict'
const { createHash } = require('node:crypto')
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function latestAssistantConclusion(events) {
  const latest = events.at(-1)
  if (latest?.kind !== 'assistant' || latest.partial || typeof latest.text !== 'string' || !latest.text.trim()) return
  if (latest.stopReason === undefined) return latest
  if (latest.stopReason !== 'stop') return
  const pending = new Set()
  for (const event of events) {
    if (event?.kind === 'user') pending.clear()
    else if (event?.kind === 'tool') pending.add(event.toolCallId)
    else if (event?.kind === 'result' && event.toolCallId) pending.delete(event.toolCallId)
  }
  if (!pending.size) return latest
}
/** Read-only reports retain reporting-machine identity, including colliding session UUIDs. */
function conclusionPage(machines, { cursor = null, limit = 16 } = {}) {
  if ((cursor !== null && (typeof cursor !== 'string' || !/^[a-f0-9]{64}$/.test(cursor))) || !Number.isInteger(limit) || limit < 1 || limit > 16) throw Error('Invalid conclusion page')
  const records = []
  for (const [machine, source] of machines) for (const [sessionId, entry] of source.sessions) {
    const native = entry.session.nativeSessionId || sessionId, agent = entry.session.agent || 'pi'
    if (entry.session.gateway !== true && [...source.sessions.values()].some(candidate => candidate.session.gateway === true && (candidate.session.agent || 'pi') === agent && (candidate.session.nativeSessionId || candidate.session.sessionId) === native)) continue
    const current = latestAssistantConclusion(entry.events)
    // A previous terminal report can stay visible while a tool runs. It
    // cannot certify the current turn, even when the session is idle again.
    const lastPrompt = entry.events.findLastIndex(item => item?.kind === 'user')
    const event = current ?? entry.events.findLast((item, index) => index > lastPrompt && item?.kind === 'assistant' && !item.partial
      && typeof item.text === 'string' && (item.stopReason === undefined || item.stopReason === 'stop' && item !== entry.events.at(-1)))
    const finished = current?.stopReason === 'stop' && entry.session.status !== 'running'
      && !['starting', 'running', 'waiting', 'error', 'interrupted', 'uncertain'].includes(entry.session.state)
      && !entry.session.nativeTurnId && !entry.session.currentTurnId
      && (!entry.session.lastTurnOutcome || entry.session.lastTurnOutcome === 'finished')
    const conclusion = event?.text?.slice(0, 2048) ?? ''
    const key = hash([machine, sessionId])
    const record = { key, machine, sessionId, project: entry.session.cwd ?? '', state: entry.session.status,
      updatedAt: entry.session.updatedAt ?? 0, conclusion, control: 'report_only',
      historyTruncated: true, truncated: event?.truncated === true || (event?.text?.length ?? 0) > 2048,
      execution: 'reported_unverified', conclusionOutcome: finished ? 'reported_finished' : 'unknown', eventId: event?.eventId ?? null,
      conclusionIsLatestAssistant: Boolean(event && event === entry.events.findLast(item => item?.kind === 'assistant')),
      latestEventIsAssistant: entry.events.at(-1)?.kind === 'assistant' }
    if (entry.session.agent) { record.agent = entry.session.agent; record.nativeSessionId = entry.session.nativeSessionId; record.gateway = entry.session.gateway === true }
    records.push({ ...record, ...(typeof entry.session.name === 'string' ? { sessionName: entry.session.name } : {}), revision: hash({...record,updatedAt:undefined}) })
  }
  records.sort((a,b) => a.key.localeCompare(b.key))
  const start = cursor === null ? 0 : records.findIndex(record => record.key === cursor) + 1
  if (cursor !== null && start === 0) return { ok:false, reason:'cursor_expired', records:[], total:records.length }
  const page = records.slice(start, start + limit), remaining = Math.max(0, records.length - start - page.length)
  return { ok:true, records:page, total:records.length, omitted:remaining, nextCursor:remaining ? page.at(-1).key : null }
}
module.exports = { conclusionPage, latestAssistantConclusion }
