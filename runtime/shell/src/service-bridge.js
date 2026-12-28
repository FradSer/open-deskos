'use strict'

const { projectFutuPresentation } = require('./plugins/readings/futu-presentation')

const MAX_LINE = 8 * 1024 * 1024
const MAX_PENDING = 128

// Only the parent owns these two pipes. The peer is a local capability, never
// decoded from JSON. Existing providers register handlers for their lifetime.
function createServiceBridge({ input = process.stdin, output = process.stdout, maxBytes = MAX_LINE, maxPending = MAX_PENDING } = {}) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const client = Object.freeze({ signal })
  const methods = new Map()
  const pending = new Set()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pendingBytes = 0
  let accepting = false
  let buffer = Buffer.allocUnsafe(Math.min(maxBytes, 4096))
  let offset = 0
  let dropping = false

  function close() {
    if (signal.aborted) return
    accepting = false
    input.removeListener('data', receive)
    input.pause()
    lifetime.abort()
  }

  function write(record) {
    if (signal.aborted) return
    let line
    try { line = JSON.stringify(record) }
    catch { line = null }
    if (!line || Buffer.byteLength(line) >= maxBytes) {
      line = JSON.stringify(record.id === undefined
        ? { event: 'error', args: ['event-unavailable'] }
        : { id: record.id, error: line ? 'response-too-large' : 'method-failed' })
    }
    // Never queue unlimited status events for a wedged or departed parent.
    if (output.writableLength > maxBytes * 2) return close()
    try { output.write(line + '\n') } catch { close() }
  }

  function send(event, ...args) {
    if (accepting) write({ event, args })
  }

  async function dispatch(bytes) {
    let request
    try { request = JSON.parse(decoder.decode(bytes)) }
    catch { return send('error', 'invalid-request') }
    const { id, method, args } = request || {}
    if (!Number.isSafeInteger(id) || id < 0 || pending.has(id)) return send('error', 'invalid-request')
    if (Object.keys(request).length !== 3 || typeof method !== 'string' || method.length > 128 ||
        !Array.isArray(args) || args.length > 16) return write({ id, error: 'invalid-request' })
    if (!accepting) return write({ id, error: 'not-ready' })
    const handler = methods.get(method)
    if (!handler) return write({ id, error: 'method-unavailable' })
    if (pending.size >= maxPending || pendingBytes + bytes.length > maxBytes * 2) return write({ id, error: 'busy' })
    const size = bytes.length
    pending.add(id)
    pendingBytes += size
    try {
      const value = await handler(client, ...args)
      // Apply the same projection when a signed replacement owns the source.
      const result = method === 'odk-futu-holdings' ? projectFutuPresentation(value) : value
      write({ id, result: result ?? null })
    } catch {
      write({ id, error: 'method-failed' })
    } finally {
      pending.delete(id)
      pendingBytes -= size
    }
  }

  // Buffer bytes, not strings. Dropping the whole line on overflow avoids
  // mistaking the tail of a malformed request for a second command.
  function receive(chunk) {
    let start = 0
    while (start < chunk.length && !signal.aborted) {
      const newline = chunk.indexOf(10, start)
      const end = newline === -1 ? chunk.length : newline
      const length = offset + end - start
      if (!dropping && length >= maxBytes) {
        dropping = true
        send('error', 'request-too-large')
      }
      if (!dropping) {
        if (length > buffer.length) {
          const grown = Buffer.allocUnsafe(Math.min(maxBytes, Math.max(length, buffer.length * 2)))
          buffer.copy(grown, 0, 0, offset)
          buffer = grown
        }
        chunk.copy(buffer, offset, start, end)
        offset = length
        if (newline !== -1 && offset) void dispatch(buffer.subarray(0, offset))
      }
      if (newline === -1) return
      dropping = false
      offset = 0
      start = newline + 1
    }
  }

  input.once('end', close)
  input.once('close', close)
  input.once('error', close)
  output.once('close', close)
  output.once('error', close)
  input.on('data', receive)
  return {
    signal, close, send,
    ready() {
      if (signal.aborted || accepting) return
      accepting = true
      send('ready')
    },
    isClient: peer => accepting && peer === client,
    ipc: Object.freeze({
      handle(method, handler) {
        if (typeof method !== 'string' || typeof handler !== 'function' || methods.has(method)) throw Error('invalid or duplicate service method')
        methods.set(method, handler)
      },
      removeHandler(method) { methods.delete(method) },
    }),
  }
}

module.exports = { createServiceBridge, MAX_LINE, MAX_PENDING }
