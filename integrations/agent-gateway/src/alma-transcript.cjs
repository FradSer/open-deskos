'use strict'

// Ported from yetone/alma electron/herdr/transcript.ts at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7.
// Copyright (c) 2025-2026 yetone. See ./ALMA-LICENSE.
// DeskOS carries text, tools and results. Notices, images and reasoning stay on the host.
const RE_SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g
const RE_PI_SKILL = /^<skill name="([^"]+)" location="[^"]*">\r?\n[\s\S]*?\r?\n<\/skill>(?:\r?\n\r?\n([\s\S]+))?$/
const RE_ANY_TAG = /^\s*<([a-z][a-z0-9-]*)>/
const RE_CODEX_MEM_CITATION = /<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/g
const CITATION_START = '<oai-mem-citation>'

function userText(raw) {
  let text = raw.replace(RE_SYSTEM_REMINDER, '').trim()
  const skill = RE_PI_SKILL.exec(text)
  if (skill) text = (skill[2] ?? '').trim()
  const m = RE_ANY_TAG.exec(text)
  if (m && text.includes(`</${m[1]}>`)) return ''
  if (text.startsWith('[Request interrupted')) return ''
  return text
}

function isCodexContext(text) {
  const m = /^\s*<([a-z][a-z0-9_]*)>/.exec(text)
  if (m && text.includes(`</${m[1]}>`)) return true
  const head = text.trimStart()
  return head.startsWith('The following is the Codex agent history') || text.includes('>>> RETAINED USER INSTRUCTIONS START')
}

function isGuardianAssessment(text) {
  let t = text.trim()
  const fence = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/.exec(t)
  if (fence) t = fence[1].trim()
  if (!t.startsWith('{') || !t.endsWith('}') || !t.includes('"risk_level"')) return false
  try {
    const o = JSON.parse(t)
    return !!o && typeof o === 'object' && 'risk_level' in o && ('outcome' in o || 'user_authorization' in o || 'rationale' in o)
  } catch { return false }
}

function stripCodexCitations(text) {
  return text.replace(RE_CODEX_MEM_CITATION, '')
}

function codexAssistantText(raw, partial = false) {
  let text = stripCodexCitations(raw)
  // The live protocol can split a tag or a JSON verdict across deltas.
  const open = text.indexOf(CITATION_START)
  if (open !== -1) text = text.slice(0, open)
  if (partial) {
    const start = text.lastIndexOf('<')
    if (start !== -1 && CITATION_START.startsWith(text.slice(start))) text = text.slice(0, start)
    if (/^\s*[{\x60]/.test(text)) return ''
  }
  return isGuardianAssessment(text) ? '' : text.trim()
}

function* codexTimeline(rows) {
  let turnId
  for (const entry of rows) {
    const { row } = entry
    const p = row.payload
    if (row.type === 'event_msg' && p?.type === 'task_started') turnId = p.turn_id
    else if (turnId && p?.turn_id && p.turn_id !== turnId) continue
    if (row.type === 'event_msg' && ['task_complete', 'turn_aborted', 'task_failed'].includes(p?.type)) turnId = undefined
    yield entry
  }
}

function codexTranscript(rows) {
  const out = []
  let said
  for (const { row, offset } of codexTimeline(rows)) {
    const p = row.payload
    if (!p || typeof p !== 'object') continue
    if (row.type === 'compacted') {
      // Local compaction writes the summary as an ordinary answer first.
      // Compare full text before the gateway applies the public byte limit.
      const summary = typeof p.message === 'string' ? stripCodexCitations(p.message).trim() : ''
      if (said && `\n${summary}`.endsWith(`\n${said.message.content}`)) out.splice(out.lastIndexOf(said), 1)
      said = undefined
      continue
    }
    if (row.type === 'event_msg') {
      if (['task_started', 'task_complete', 'turn_aborted', 'task_failed'].includes(p.type)) {
        if (p.type === 'task_complete' && said) said.message.stopReason = 'stop'
        said = undefined
      }
      continue
    }
    if (row.type !== 'response_item') continue
    if (p.type === 'message') {
      const blocks = Array.isArray(p.content) ? p.content : []
      const text = blocks.filter(b => b?.type === 'input_text' || b?.type === 'output_text').map(b => b.text ?? '').join('\n')
      if (p.role === 'user') {
        if (text.trimStart().startsWith('# AGENTS.md instructions') || isCodexContext(text)) continue
        said = undefined
        out.push({ offset, message: { role: 'user', content: text } })
      } else if (p.role === 'assistant' && p.channel !== 'analysis') {
        const cleaned = codexAssistantText(text)
        if (!cleaned) continue
        said = { offset, message: { role: 'assistant', content: cleaned } }
        out.push(said)
      }
    } else if (['function_call', 'custom_tool_call', 'function_call_output', 'custom_tool_call_output'].includes(p.type)) {
      said = undefined
      out.push({ offset, message: p })
    }
  }
  return out
}

function* transcriptMessages(agent, rows) {
  if (agent === 'codex') return yield* codexTranscript(rows)
  for (const { row, offset } of rows) {
    if (agent === 'claude') {
      if (row.isSidechain || row.isMeta || row.isCompactSummary || row.isVisibleInTranscriptOnly) continue
      if (row.type !== 'user' && row.type !== 'assistant') continue
    } else if (agent !== 'pi' || row.type !== 'message') continue
    if (row.message && typeof row.message === 'object') yield { offset, message: row.message }
  }
}

module.exports = { codexAssistantText, codexTimeline, transcriptMessages, userText }
