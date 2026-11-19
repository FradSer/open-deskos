'use strict'

const { execFileSync } = require('node:child_process')

function processTable(text) {
  return text.split('\n').flatMap(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.{24})\s+(.+)$/)
    if (!match) return []
    const command = match[4], startedAt = Date.parse(match[3])
    // Match an executable or the Node entry point, never a word in a prompt.
    const agent = /^(?:\S*\/)?codex(?:\s|$)/.test(command) ? 'codex'
      : /^(?:\S*\/)?claude(?:\s|$)/.test(command) || /^\S*\/claude\/versions\/[^\s]+(?:\s|$)/.test(command) ? 'claude'
        : /^(?:\S*\/)?(?:node|bun)\s+\S*(?:pi-coding-agent|coding-agent\/dist\/cli|\/bin\/pi)(?:\.js)?(?:\s|$)/.test(command)
          || /^(?:\S*\/)?pi(?:\s|$)/.test(command) ? 'pi' : null
    return Number.isFinite(startedAt) ? [{ pid: Number(match[1]), ppid: Number(match[2]), startedAt, agent }] : []
  })
}

function writableFiles(text) {
  const result = new Map()
  let pid, file
  const flush = () => {
    if (pid && file?.type === 'REG' && ['u', 'w'].includes(file.access) && file.path?.endsWith('.jsonl')
      && Number.isSafeInteger(file.ino) && Number.isSafeInteger(file.dev)) {
      if (!result.has(pid)) result.set(pid, [])
      result.get(pid).push({ path: file.path, dev: file.dev, ino: file.ino })
    }
    file = null
  }
  for (const line of text.split('\n')) {
    const value = line.slice(1)
    switch (line[0]) {
      case 'p': flush(); pid = Number(value); break
      case 'f': flush(); file = {}; break
      case 'a': if (file) file.access = value; break
      case 't': if (file) file.type = value; break
      case 'D': if (file) file.dev = Number.parseInt(value, 16); break
      case 'i': if (file) file.ino = Number(value); break
      case 'n': if (file) file.path = value; break
    }
  }
  flush()
  return result
}

/** Read OS observations only. No signals, agent hooks, or configuration writes. */
function inspectNativeProcesses({ execute = execFileSync, platform = process.platform, ownerPid = process.pid } = {}) {
  if (platform !== 'darwin') return { available: false, processes: [] }
  const options = { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 3000, stdio: ['ignore', 'pipe', 'pipe'] }
  try {
    const read = () => processTable(execute('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,args='], options))
    const before = read(), descendants = new Set([ownerPid])
    for (let changed = true; changed;) {
      changed = false
      for (const info of before) if (!descendants.has(info.pid) && descendants.has(info.ppid)) { descendants.add(info.pid); changed = true }
    }
    const native = before.filter(info => info.agent && !descendants.has(info.pid))
    if (!native.length) return { available: true, processes: [] }
    let output
    try { output = execute('/usr/sbin/lsof', ['-n', '-P', '-a', '-p', native.map(info => info.pid).join(','), '-F', 'pftaiDn'], options) }
    catch (error) {
      // lsof returns 1 when a process exits or has no open files. Preserve
      // the process observation but do not turn a permission error into zero.
      if (error.status !== 1 || error.stderr?.toString().trim()) throw error
      output = error.stdout?.toString() || ''
    }
    const files = writableFiles(output), after = read()
    const processes = native.filter(info => after.some(current => current.pid === info.pid && current.agent === info.agent && current.startedAt === info.startedAt))
      .map(info => ({ ...info, files: files.get(info.pid) || [] }))
    return { available: true, processes }
  } catch { return { available: false, processes: [] } }
}

function nativeTurnState(agent, rows, previousStatus = 'unknown') {
  let status = previousStatus
  const completed = new Set()
  for (const { row } of rows) {
    if (agent === 'codex') {
      const event = row.type === 'event_msg' ? row.payload : null
      if (['task_complete', 'turn_aborted', 'task_failed'].includes(event?.type)) {
        status = 'settled'
        if (event.turn_id) completed.add(event.turn_id)
      }
      else if (['task_started', 'user_message'].includes(event?.type)) status = 'running'
      else if (event?.turn_id && !completed.has(event.turn_id) && (event.type === 'item_started'
        || event.type === 'item_completed' && ['Reasoning', 'CommandExecution', 'ImageView', 'WebSearch', 'FileChange', 'McpToolCall'].includes(event.item?.type))) status = 'running'
      const item = row.type === 'response_item' ? row.payload : null
      if (['function_call', 'custom_tool_call', 'function_call_output', 'custom_tool_call_output', 'reasoning'].includes(item?.type)) status = 'running'
      if (item?.type === 'message' && item.role === 'assistant' && ['final', 'final_answer'].includes(item.channel || item.phase)) status = 'settled'
    } else {
      const message = agent === 'pi' && row.type === 'message' ? row.message
        : agent === 'claude' && ['user', 'assistant'].includes(row.type) ? row.message : null
      if (!message) continue
      if (message.role === 'user' || ['tool', 'toolResult'].includes(message.role)) status = 'running'
      if (message.role === 'assistant') {
        const stop = message.stopReason || message.stop_reason
        if (['stop', 'end_turn', 'max_tokens', 'length', 'aborted', 'error'].includes(stop)) status = 'settled'
        else if (['toolUse', 'tool_use'].includes(stop)) status = 'running'
      }
    }
  }
  return status
}

module.exports = { inspectNativeProcesses, processTable, writableFiles, nativeTurnState }
