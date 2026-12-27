'use strict'

const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { StringDecoder } = require('node:string_decoder')

class NativeProtocolError extends Error {
  constructor(code, options) { super(code, options); this.code = code }
}

function createJsonlPeer(command, args, { cwd, env, spawnProcess = spawn, protectCommand, onRecord, onExit, timeoutMs = 30000 } = {}) {
  const selected = protectCommand(command, args, { cwd, env })
  const child = spawnProcess(selected.command, selected.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
  const pending = new Map(), decoder = new StringDecoder('utf8')
  let remainder = '', closed = false, stderr = ''
  const exited = new Promise(resolve => child.once('close', (code, signal) => {
    closed = true
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new NativeProtocolError('native_process_exited', { cause: { code, signal, stderr } })) }
    pending.clear(); onExit?.({ code, signal }); resolve({ code, signal })
  }))
  const send = value => {
    if (closed || child.stdin.destroyed || !child.stdin.writable) throw new NativeProtocolError('native_connection_closed')
    const encoded = JSON.stringify(value) + '\n'
    if (Buffer.byteLength(encoded) > 256 * 1024) throw new NativeProtocolError('native_request_too_large')
    child.stdin.write(encoded)
  }
  child.stdin.on('error', () => {})
  child.on('error', () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new NativeProtocolError('native_spawn_failed')) }
    pending.clear()
  })
  child.stderr.on('data', bytes => { stderr = (stderr + bytes.toString('utf8')).slice(-4096) })
  child.stdout.on('data', bytes => {
    const lines = (remainder + decoder.write(bytes)).split('\n')
    remainder = lines.pop() || ''
    if (Buffer.byteLength(remainder) > 4 * 1024 * 1024) { child.kill('SIGTERM'); return }
    for (const line of lines) {
      if (!line.trim()) continue
      if (Buffer.byteLength(line) > 4 * 1024 * 1024) { child.kill('SIGTERM'); return }
      let record
      try { record = JSON.parse(line) } catch { continue }
      if (!record || typeof record !== 'object') continue
      const request = pending.get(record.id)
      const response = request && (record.type === 'response' || Object.hasOwn(record, 'result') || Object.hasOwn(record, 'error'))
      if (response) {
        pending.delete(record.id); clearTimeout(request.timer)
        // A later line in this chunk can already belong to the next turn.
        try {
          if (record.success === false || record.error) {
            const error = new NativeProtocolError('native_request_refused', { cause: record.error || record.data })
            request.onRefusal?.(error)
            request.reject(error)
          } else {
            request.onResponse?.(record)
            request.resolve(record)
          }
        } catch (error) { request.reject(error) }
      } else {
        try { onRecord?.(record) } catch { child.kill('SIGTERM') }
      }
    }
  })
  return {
    child, exited, send,
    request(record, { timeout = timeoutMs, onResponse, onRefusal } = {}) {
      const id = record.id || randomUUID()
      if (pending.has(id) || pending.size >= 64) return Promise.reject(new NativeProtocolError('native_request_capacity'))
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new NativeProtocolError('native_receipt_unknown')) }, timeout)
        pending.set(id, { resolve, reject, timer, onResponse, onRefusal })
        try { send({ ...record, id }) } catch (error) { pending.delete(id); clearTimeout(timer); reject(error) }
      })
    },
    async close() {
      if (closed) return exited
      child.stdin.end()
      const stop = signal => {
        try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal); else child.kill(signal) } catch {}
      }
      stop('SIGTERM')
      const timer = setTimeout(() => stop('SIGKILL'), 2500)
      try { return await exited } finally { clearTimeout(timer) }
    },
    diagnostic() { return stderr },
  }
}

module.exports = { createJsonlPeer, NativeProtocolError }
