'use strict'

const { randomUUID } = require('node:crypto')

// Requests from authenticated local management tools travel to the one native
// UI over the private child pipe. A response can settle its own request once.
function createUiRequests({ ipc, send, isClient, signal }, channel) {
  const pending = new Map()
  const report = channel + '-report'
  let closed = false

  function finish(id, value, error) {
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    clearTimeout(request.timer)
    if (error) request.reject(Error(error))
    else request.resolve(value)
  }
  function close() {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    ipc.removeHandler(report)
    for (const id of pending.keys()) finish(id, null, 'stopped')
  }
  ipc.handle(report, (peer, value) => {
    if (closed || !isClient(peer) || !pending.has(value?.requestId)) return false
    finish(value.requestId, value)
    return true
  })
  signal.addEventListener('abort', close, { once: true })
  return {
    close,
    request(command, timeout) {
      return new Promise((resolve, reject) => {
        if (closed || signal.aborted) return reject(Error('stopped'))
        if (pending.size >= 32) return reject(Error('busy'))
        const requestId = randomUUID()
        const timer = setTimeout(() => finish(requestId, null, 'timeout'), timeout)
        pending.set(requestId, { timer, resolve, reject })
        try { send(channel + '-request', { requestId, ...command }) }
        catch { finish(requestId, null, 'send-failed') }
      })
    },
  }
}

module.exports = { createUiRequests }
