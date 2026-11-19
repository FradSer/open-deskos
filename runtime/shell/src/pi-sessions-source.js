const { execFile } = require('node:child_process')
const { scanAgentSessions } = require('./agent-sessions-client')
const { createPiReadSource } = require('./pi-read-source')

function quote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function validSession(session) {
  return session && typeof session === 'object' && typeof session.isAlive === 'boolean'
    && ['running', 'settled', 'exited', 'unknown'].includes(session.status)
    && (session.pid === null || (Number.isSafeInteger(session.pid) && session.pid > 0))
    && ['cwd', 'workspaceName', 'latestGoal', 'uuid', 'sessionId', 'command', 'activity', 'recap'].every((key) => session[key] === undefined || typeof session[key] === 'string')
    && (session.hostedLifecycle === undefined || ['launching', 'live', 'ended', 'interrupted'].includes(session.hostedLifecycle))
    && (session.lastTurnOutcome === undefined || ['finished', 'failed', 'cancelled', 'interrupted'].includes(session.lastTurnOutcome))
    && (session.hostedPi === undefined || session.hostedPi === true)
    && (session.controlAttribution === undefined || (session.controlAttribution && typeof session.controlAttribution.machine === 'string' && typeof session.controlAttribution.sessionId === 'string'))
    && (session.modifiedFiles === undefined || (Array.isArray(session.modifiedFiles) && session.modifiedFiles.every((file) => typeof file === 'string')))
}

function validSnapshot(data) {
  const counts = ['total', 'running', 'settled', 'exited', 'workspacesCount']
  return data?.ok === true && Number.isFinite(data.scannedAt)
    && Math.abs(Date.now() - data.scannedAt) < 60000
    && Array.isArray(data.sessions) && Array.isArray(data.workspaces)
    && counts.every((key) => Number.isSafeInteger(data.summary?.[key]) && data.summary[key] >= 0)
    && data.summary.total === data.sessions.length
    && data.summary.workspacesCount === data.workspaces.length
    && (data.summary.unknown === undefined || Number.isSafeInteger(data.summary.unknown) && data.summary.unknown >= 0)
    && data.summary.total === data.summary.running + data.summary.settled + data.summary.exited + (data.summary.unknown || 0)
    && data.sessions.every(validSession)
    && data.workspaces.every((workspace) => workspace && Array.isArray(workspace.sessions) && workspace.sessions.every(validSession))
}

function unavailable(source, error) {
  return { ok: false, source, error, scannedAt: null, summary: null, sessions: [], workspaces: [] }
}

/**
 * One entry per session identity.
 *
 * A reporting machine may describe the same session from several processes: one
 * owns it directly while the others name it in their inventory. Reporting them
 * separately would show one session twice and count it twice, and it would
 * collide on the identity this page keys its rows by. The runtime resolves it
 * itself rather than trusting every peer to, so a page never renders one
 * session as two. The freshest report describes the session; an equally fresh
 * one that actually reported activity is preferred.
 */
function dedupeSessions(sessions) {
  const winners = new Map()
  const order = []
  for (const session of sessions) {
    // A session with no identity cannot collide with another, so it is kept as
    // it is rather than being dropped for lacking one.
    const rawId = session && typeof session === 'object' ? String(session.nativeSessionId || session.uuid || session.sessionId || '') : ''
    const id = rawId ? `${session.agent || 'pi'}:${rawId}` : ''
    if (id.length === 0) {
      order.push({ session })
      continue
    }
    const current = winners.get(id)
    if (current === undefined) {
      order.push({ id })
      winners.set(id, session)
    } else if (prefersOver(session, current)) {
      winners.set(id, session)
    }
  }
  return order.map((entry) => (entry.id === undefined ? entry.session : winners.get(entry.id)))
}

function prefersOver(candidate, current) {
  // Desk-owned Hosted Pi identity is authoritative over a Reported Session
  // collision regardless of which source carries the newer observation.
  if (candidate.hostedPi === true && current.hostedPi !== true) return true
  if (current.hostedPi === true && candidate.hostedPi !== true) return false
  if ((candidate.gateway === true) !== (current.gateway === true)) return candidate.gateway === true
  const candidateAt = Number(candidate.updatedAt) || Number(candidate.startedAt) || 0
  const currentAt = Number(current.updatedAt) || Number(current.startedAt) || 0
  if (candidateAt !== currentAt) return candidateAt > currentAt
  const candidateActive = typeof candidate.activity === 'string' && candidate.activity.length > 0
  const currentActive = typeof current.activity === 'string' && current.activity.length > 0
  if (candidateActive !== currentActive) return candidateActive
  return false
}

/** Rebuild the snapshot around the deduplicated set so its own invariants hold. */
function summaryFor(sessions, workspacesCount) {
  return {
    total: sessions.length,
    running: sessions.filter((session) => session.status === 'running').length,
    settled: sessions.filter((session) => session.status === 'settled').length,
    exited: sessions.filter((session) => session.status === 'exited').length,
    ...(sessions.some(session => session.status === 'unknown') ? { unknown: sessions.filter(session => session.status === 'unknown').length } : {}),
    workspacesCount,
  }
}

function dedupeSnapshot(data) {
  const sessions = dedupeSessions(data.sessions)
  if (sessions.length === data.sessions.length) return data
  const workspaces = new Map()
  for (const session of sessions) {
    const key = session.cwd || session.workspaceName || 'Default'
    if (!workspaces.has(key)) workspaces.set(key, { name: session.workspaceName, cwd: session.cwd, sessions: [] })
    workspaces.get(key).sessions.push(session)
  }
  return {
    ...data,
    sessions,
    workspaces: [...workspaces.values()],
    summary: summaryFor(sessions, workspaces.size),
  }
}

function scanRemote(config, source, execute, signal) {
  const { host, node, collector } = config
  const validPath = (value) => typeof value === 'string' && value.startsWith('/') && !/[\r\n\0]/.test(value)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$/.test(host || '') || !validPath(node) || !validPath(collector)) {
    return Promise.resolve(unavailable(source, 'Invalid SSH configuration: set host and absolute Node/collector paths.'))
  }
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ConnectTimeout=5', '-o', 'ConnectionAttempts=1', '-o', 'ServerAliveInterval=3',
    '-o', 'ServerAliveCountMax=1', '-o', 'ClearAllForwardings=yes', host,
    `${quote(node)} ${quote(collector)}`]
  return new Promise((resolve) => {
    let child
    let launched = false
    let closed = false
    let completed = false
    let settled = false
    let result
    const onClose = () => {
      closed = true
      if (completed) finish(result)
    }
    const finish = value => {
      if (settled) return
      result = value
      completed = true
      // execFile reports AbortError before the process and stdio close.
      if (signal?.aborted && !closed && (!launched || typeof child?.once === 'function')) return
      settled = true
      child?.removeListener?.('close', onClose)
      resolve(value)
    }
    child = execute('ssh', args, { encoding: 'utf8', timeout: 10000, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGKILL', signal }, (error, stdout, stderr) => {
      // A Windows host's ssh client can deliver the collector's line and then stay
      // alive until the deadline kills it, so the snapshot is read before the exit
      // status is considered: waiting for an exit would report a working remote
      // source as unavailable.
      const parsed = parseSnapshot(stdout)
      if (parsed) return finish({ ...parsed, source })
      if (error) return finish(unavailable(source, `SSH scan unavailable: ${failureDetail(stderr, error)}`))
      finish(unavailable(source, 'SSH collector returned an invalid or stale snapshot.'))
    })
    launched = true
    if (!settled) child?.once?.('close', onClose)
    if (completed) finish(result)
  })
}

function parseSnapshot(stdout) {
  try {
    const data = JSON.parse(stdout)
    return validSnapshot(data) ? data : null
  } catch {
    return null
  }
}

// What the CLI said is part of the report: the generic reason cost a diagnosis on a
// real host, where the answer was one line of ssh's own output.
function failureDetail(stderr, error) {
  const said = String(stderr || '').replace(/\s+/g, ' ').trim() || String(error?.message || '').replace(/\s+/g, ' ').trim()
  const guidance = 'check connection, host key, authentication, and collector.'
  return said ? `${guidance} It said: ${said.slice(-300)}` : guidance
}

function createConfiguredPiSessionReader({ env = process.env, scanLocal = () => scanAgentSessions({ env }), execute = execFile } = {}) {
  const config = { host: env.ODK_PI_SSH_HOST, node: env.ODK_PI_SSH_NODE, collector: env.ODK_PI_SSH_COLLECTOR }
  const remote = Object.values(config).some((value) => value !== undefined)
  const source = remote
    ? { kind: 'ssh', label: `Mac / SSH · ${config.host || 'unconfigured'}` }
    : { kind: 'local', label: 'Local' }
  const stopped = () => unavailable(source, 'Pi source stopped.')
  return { source, read: ({ signal: active }) => (remote
    ? scanRemote(config, source, execute, active)
    : Promise.resolve().then(() => active.aborted ? stopped() : scanLocal()).then((data) => ({ ...data, source }))) }
}

function createPiSessionsSource({ env = process.env, scanLocal = () => scanAgentSessions({ env, signal }), execute = execFile, odkLink = null, signal } = {}) {
  const configured = createConfiguredPiSessionReader({ env, scanLocal, execute })
  const source = configured.source
  const stopped = () => unavailable(source, 'Pi source stopped.')
  // Connected reporting machines own their snapshot; Hosted Pi overlays it.
  const scanConfiguredSource = active => configured.read({ signal: active })

  function overlayHosted(data, hosted) {
    if (data?.ok !== true || !Array.isArray(data.sessions) || hosted?.ok !== true || !Array.isArray(hosted.sessions) || hosted.sessions.length === 0) return data
    const sessions = dedupeSessions([...data.sessions, ...hosted.sessions])
    const workspaces = new Map()
    for (const session of sessions) {
      const key = session.cwd || session.workspaceName || 'Default'
      if (!workspaces.has(key)) workspaces.set(key, { name: session.workspaceName, cwd: session.cwd, sessions: [] })
      workspaces.get(key).sessions.push(session)
    }
    return { ...data, sessions, workspaces: [...workspaces.values()], summary: summaryFor(sessions, workspaces.size) }
  }

  function scan(active, own) {
    if (active.aborted) return Promise.resolve(stopped())
    // Reported Sessions still replace only the scanned reporting source. Hosted
    // Pi is desk-owned and overlays whichever normal source answered.
    if (!odkLink) return scanConfiguredSource(active).then((data) => data?.ok === true ? dedupeSnapshot(data) : data)
    return Promise.all([own(odkLink.machines({ signal: active })), own(odkLink.hostedSessions?.({ signal: active }) ?? { ok: false, sessions: [] })])
      .then(([machines, hosted]) => {
        if (active.aborted) return stopped()
        return Promise.resolve(machines.length === 0 ? scanConfiguredSource(active) : odkLink.snapshot({ signal: active }))
          .then((data) => overlayHosted(data?.ok === true ? dedupeSnapshot(data) : data, hosted))
      })
  }

  return createPiReadSource({ signal, coalesce: true, unavailable: stopped,
    read: (active, own) => scan(active, own).catch(() => unavailable(source, 'Pi scan unavailable.')) })
}

module.exports = { createAgentSessionsSource: createPiSessionsSource, createConfiguredAgentSessionReader: createConfiguredPiSessionReader,
  createPiSessionsSource, createConfiguredPiSessionReader, dedupeSessions, dedupeSnapshot }
