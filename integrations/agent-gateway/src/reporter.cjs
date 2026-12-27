'use strict'

const net = require('node:net')
const { randomUUID, createHash } = require('node:crypto')
const { bounded } = require('./readers.cjs')

function createDeskReporter({ gateway, desks = [], intervalMs = 5000, onState = () => {} }) {
  const peers = desks.map(desk => ({ ...desk, socket: null, ready: false, revisions: new Map(), signatures: new Map(), retry: null }))
  let stopped = false, active, debounce, timer, unsubscribe
  const request = (command, fields = {}) => gateway.handle({ version: 1, requestId: randomUUID(), command, ...fields })
  const send = (peer, frame) => {
    const body = JSON.stringify({ v: 1, ...frame }) + '\n'
    if (!peer.socket || peer.socket.destroyed || peer.socket.writableLength > 2 * 1024 * 1024 || Buffer.byteLength(body) > 1024 * 1024) return false
    peer.socket.write(body); return true
  }
  async function refresh(readFiles = true) {
    if (stopped) return
    if (active) return active
    active = (async () => {
      const snapshot = await request('list', { refresh: readFiles })
      if (!snapshot.ok || stopped) return
      const sessions = snapshot.sessions.slice(0, 64).map(session => ({ ...session, gateway: true, requests: undefined,
        latestGoal: bounded(session.latestGoal, 1024), activity: bounded(session.activity, 1024) }))
      for (const peer of peers) {
        if (!peer.ready) continue
        if (!send(peer, { type: 'sessions', sessions, observation: snapshot.observation,
          omittedSessions: (snapshot.omittedSessions || 0) + Math.max(0, snapshot.sessions.length - sessions.length) })) { peer.socket?.destroy(); continue }
        const present = new Set(sessions.map(session => session.sessionId))
        for (const id of peer.revisions.keys()) if (!present.has(id)) peer.revisions.delete(id)
        for (const session of sessions) {
          if (stopped || !peer.ready) break
          const signature = JSON.stringify([session.revision, session.position, session.updatedAt, session.state])
          if (!['running', 'waiting'].includes(session.state) && peer.signatures.get(session.sessionId) === signature) continue
          // Partial output can change without changing the admission revision.
          const history = await request('history', { sessionId: session.sessionId })
          if (!history.ok) continue
          const digest = createHash('sha256').update(signature).update(JSON.stringify(history.events)).digest('hex')
          if (peer.revisions.get(session.sessionId) === digest) continue
          const retained = []; let bytes = 0
          for (const event of (history.events || []).slice(-300).reverse()) {
            const size = Buffer.byteLength(JSON.stringify(event))
            if (bytes + size > 900 * 1024) break
            // Legacy desks discard partial metadata. A draft must never carry
            // a terminal reason that survives that projection.
            retained.unshift(event.partial && event.stopReason === 'stop' ? { ...event, stopReason: undefined } : event)
            bytes += size
          }
          if (send(peer, { type: 'events', sessionId: session.sessionId, replace: true, events: retained,
            truncated: history.truncated || retained.length < history.events.length })) { peer.revisions.set(session.sessionId, digest); peer.signatures.set(session.sessionId, signature) }
        }
      }
    })().catch(() => onState({ state: 'inventory_unavailable' })).finally(() => { active = null })
    return active
  }
  function connect(peer) {
    if (stopped) return
    let address
    try { address = new URL('tcp://' + peer.address); if (!address.hostname || !address.port || address.username || address.password || address.pathname && address.pathname !== '/') throw Error('Invalid desk address') }
    catch { onState({ address: peer.address, state: 'invalid_address' }); return }
    const socket = net.connect({ host: address.hostname.replace(/^\[|\]$/g, ''), port: Number(address.port) })
    peer.socket = socket; peer.ready = false; peer.revisions.clear(); peer.signatures.clear()
    let pending = ''
    socket.setKeepAlive(true, 15000); socket.setTimeout(10000, () => socket.destroy())
    socket.once('connect', () => send(peer, { type: 'hello', machine: peer.machine, token: peer.token }))
    socket.on('data', bytes => {
      pending += bytes.toString('utf8')
      if (Buffer.byteLength(pending) > 65536) { socket.destroy(); return }
      const rows = pending.split('\n'); pending = rows.pop()
      for (const line of rows.filter(Boolean)) {
        let frame
        try { frame = JSON.parse(line) } catch { socket.destroy(); return }
        if (frame.v === 1 && frame.type === 'ack') {
          if (!frame.capabilities?.includes('agent-sessions-v1')) { onState({ address: peer.address, state: 'desk_upgrade_required' }); socket.destroy(); return }
          peer.ready = true; socket.setTimeout(0); onState({ address: peer.address, state: 'connected' }); void refresh()
        } else if (frame.type === 'error') { onState({ address: peer.address, state: 'report_refused' }); socket.destroy() }
      }
    })
    socket.on('error', () => {})
    socket.once('close', () => {
      peer.ready = false; peer.socket = null
      if (!stopped) { onState({ address: peer.address, state: 'disconnected' }); peer.retry = setTimeout(() => connect(peer), 10000); peer.retry.unref() }
    })
  }
  return {
    start() {
      unsubscribe = gateway.subscribe(() => { if (!debounce) debounce = setTimeout(() => { debounce = null; void refresh(false) }, 250) })
      for (const peer of peers) connect(peer)
      timer = setInterval(() => { void refresh() }, intervalMs); timer.unref()
    },
    refresh,
    async close() {
      stopped = true; clearInterval(timer); clearTimeout(debounce); unsubscribe?.()
      for (const peer of peers) { clearTimeout(peer.retry); peer.socket?.destroy() }
      await active
    },
  }
}

module.exports = { createDeskReporter }
