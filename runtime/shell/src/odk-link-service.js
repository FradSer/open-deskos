const { conclusionPage } = require('./pi-conclusions')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { timingSafeEqual, createHmac, createHash, randomBytes } = require('node:crypto')
const { StringDecoder } = require('node:string_decoder')
const { boundedEvent, retainEvents, MAX_EVENTS, MAX_SESSION_EVENT_BYTES } = require('./pi-session-events')
const { isNamedPipe, listenChannel } = require('./local-channel')
const { projectPersonalAgentFrame } = require('./personal-agent-frame')
const { parseReplyTo } = require('./personal-agent-reply-reference')

// The service bounds reported data itself: a reporting machine is never trusted
// to have bounded its own events. Its bounds are the shared ones, so a reporter
// and the service can never disagree about what fits.
const MAX_EVENTS_PER_SESSION = MAX_EVENTS
/** The history page size the Pi host accepts; the desk's own control path already rejects
 *  anything larger, so asking for MAX_EVENTS_PER_SESSION was refused outright. */
const MAX_EVENT_PAGE_ENTRIES = 100
/** Bounded forward paging when the live view reads a Hosted Pi's own session log. */
const MAX_EVENT_PAGES = 4
/** How many times the live view may re-anchor its window to reach the end of a log whose pages
 *  are byte-bounded, so large bodies cannot leave it showing an earlier slice. */
const MAX_EVENT_ATTEMPTS = 3
const MAX_SESSIONS_PER_MACHINE = 64
// Bound serialized descriptions, including JSON escaping. Workspace identity
// remains exact; an aggregate snapshot has its own explicit refusal below.
const MAX_REPORTED_SESSION_BYTES = 11 * 1024
/** A peer that has not authenticated within this window is dropped. */
const AUTH_TIMEOUT_MS = 10000
/** Unauthenticated peers may not accumulate. */
const MAX_CONNECTIONS = 64
const MAX_EVENT_TEXT = 200
const MAX_RECORD_BYTES = 1024 * 1024
const SESSION_STATUSES = new Set(['running', 'settled', 'exited', 'unknown'])
const HOSTED_PI_STATUSES = new Set(['pending', 'running', 'settled', 'finished', 'failed', 'cancelled', 'interrupted'])
const HOSTED_PI_TURN_OUTCOMES = new Set(['finished', 'failed', 'cancelled', 'interrupted'])
const ODK_LINK_PROTOCOL = 1
const ODK_LINK_CONTROL_PROTOCOL = 2
const ACCEPTED_CONTROL_PROTOCOLS = [ODK_LINK_CONTROL_PROTOCOL]
const CONTROL_DOMAIN = 'odk-control-v2'
// The phone's proof is bound to its own domain, so a Hosted Pi proof is never
// accepted as a Personal Agent proof, or the other way round.
const PERSONAL_AGENT_CONTROL_DOMAIN = 'odk-personal-agent-control-v2'
const PERSONAL_AGENT_CONTROL_PROTOCOL = 2
const CONTROL_NONCE_BYTES = 32
const CONTROL_ID_MAX_BYTES = 256
const CONTROL_PROMPT_MAX_BYTES = 64 * 1024
const HOST_REQUEST_TIMEOUT_MS = 5000
const MAX_RUNTIME_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_SOCKET_WRITE_BYTES = 2 * 1024 * 1024
/** The reason a Open DeskOS Link reports when it does not know a session at all; the
 *  events endpoint falls back to local log reading only for this one. */
const SESSION_LOG_MISSING = 'session-log-missing'

function encodeJsonLine(record) {
  return `${JSON.stringify(record)}\n`
}

/** Split records on LF only, tolerating a trailing CR. */
function parseRecords(chunk, remainder) {
  const text = `${remainder}${chunk}`
  const lines = text.split('\n')
  const pending = lines.pop() ?? ''
  const records = []
  for (const line of lines) {
    const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line
    if (trimmed.length === 0 || Buffer.byteLength(trimmed) > MAX_RECORD_BYTES) continue
    try {
      records.push(JSON.parse(trimmed))
    } catch {
      /* a malformed record never breaks a link */
    }
  }
  return { records, pending }
}

function recordReader(onOversize = () => {}) {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  let dropping = false
  return (chunk) => {
    let text = decoder.write(chunk)
    if (dropping) {
      const newline = text.indexOf('\n')
      if (newline === -1) return []
      text = text.slice(newline + 1)
      dropping = false
    }
    const lines = `${pending}${text}`.split('\n')
    pending = lines.pop() ?? ''
    const records = []
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
      if (line.length === 0) continue
      if (Buffer.byteLength(line) > MAX_RECORD_BYTES) {
        onOversize()
        continue
      }
      try { records.push(JSON.parse(line)) } catch { /* malformed records are isolated */ }
    }
    if (Buffer.byteLength(pending) > MAX_RECORD_BYTES) {
      pending = ''
      dropping = true
      onOversize()
    }
    return records
  }
}

/** Preserve the exact bounded UTF-8 command bytes, excluding only the LF delimiter. */
function personalAgentRecordReader(onInvalid) {
  let pending = Buffer.alloc(0)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  return chunk => {
    const rows = []
    let offset = 0
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset)
      const end = newline < 0 ? chunk.length : newline
      if (pending.length + end - offset > 128 * 1024) { pending = Buffer.alloc(0); onInvalid(); return [] }
      pending = Buffer.concat([pending, chunk.subarray(offset, end)])
      if (newline < 0) break
      const raw = pending; pending = Buffer.alloc(0); offset = newline + 1
      try { rows.push({ record: JSON.parse(decoder.decode(raw)), raw }) }
      catch { onInvalid(); return [] }
    }
    return rows
  }
}

function boundedText(value, max = MAX_EVENT_TEXT) {
  if (typeof value !== 'string') return ''
  for (const raw of value.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim()
    if (line.length === 0) continue
    return line.length > max ? `${line.slice(0, max - 1)}…` : line
  }
  return ''
}
/** A session as the runtime's Pi source expects to read it. */
function reportedSession(session, machine) {
  const status = SESSION_STATUSES.has(session.status) ? session.status : 'running'
  return {
    sessionId: String(session.sessionId),
    uuid: String(session.sessionId),
    pid: null,
    // A settled session is idle at its prompt, not a dead process: only an
    // exited report means the Pi process that owned it is gone.
    isAlive: status === 'running' || status === 'settled',
    status,
    cwd: typeof session.cwd === 'string' ? session.cwd : '',
    workspaceName: typeof session.workspaceName === 'string' && session.workspaceName.length > 0
      ? session.workspaceName
      : 'Unknown',
    startedAt: Number.isFinite(session.startedAt) ? session.startedAt : 0,
    updatedAt: Number.isFinite(session.updatedAt) ? session.updatedAt : 0,
    latestGoal: typeof session.latestGoal === 'string' ? session.latestGoal : '',
    activity: typeof session.activity === 'string' ? session.activity : '',
    ...(typeof session.name === 'string' ? { name: session.name } : {}),
    modifiedFiles: [],
    source: 'odk-link',
    reportedBy: machine,
    ...agentFields(session),
  }
}

function agentFields(session) {
  if (typeof session.agent !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(session.agent)
    || !boundedIdentity(session.nativeSessionId)) return {}
  return { agent: session.agent, nativeSessionId: session.nativeSessionId,
    ...(typeof session.historyOnly === 'boolean' ? { historyOnly: session.historyOnly } : {}),
    ...(session.status === 'unknown' && session.historyOnly === false && session.isAlive === true ? { isAlive: true } : {}),
    ...(session.gateway === true ? { gateway: true } : {}),
    ...(typeof session.revision === 'string' && /^[a-f0-9]{64}$/.test(session.revision) ? { revision: session.revision } : {}),
    ...(boundedIdentity(session.nativeTurnId) ? { nativeTurnId: session.nativeTurnId } : {}),
    ...(typeof session.state === 'string' && ['starting', 'idle', 'running', 'waiting', 'error', 'uncertain', 'ended', 'interrupted', 'unknown'].includes(session.state) ? { state: session.state } : {}),
    ...(session.capabilities && typeof session.capabilities === 'object' ? { capabilities: Object.fromEntries(['read', 'reply', 'cancel', 'respond', 'resume'].map(key => [key, session.capabilities[key] === true])) } : {}) }
}

function tokenMatches(expected, presented) {
  if (typeof expected !== 'string' || typeof presented !== 'string') return false
  // Buffer UTF-8 encoding replaces lone surrogates with U+FFFD. Reject
  // malformed UTF-16 first so two distinct secrets cannot alias after encoding.
  try {
    new TextEncoder().encodeInto(expected, new Uint8Array(Buffer.byteLength(expected) + 4))
    new TextEncoder().encodeInto(presented, new Uint8Array(Buffer.byteLength(presented) + 4))
    if (Buffer.from(expected, 'utf8').toString('utf8') !== expected || Buffer.from(presented, 'utf8').toString('utf8') !== presented) return false
  } catch { return false }
  const expectedBytes = Buffer.from(expected, 'utf8')
  const presentedBytes = Buffer.from(presented, 'utf8')
  if (expectedBytes.length !== presentedBytes.length) return false
  return timingSafeEqual(expectedBytes, presentedBytes)
}

function boundedIdentity(value) {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= CONTROL_ID_MAX_BYTES && !/[\r\n\0]/.test(value)
}

function boundedPath(value) {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 4096 && !/[\r\n\0]/.test(value)
}

function boundedUtf8(value, maxBytes) {
  if (typeof value !== 'string') return ''
  const bytes = Buffer.from(value)
  if (bytes.length <= maxBytes) return value
  let end = maxBytes
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1
  return bytes.subarray(0, end).toString('utf8')
}

function controlTranscript({ machine, sessionId, nonce }) {
  return `${CONTROL_DOMAIN}\n${ODK_LINK_CONTROL_PROTOCOL}\n${nonce}\n${machine}\n${sessionId}`
}

function controlProof(credential, transcript) {
  return createHmac('sha256', credential).update(controlTranscript(transcript)).digest('hex')
}

function personalAgentControlTranscript({ nonce, firstFrameSHA256 }) {
  return `${PERSONAL_AGENT_CONTROL_DOMAIN}\n${PERSONAL_AGENT_CONTROL_PROTOCOL}\n${nonce}\n${firstFrameSHA256}`
}

function personalAgentProofMatches(credential, identity, proof) {
  if (typeof credential !== 'string' || credential.length === 0 || typeof proof !== 'string') return false
  const expected = createHmac('sha256', credential).update(personalAgentControlTranscript(identity)).digest('hex')
  return tokenMatches(expected, proof)
}

function proofMatches(credential, transcript, proof) {
  if (typeof credential !== 'string' || credential.length === 0 || typeof proof !== 'string') return false
  const expected = controlProof(credential, transcript)
  return tokenMatches(expected, proof)
}

function safeWrite(socket, record, maxRecordBytes = MAX_RECORD_BYTES) {
  if (socket.destroyed || !socket.writable) return false
  const line = encodeJsonLine(record)
  const bytes = Buffer.byteLength(line)
  if (bytes > maxRecordBytes || socket.writableLength + bytes > MAX_SOCKET_WRITE_BYTES) {
    socket.destroy()
    return false
  }
  return socket.write(line)
}

function withTimeout(operation, timeoutMs, reason = 'pi host timeout') {
  let timer
  return Promise.race([
    Promise.resolve().then(operation),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(reason)), timeoutMs) }),
  ]).finally(() => clearTimeout(timer))
}

function normalizeHostedSession(session, attribution) {
  if (!session || typeof session !== 'object' || !boundedIdentity(String(session.sessionId ?? ''))) return null
  const sessionId = String(session.sessionId)
  const rawLifecycle = session.lifecycle
  const rawStatus = session.status ?? session.state
  const hostedStatus = HOSTED_PI_STATUSES.has(rawStatus) ? rawStatus : 'interrupted'
  const hostedLifecycle = rawLifecycle === 'launching'
    ? 'launching'
    : rawLifecycle === 'live' || rawLifecycle === 'alive'
      ? (hostedStatus === 'pending' ? 'launching' : 'live')
      : rawLifecycle === 'ended'
        ? 'ended'
        : rawLifecycle === 'interrupted'
          ? 'interrupted'
          : ['pending', 'running', 'settled'].includes(hostedStatus)
            ? (hostedStatus === 'pending' ? 'launching' : 'live')
            : hostedStatus === 'interrupted'
              ? 'interrupted'
              : 'ended'
  const live = hostedLifecycle === 'launching' || hostedLifecycle === 'live'
  const status = !live ? 'exited' : hostedStatus === 'settled' ? 'settled' : 'running'
  const cwd = typeof session.project === 'string' ? session.project : typeof session.cwd === 'string' ? session.cwd : ''
  return {
    sessionId,
    uuid: sessionId,
    pid: null,
    isAlive: live,
    status,
    hostedLifecycle,
    ...(HOSTED_PI_TURN_OUTCOMES.has(session.turnOutcome) ? { lastTurnOutcome: session.turnOutcome } : {}),
    cwd,
    workspaceName: typeof session.workspaceName === 'string' && session.workspaceName ? session.workspaceName : path.basename(cwd) || 'Unknown',
    startedAt: Number.isFinite(session.startedAt) ? session.startedAt : 0,
    updatedAt: Number.isFinite(session.updatedAt) ? session.updatedAt : Number.isFinite(session.startedAt) ? session.startedAt : 0,
    latestGoal: boundedUtf8(typeof session.goal === 'string' ? session.goal : session.latestGoal, 8 * 1024),
    activity: boundedUtf8(session.activity, 4 * 1024),
    modifiedFiles: [],
    source: 'hosted-pi',
    hostedPi: true,
    ...(attribution ? { controlAttribution: attribution } : {}),
  }
}

/** The first non-internal IPv4 address, so the listener never binds every interface. */
function localAddress() {
  const interfaces = os.networkInterfaces()
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address
    }
  }
  return '127.0.0.1'
}

function resolveListenHost(env = process.env) {
  const configured = (env.ODK_LINK_BIND ?? '').trim()
  return configured.length > 0 ? configured : localAddress()
}

function reportTime(session) {
  if (Number.isFinite(session.updatedAt)) return session.updatedAt
  return Number.isFinite(session.startedAt) ? session.startedAt : 0
}

function boundedJsonText(value, maxBytes) {
  const text = boundedUtf8(value, maxBytes)
  if (Buffer.byteLength(JSON.stringify(text)) <= maxBytes + 2) return text
  let low = 0
  let high = Buffer.byteLength(text)
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(JSON.stringify(boundedUtf8(text, middle))) <= maxBytes + 2) low = middle
    else high = middle - 1
  }
  return boundedUtf8(text, low)
}

function normalizedReport(session, id, machine) {
  const report = {
    sessionId: id,
    status: SESSION_STATUSES.has(session.status) ? session.status : 'running',
    cwd: typeof session.cwd === 'string' ? session.cwd : '',
    workspaceName: typeof session.workspaceName === 'string' ? session.workspaceName : '',
    startedAt: Number.isFinite(session.startedAt) ? session.startedAt : 0,
    ...(Number.isFinite(session.updatedAt) ? { updatedAt: session.updatedAt } : {}),
    latestGoal: boundedJsonText(session.latestGoal, 8 * 1024),
    activity: boundedJsonText(session.activity, 4 * 1024),
    ...(session.discovered === true ? { discovered: true } : {}),
    ...(typeof session.name === 'string' ? { name: session.name.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ').trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, '').trimEnd() } : {}),
    ...agentFields(session),
  }
  for (const limit of [4096, 2048, 1024, 512, 256, 0]) {
    if (Buffer.byteLength(JSON.stringify(reportedSession(report, machine))) <= MAX_REPORTED_SESSION_BYTES) break
    for (const field of ['name', 'latestGoal', 'activity']) {
      if (typeof report[field] === 'string') report[field] = boundedJsonText(report[field], limit)
    }
  }
  return Buffer.byteLength(JSON.stringify(reportedSession(report, machine))) <= MAX_REPORTED_SESSION_BYTES ? report : null
}

function latestReport(reports) {
  // In-process state wins over inventory copies while its owner is alive.
  // An exited direct report may yield to a newer discovered/resumed session.
  const values = [...reports.values()]
  const gateway = values.filter(report => report.gateway === true)
  if (gateway.length) return gateway.reduce((latest, candidate) => reportTime(candidate) >= reportTime(latest) ? candidate : latest)
  const direct = values.filter(report => report.discovered !== true && ['running', 'settled'].includes(report.status))
  const candidates = direct.length > 0 ? direct : values
  // Map order is receipt order; equal timestamps prefer the latest receipt.
  return candidates.reduce((latest, candidate) => reportTime(candidate) >= reportTime(latest) ? candidate : latest)
}

function createOdkLinkService({
  token, controlCredential = '', socketPath, port = 8765, host, env = process.env,
  channelToken = '', platform = process.platform,
  now = () => Date.now(), authTimeoutMs = AUTH_TIMEOUT_MS, hostAdapter = null,
  hostRequestTimeoutMs = HOST_REQUEST_TIMEOUT_MS, personalAgent = null, personalAgentDevelopment = false,
} = {}) {
  if (typeof token !== 'string' || token.length === 0) throw new Error('a Open DeskOS Link Service requires a token')
  if (typeof controlCredential !== 'string') throw new Error('the Control Credential must be a string')
  if (typeof socketPath !== 'string' || (!path.isAbsolute(socketPath) && !isNamedPipe(socketPath))) {
    throw new Error('a Open DeskOS Link Service requires an absolute Unix socket path or a named pipe')
  }
  const listenHost = host ?? resolveListenHost(env)
  let connections = 0
  const machines = new Map()
  const controlAttributions = new Map()
  const pendingControlAttachments = new Map()
  const openSockets = new Set()
  const completionSubscribers = new Set()
  const server = net.createServer()
  let runtimeChannel = null
  let lastChannelRejection = null
  let started = false
  let personalAgentFrame = null
  const personalAgentIsDevelopment = personalAgentDevelopment === true
  let personalAgentUnsubscribe = null
  let personalAgentStarted = false
  const personalAgentSockets = new Set()
  const personalAgentClients = new Map()

  function personalAgentRecord() {
    return {
      v: ODK_LINK_PROTOCOL,
      type: 'personal-agent',
      development: personalAgentIsDevelopment,
      frame: personalAgentFrame ?? projectPersonalAgentFrame(null),
    }
  }

  /**
   * One frame per change reaches every attached phone. The desk assembles that
   * frame from the resident Personal Agent client it already runs, so Android and
   * the Electron renderer read the same fields.
   */
  function publishPersonalAgent() {
    if (personalAgentSockets.size === 0) return
    const record = personalAgentRecord()
    for (const attached of [...personalAgentSockets]) safeWrite(attached, record)
  }

  function setPersonalAgentStatus(status) {
    const next = projectPersonalAgentFrame(status)
    // Repeating an unchanged frame would only make the phone re-render it.
    if (personalAgentFrame && JSON.stringify(next) === JSON.stringify(personalAgentFrame)) return
    personalAgentFrame = next
    publishPersonalAgent()
  }

  /**
   * The resident client pushes every change and also answers a snapshot, so the
   * desk reads whichever its source offers and holds the newest frame for a
   * phone that attaches later.
   */
  function readPersonalAgent() {
    const value = typeof personalAgent?.snapshot === 'function' ? personalAgent.snapshot() : null
    if (!value) return
    if (typeof value.then === 'function') {
      value.then((status) => { if (status) setPersonalAgentStatus(status) }).catch((error) => {
        // A refused snapshot is a state the phone must see, not a silence.
        setPersonalAgentStatus({ state: 'unavailable', message: error?.message || 'Personal Agent snapshot unavailable' })
      })
      return
    }
    setPersonalAgentStatus(value)
  }

  function subscribePersonalAgent() {
    if (!personalAgent || typeof personalAgent.subscribe !== 'function' || personalAgentUnsubscribe) return
    if (typeof personalAgent.start === 'function' && !personalAgentStarted) {
      personalAgent.start()
      personalAgentStarted = true
    }
    personalAgentUnsubscribe = personalAgent.subscribe((status) => { if (status) setPersonalAgentStatus(status) }) || null
  }

  function track(socket) {
    openSockets.add(socket)
    connections += 1
    socket.on('close', () => {
      openSockets.delete(socket)
      connections -= 1
    })
    return socket
  }

  function machineState(machine) {
    let state = machines.get(machine)
    if (!state) {
      state = { machine, sessions: new Map(), links: new Map(), observations: new Map(), connectedAt: now(), lastSeenAt: now() }
      machines.set(machine, state)
    }
    return state
  }

  /** Bound the machine's session set, dropping a finished session first. */
  function boundSessions(state) {
    while (state.sessions.size > MAX_SESSIONS_PER_MACHINE) {
      let victimId = null
      let victimAt = Number.POSITIVE_INFINITY
      let fallbackId = null
      let fallbackAt = Number.POSITIVE_INFINITY
      for (const [id, entry] of state.sessions) {
        const at = reportTime(entry.session)
        if (entry.session.status !== 'running' && at < victimAt) {
          victimAt = at
          victimId = id
        }
        if (at < fallbackAt) {
          fallbackAt = at
          fallbackId = id
        }
      }
      const target = victimId ?? fallbackId
      if (target === null) return
      state.sessions.delete(target)
      for (const owned of state.links.values()) owned.delete(target)
    }
  }

  function forgetReport(state, socket, id) {
    const entry = state.sessions.get(id)
    if (!entry) return
    entry.reports.delete(socket)
    if (entry.reports.size === 0) {
      state.sessions.delete(id)
    } else {
      entry.session = latestReport(entry.reports)
    }
  }

  function publishDiscoveryHint() {
    // Hints only request a read. Completion identity and verification remain
    // the reader's responsibility, including for reporters loaded before metadata support.
    for (const socket of completionSubscribers) safeWrite(socket, { v: ODK_LINK_PROTOCOL, type: 'completion' })
  }

  function publishCompletion(entry) {
    const event = entry.events.at(-1)
    if (entry.session.status === 'running' || event?.kind !== 'assistant' || event.stopReason !== 'stop' || !event.eventId) return
    entry.completedIds ??= new Set()
    if (entry.completedIds.has(event.eventId)) return
    entry.completedIds.add(event.eventId)
    if (entry.completedIds.size > MAX_EVENTS_PER_SESSION) entry.completedIds.delete(entry.completedIds.values().next().value)
    publishDiscoveryHint()
  }

  function applySessions(state, socket, sessions, observation) {
    if (!Array.isArray(sessions)) return
    if (observation !== undefined) state.observations.set(socket, {
      available: observation?.available === true,
      unboundProcesses: Number.isSafeInteger(observation?.unboundProcesses) && observation.unboundProcesses >= 0
        ? Math.min(4096, observation.unboundProcesses) : 0,
      at: now(),
    })
    else state.observations.delete(socket)
    const seen = new Set()
    let omittedSessions = 0
    for (const session of sessions) {
      if (!session || typeof session !== 'object') continue
      const id = typeof session.sessionId === 'string' || typeof session.sessionId === 'number' ? String(session.sessionId) : ''
      if (!boundedIdentity(id)) { omittedSessions += 1; continue }
      const report = normalizedReport(session, id, state.machine)
      if (!report) { omittedSessions += 1; continue }
      seen.add(id)
      const existing = state.sessions.get(id)
      const previousStatus = existing?.session.status
      const entry = existing ?? { session: report, events: [], reports: new Map() }
      entry.reports.delete(socket)
      entry.reports.set(socket, report)
      entry.session = latestReport(entry.reports)
      state.sessions.set(id, entry)
      publishCompletion(entry)
      const latest = entry.events.at(-1)
      if (previousStatus === 'running' && entry.session.status !== 'running' && (!latest?.eventId || !latest.stopReason)) publishDiscoveryHint()
    }
    // A Pi process reports its own set, not every process on the machine.
    // Replacement and disconnect are scoped to this authenticated connection.
    for (const id of state.links.get(socket) || []) {
      if (!seen.has(id)) forgetReport(state, socket, id)
    }
    state.links.set(socket, seen)
    boundSessions(state)
    if (omittedSessions > 0) safeWrite(socket, { v: ODK_LINK_PROTOCOL, type: 'error', reason: 'reporting session identity exceeds metadata budget', omittedSessions })
  }

  function applyEvents(state, socket, sessionId, events, replace = false) {
    const entry = state.sessions.get(sessionId)
    if (!entry?.reports.has(socket) || !Array.isArray(events)) return
    if (entry.session.gateway === true && entry.session !== entry.reports.get(socket)) return
    const bounded = events.map(boundedEvent).filter(Boolean)
    if (bounded.length === 0 && !replace) return
    const previous = entry.events.at(-1)
    if (replace && entry.reports.get(socket)?.gateway === true) entry.events = retainEvents(bounded)
    else {
      const positions = new Map(), merged = []
      for (const event of [...entry.events, ...bounded]) {
        if (event.eventId && positions.has(event.eventId)) merged[positions.get(event.eventId)] = event
        else { if (event.eventId) positions.set(event.eventId, merged.length); merged.push(event) }
      }
      entry.events = retainEvents(merged)
    }
    publishCompletion(entry)
    const latest = entry.events.at(-1)
    if (entry.session.status !== 'running' && latest?.kind === 'assistant'
      && (!latest.eventId || !latest.stopReason) && (!latest.stopReason || latest.stopReason === 'stop')
      && JSON.stringify(latest) !== JSON.stringify(previous)) publishDiscoveryHint()
  }

  function explicitVersionMismatch(socket, received) {
    safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'version-mismatch', received, accepted: ACCEPTED_CONTROL_PROTOCOLS })
    socket.end()
  }

  function controlError(socket, requestId, reason) {
    safeWrite(socket, {
      v: ODK_LINK_CONTROL_PROTOCOL,
      type: 'error',
      ...(boundedIdentity(requestId) ? { requestId } : {}),
      reason,
    })
  }

  async function hostRequest(record) {
    if (!hostAdapter || typeof hostAdapter.request !== 'function') throw new Error('pi host unavailable')
    return withTimeout(() => hostAdapter.request(record), hostRequestTimeoutMs)
  }

  async function hostAttach(record, handlers) {
    if (!hostAdapter || typeof hostAdapter.attach !== 'function') throw new Error('pi host unavailable')
    let completed = false
    const attempt = Promise.resolve().then(() => hostAdapter.attach(record, handlers)).then((attached) => {
      // A timeout cannot cancel an adapter Promise. Release a connection that
      // materializes afterwards so the abandoned Console never owns the host.
      if (completed) attached?.connection?.close?.()
      return attached
    })
    try {
      return await withTimeout(() => attempt, hostRequestTimeoutMs)
    } finally {
      completed = true
    }
  }

  function validateControlRequest(record, attachment) {
    if (!record || record.v !== ODK_LINK_CONTROL_PROTOCOL || !boundedIdentity(record.requestId)) return 'invalid control request'
    if (!['list', 'launch', 'history', 'attach', 'prompt', 'cancel', 'end'].includes(record.type)) return 'unknown control request'
    if (['history', 'attach', 'prompt', 'cancel', 'end'].includes(record.type) && !boundedIdentity(record.sessionId)) return 'session identity required'
    if (['launch', 'prompt', 'cancel', 'end'].includes(record.type) && !boundedIdentity(record.mutationId)) return 'mutation identity required'
    if (record.type === 'attach' && !boundedIdentity(record.attachmentId)) return 'attachment identity required'
    if (record.type === 'launch') {
      if (!boundedIdentity(record.sessionId) || !boundedPath(record.project) || typeof record.prompt !== 'string' || record.prompt.trim().length === 0 || Buffer.byteLength(record.prompt) > CONTROL_PROMPT_MAX_BYTES) return 'invalid launch request'
    }
    if (record.type === 'prompt' && (typeof record.prompt !== 'string' || record.prompt.trim().length === 0 || Buffer.byteLength(record.prompt) > CONTROL_PROMPT_MAX_BYTES)) return 'invalid prompt'
    if (record.type === 'history' || record.type === 'attach') {
      if (record.after !== undefined && record.after !== null && (!Number.isSafeInteger(record.after) || record.after < 0)) return 'invalid position'
      if (record.limit !== undefined && (!Number.isSafeInteger(record.limit) || record.limit < 1 || record.limit > 100)) return 'invalid history limit'
      if (record.through !== undefined && (!Number.isSafeInteger(record.through) || record.through < 0 || (Number.isSafeInteger(record.after) && record.through < record.after))) return 'invalid history boundary'
    }
    if (attachment && record.sessionId && record.sessionId !== attachment.sessionId) return 'attached session mismatch'
    if (attachment && ['prompt', 'cancel', 'end'].includes(record.type) && record.attachmentId !== attachment.attachmentId) return 'attachment identity mismatch'
    return ''
  }

  function attachControl(socket, hello, initialBytes = null) {
    const readRecords = recordReader(() => controlError(socket, undefined, 'control record too large'))
    const identity = { machine: hello.machine, sessionId: hello.sessionId }
    const nonce = randomBytes(CONTROL_NONCE_BYTES).toString('hex')
    let authenticated = false
    let attachment = null
    let hostConnection = null
    let processing = Promise.resolve()
    let closed = false
    let pendingAttachment = null
    let oneShotAccepted = false
    socket.setTimeout(authTimeoutMs, () => { if (!authenticated) socket.destroy() })

    const clearAttribution = () => {
      if (pendingAttachment && pendingControlAttachments.get(pendingAttachment.sessionId) === pendingAttachment) {
        pendingControlAttachments.delete(pendingAttachment.sessionId)
      }
      pendingAttachment = null
      if (attachment && controlAttributions.get(attachment.sessionId)?.socket === socket) controlAttributions.delete(attachment.sessionId)
      hostConnection?.close?.()
      hostConnection = null
    }

    const handleRequest = async (record) => {
      const problem = validateControlRequest(record, attachment)
      if (problem) return controlError(socket, record?.requestId, problem)
      const requestId = record.requestId
      if (['list', 'launch', 'history'].includes(record.type)) {
        if (attachment && record.type !== 'history') return controlError(socket, requestId, 'attach connection accepts history or attached commands only')
        if (!attachment) oneShotAccepted = true
        try {
          const result = await hostRequest({ ...record, console: identity })
          safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'ack', requestId, result: result && typeof result === 'object' ? result : { value: result } })
        } catch (error) {
          controlError(socket, requestId, error?.message || 'pi host unavailable')
        }
        if (!attachment) socket.end()
        return
      }
      if (record.type === 'attach') {
        clearAttribution()
        try {
          // Replacement is fail-closed: fence both an attributed Console and
          // an Attach still awaiting the host before starting the new Attach.
          const previous = controlAttributions.get(record.sessionId)
          if (previous?.socket && previous.socket !== socket) {
            controlAttributions.delete(record.sessionId)
            controlError(previous.socket, undefined, 'attach replaced')
            previous.socket.end()
          }
          const pending = pendingControlAttachments.get(record.sessionId)
          if (pending?.socket && pending.socket !== socket) {
            pending.replaced = true
            controlError(pending.socket, pending.requestId, 'attach replaced')
            pending.socket.end()
          }
          const attempt = { socket, requestId, replaced: false }
          pendingAttachment = { sessionId: record.sessionId, ...attempt }
          pendingControlAttachments.set(record.sessionId, pendingAttachment)
          const attached = await hostAttach({ ...record, console: identity }, {
            onRecord(hostRecord) {
              if (!hostRecord || typeof hostRecord !== 'object') return
              if (hostRecord.type === 'event') {
                const events = Array.isArray(hostRecord.events)
                  ? hostRecord.events.map(boundedEvent).filter(Boolean)
                  : [boundedEvent(hostRecord.event)].filter(Boolean)
                if (events.length === 0 || !Number.isSafeInteger(hostRecord.position) || hostRecord.position < 0) return
                safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'event', sessionId: record.sessionId, attachmentId: record.attachmentId, position: hostRecord.position, events })
                return
              }
              if (hostRecord.type === 'state') {
                const state = HOSTED_PI_STATUSES.has(hostRecord.state) ? hostRecord.state : 'interrupted'
                const response = typeof hostRecord.response === 'string' ? boundedUtf8(hostRecord.response, 16 * 1024) : ''
                safeWrite(socket, {
                  v: ODK_LINK_CONTROL_PROTOCOL, type: 'state', sessionId: record.sessionId, attachmentId: record.attachmentId, state,
                  ...(typeof hostRecord.lifecycle === 'string' ? { lifecycle: hostRecord.lifecycle } : {}),
                  ...(typeof hostRecord.activity === 'string' ? { activity: hostRecord.activity } : {}),
                  ...(typeof hostRecord.turnOutcome === 'string' ? { turnOutcome: hostRecord.turnOutcome } : {}),
                  ...(response ? { response } : {}),
                })
                if (['finished', 'failed', 'cancelled', 'interrupted'].includes(hostRecord.turnOutcome) && response) {
                  safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'terminal', sessionId: record.sessionId, attachmentId: record.attachmentId, outcome: hostRecord.turnOutcome, response })
                }
                return
              }
              if (hostRecord.type === 'ack' && boundedIdentity(hostRecord.requestId)) safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'ack', requestId: hostRecord.requestId, sessionId: record.sessionId, ...(hostRecord.result !== undefined ? { result: hostRecord.result } : {}) })
              else if (hostRecord.type === 'error') controlError(socket, hostRecord.requestId, hostRecord.reason || 'pi host unavailable')
            },
            onError(error) { controlError(socket, undefined, error?.message || 'pi host unavailable') },
            onClose() { if (!socket.destroyed) socket.end() },
          })
          if (pendingControlAttachments.get(record.sessionId) !== pendingAttachment || pendingAttachment.replaced || closed || socket.destroyed) {
            attached.connection?.close?.()
            return
          }
          pendingControlAttachments.delete(record.sessionId)
          pendingAttachment = null
          attachment = { sessionId: record.sessionId, attachmentId: record.attachmentId }
          hostConnection = attached.connection
          controlAttributions.set(record.sessionId, { ...identity, socket })
          for (const entry of attached.history?.entries ?? []) {
            const events = Array.isArray(entry?.events) ? entry.events.map(boundedEvent).filter(Boolean) : []
            if (events.length > 0 && Number.isSafeInteger(entry.position) && entry.position > 0) {
              safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'event', sessionId: record.sessionId, attachmentId: record.attachmentId, position: entry.position, events })
            }
          }
          const boundary = attached.boundary ?? 0
          safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'caught_up', sessionId: record.sessionId, attachmentId: record.attachmentId, boundary })
          safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'ack', requestId, result: { sessionId: record.sessionId, attachmentId: record.attachmentId, boundary, caughtUp: true } })
        } catch (error) {
          if (pendingAttachment && pendingControlAttachments.get(record.sessionId) === pendingAttachment) {
            pendingControlAttachments.delete(record.sessionId)
          }
          pendingAttachment = null
          controlError(socket, requestId, error?.message || 'pi host unavailable')
          socket.end()
        }
        return
      }
      if (!attachment || !hostConnection || typeof hostConnection.send !== 'function') return controlError(socket, requestId, 'attach required')
      hostConnection.send({ ...record, console: identity })
    }

    const handleRecords = (records) => {
      for (const record of records) {
        if (!record || typeof record !== 'object') continue
        if (record.v !== ODK_LINK_CONTROL_PROTOCOL) {
          explicitVersionMismatch(socket, record.v)
          return
        }
        if (!authenticated) {
          if (record.type !== 'control-proof' || !proofMatches(controlCredential, { ...identity, nonce }, record.proof)) {
            controlError(socket, undefined, controlCredential ? 'control credential refused' : 'control unavailable')
            socket.end()
            return
          }
          authenticated = true
          socket.setTimeout(0)
          safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'control-ack', ...identity, at: now() })
          continue
        }
        if (oneShotAccepted) {
          controlError(socket, record.requestId, 'one-shot connection accepts one request')
          continue
        }
        if (!attachment && ['list', 'launch', 'history'].includes(record.type)) oneShotAccepted = true
        processing = processing.then(() => handleRequest(record)).catch(() => controlError(socket, record.requestId, 'control request failed'))
      }
    }

    socket.on('data', (chunk) => handleRecords(readRecords(chunk)))
    socket.on('error', () => socket.destroy())
    socket.on('close', () => { closed = true; clearAttribution() })
    safeWrite(socket, { v: ODK_LINK_CONTROL_PROTOCOL, type: 'challenge', nonce, algorithm: 'hmac-sha256' })
    if (initialBytes?.length) handleRecords(readRecords(initialBytes))
  }

  /**
   * The phone reads the desk's Personal Agent over the same listener. It holds
   * one outbound connection, so the desk gains no inbound port, and it submits
   * an owner turn only with the Control Credential.
   */
  function attachPersonalAgent(socket, hello, initialBytes = null) {
    const readRecords = personalAgentRecordReader(() => socket.destroy())
    let nonce = null
    let command = null
    let firstFrameSHA256 = null
    let expiresAt = 0
    let submitting = false
    socket.setKeepAlive(true, 15000)
    socket.setTimeout(0)
    // A phone is a reader, not a reporter, so it never joins the machine session
    // snapshot. The desk still reports it as its own connected client.
    const client = { machine: hello.machine, sessionId: hello.sessionId, connectedAt: now() }
    personalAgentClients.set(socket, client)
    socket.on('close', () => {
      personalAgentClients.delete(socket)
      personalAgentSockets.delete(socket)
    })
    socket.on('error', () => socket.destroy())

    function refuse(requestId, reason) {
      safeWrite(socket, {
        v: ODK_LINK_PROTOCOL,
        type: 'error',
        ...(boundedIdentity(requestId) ? { requestId } : {}),
        reason,
      })
    }

    const keysAre = (record, required, optional = []) => record && typeof record === 'object' && !Array.isArray(record)
      && required.every(key => Object.hasOwn(record, key)) && Object.keys(record).every(key => required.includes(key) || optional.includes(key))
    const consume = () => { const value = { nonce, command, firstFrameSHA256, expiresAt }; nonce = null; command = null; firstFrameSHA256 = null; return value }
    function submitTurn(record) {
      const pending = consume()
      if (!pending.command || !pending.nonce) return refuse(record.requestId, 'control challenge required')
      if (!keysAre(record, ['v', 'type', 'requestId', 'proof']) || record.requestId !== pending.command.requestId) return refuse(record.requestId, 'invalid personal submission')
      if (now() > pending.expiresAt || !personalAgentProofMatches(controlCredential, pending, record.proof)) return refuse(record.requestId, 'control proof refused')
      if (!personalAgent || typeof personalAgent.sendText !== 'function') return refuse(record.requestId, 'personal agent unavailable')
      submitting = true
      Promise.resolve()
        .then(() => personalAgent.sendText(pending.command.text, pending.command.replyTo))
        .then(receipt => {
          const accepted = typeof receipt === 'boolean' ? receipt : receipt?.accepted === true
          safeWrite(socket, { v: ODK_LINK_PROTOCOL, type: 'personal-agent-receipt', requestId: pending.command.requestId, accepted })
          readPersonalAgent()
        })
        .catch(() => refuse(record.requestId, 'turn delivery not confirmed'))
        .finally(() => { submitting = false })
    }
    const handleRecords = rows => {
      for (const { record, raw } of rows) {
        if (!record || typeof record !== 'object') continue
        if (record.v !== PERSONAL_AGENT_CONTROL_PROTOCOL) { consume(); refuse(record.requestId, 'protocol version refused'); socket.end(); return }
        if (record.type === 'personal-agent-control') {
          consume()
          if (submitting) { refuse(record.requestId, 'personal agent turn in flight'); continue }
          if (!keysAre(record, ['v', 'type', 'machine', 'sessionId', 'requestId', 'text'], ['replyTo'])
            || record.machine !== hello.machine || record.sessionId !== hello.sessionId || !boundedIdentity(record.requestId)
            || typeof record.text !== 'string' || !record.text.trim() || Buffer.byteLength(record.text) > 16 * 1024
            || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(record.text)
            || (record.replyTo !== undefined && !parseReplyTo(record.replyTo))) { refuse(record.requestId, 'invalid personal command'); continue }
          if (!controlCredential) { refuse(record.requestId, 'control unavailable'); continue }
          nonce = randomBytes(CONTROL_NONCE_BYTES).toString('hex')
          firstFrameSHA256 = createHash('sha256').update(raw).digest('hex')
          expiresAt = now() + AUTH_TIMEOUT_MS
          command = { requestId: record.requestId, text: record.text, ...(record.replyTo !== undefined ? { replyTo: parseReplyTo(record.replyTo) } : {}) }
          safeWrite(socket, { v: PERSONAL_AGENT_CONTROL_PROTOCOL, type: 'challenge', requestId: command.requestId, nonce, firstFrameSHA256, algorithm: 'hmac-sha256', domain: PERSONAL_AGENT_CONTROL_DOMAIN })
        } else if (record.type === 'personal-agent-submit') submitTurn(record)
        else { consume(); refuse(record.requestId, 'unknown personal agent record') }
      }
    }

    socket.on('data', (chunk) => handleRecords(readRecords(chunk)))
    safeWrite(socket, { v: ODK_LINK_PROTOCOL, type: 'personal-agent-ready' })
    // The attaching phone is registered after this frame, so it receives exactly
    // one copy of the current state and every change that follows.
    readPersonalAgent()
    safeWrite(socket, personalAgentRecord())
    personalAgentSockets.add(socket)
    if (initialBytes?.length) handleRecords(readRecords(initialBytes))
  }

  function attachPeer(socket) {
    let pending = Buffer.alloc(0)
    let decided = false
    socket.setTimeout(authTimeoutMs, () => socket.destroy())
    const decide = (chunk) => {
      if (decided) return
      pending = Buffer.concat([pending, chunk])
      if (pending.length > MAX_RECORD_BYTES) return socket.destroy()
      const newline = pending.indexOf(10)
      if (newline === -1) return
      decided = true
      socket.off('data', decide)
      let hello
      try { hello = JSON.parse(pending.subarray(0, newline).toString('utf8').replace(/\r$/, '')) }
      catch { return socket.destroy() }
      const rest = pending.subarray(newline + 1)
      pending = Buffer.alloc(0)
      if (!hello || typeof hello !== 'object') return socket.destroy()
      if (hello.v !== ODK_LINK_PROTOCOL && hello.v !== ODK_LINK_CONTROL_PROTOCOL) return explicitVersionMismatch(socket, hello.v)
      if (hello.v === ODK_LINK_CONTROL_PROTOCOL) {
        if (hello.type !== 'control-hello' || !boundedIdentity(hello.machine) || !boundedIdentity(hello.sessionId)) {
          controlError(socket, undefined, 'control hello required')
          socket.end()
          return
        }
        if (!tokenMatches(token, hello.token)) {
          controlError(socket, undefined, 'token refused')
          socket.end()
          return
        }
        attachControl(socket, hello, rest)
        return
      }
      if (hello.type === 'personal-agent-hello') {
        if (!boundedIdentity(hello.machine) || !boundedIdentity(hello.sessionId)) {
          safeWrite(socket, { v: ODK_LINK_PROTOCOL, type: 'error', reason: 'personal agent hello required' })
          socket.end()
          return
        }
        if (!tokenMatches(token, hello.token)) {
          safeWrite(socket, { v: ODK_LINK_PROTOCOL, type: 'error', reason: 'token refused' })
          socket.end()
          return
        }
        attachPersonalAgent(socket, hello, rest)
        return
      }
      attachReporter(socket, [hello], rest)
    }
    socket.on('data', decide)
    socket.on('error', () => socket.destroy())
  }

  function attachReporter(socket, initialRecords = [], initialBytes = null) {
    const readRecords = recordReader()
    let authenticated = false
    let machine = null
    socket.setKeepAlive(true, 15000)
    // A peer that never authenticates must not hold a connection open.
    socket.setTimeout(authTimeoutMs, () => {
      if (!authenticated) socket.destroy()
    })

    const handleRecords = (records) => {
      for (const record of records) {
        if (!record || typeof record !== 'object' || record.v !== ODK_LINK_PROTOCOL) continue
        if (!authenticated) {
          if (record.type !== 'hello' || !boundedIdentity(record.machine)) {
            socket.write(encodeJsonLine({ v: ODK_LINK_PROTOCOL, type: 'error', reason: 'hello required' }))
            socket.destroy()
            return
          }
          if (!tokenMatches(token, record.token)) {
            socket.write(encodeJsonLine({ v: ODK_LINK_PROTOCOL, type: 'error', reason: 'token refused' }))
            socket.destroy()
            return
          }
          authenticated = true
          socket.setTimeout(0)
          machine = record.machine
          const joined = machineState(machine)
          joined.connectedAt = now()
          joined.links.set(socket, new Set())
          socket.write(encodeJsonLine({ v: ODK_LINK_PROTOCOL, type: 'ack', at: now(), capabilities: ['agent-sessions-v1'] }))
          continue
        }
        const state = machineState(machine)
        state.lastSeenAt = now()
        if (record.type === 'sessions') applySessions(state, socket, record.sessions, record.observation)
        else if (record.type === 'events') {
          applyEvents(state, socket, String(record.sessionId ?? ''), record.events, record.replace === true)
        } else if (record.type === 'bye') {
          socket.end()
        } else if (['list', 'launch', 'history', 'attach', 'prompt', 'cancel', 'end'].includes(record.type)) {
          safeWrite(socket, { v: ODK_LINK_PROTOCOL, type: 'error', ...(boundedIdentity(record.requestId) ? { requestId: record.requestId } : {}), reason: 'reporting link is report-only' })
        }
      }
    }
    socket.on('data', (chunk) => handleRecords(readRecords(chunk)))
    if (initialRecords.length > 0) handleRecords(initialRecords)
    if (initialBytes?.length) handleRecords(readRecords(initialBytes))
    socket.on('error', () => socket.destroy())
    // A dropped link makes its machine's sessions unavailable rather than stale,
    // but only once its last link is gone: one machine may run several Pi
    // processes, and they share the machine's identity.
    socket.on('close', () => {
      if (machine === null) return
      const state = machines.get(machine)
      if (!state) return
      for (const id of state.links.get(socket) || []) forgetReport(state, socket, id)
      state.links.delete(socket)
      state.observations.delete(socket)
      if (state.links.size === 0) machines.delete(machine)
    })
  }

  /**
   * One entry per session identity.
   *
   * A session can legitimately be described by more than one Reporting Machine:
   * every reporter's inventory names the sessions of the whole machine, while
   * the owner also reports it directly. Emitting the (machine, session) cross
   * product would show one session twice, count it twice, and collide on the
   * identity the runtime keys its own rows by. The richest report wins.
   */
  function collectSessions() {
    const chosen = new Map()
    for (const [machine, state] of machines) {
      for (const [id, entry] of state.sessions) {
        const candidate = { machine, entry }
        const identity = JSON.stringify([entry.session.agent || 'pi', entry.session.nativeSessionId || id])
        const current = chosen.get(identity)
        if (current === undefined || preferReport(candidate, current)) chosen.set(identity, candidate)
      }
    }
    return chosen
  }

  function preferReport(candidate, current) {
    if ((candidate.entry.session.gateway === true) !== (current.entry.session.gateway === true)) return candidate.entry.session.gateway === true
    const candidateHasEvents = candidate.entry.events.length > 0
    const currentHasEvents = current.entry.events.length > 0
    if (candidateHasEvents !== currentHasEvents) return candidateHasEvents
    const candidateAt = reportTime(candidate.entry.session)
    const currentAt = reportTime(current.entry.session)
    if (candidateAt !== currentAt) return candidateAt > currentAt
    // Machines are visited in connection order, so an equally fresh first
    // report stays chosen and a snapshot is deterministic.
    return false
  }

  async function hostedSnapshot() {
    try {
      const response = await hostRequest({ v: ODK_LINK_CONTROL_PROTOCOL, type: 'list', requestId: `runtime-${randomBytes(8).toString('hex')}` })
      const raw = Array.isArray(response) ? response : response?.sessions
      const sessions = Array.isArray(raw)
        ? raw.map((session) => {
          const attribution = controlAttributions.get(String(session?.sessionId ?? ''))
          return normalizeHostedSession(session, attribution ? { machine: attribution.machine, sessionId: attribution.sessionId } : null)
        }).filter(Boolean).slice(0, MAX_SESSIONS_PER_MACHINE)
        : []
      return { ok: true, sessions, scannedAt: now() }
    } catch (error) {
      return { ok: false, reason: error?.message || 'pi host unavailable', sessions: [], scannedAt: now() }
    }
  }

  async function hostedEventsForSession(sessionId) {
    if (!boundedIdentity(sessionId) || !hostAdapter || typeof hostAdapter.request !== 'function') {
      return { ok: false, reason: SESSION_LOG_MISSING }
    }
    try {
      // The host caps a history page at MAX_EVENT_PAGE_ENTRIES and always scans forward from
      // `after`, so a plain after:0 read returns the OLDEST page of a long session while this
      // view wants the newest window. Learn the boundary, start at the tail of the window the
      // desk is willing to show, then page forward to the end of the log.
      const probe = await hostRequest({
        v: ODK_LINK_CONTROL_PROTOCOL,
        type: 'history',
        requestId: `runtime-history-probe-${randomBytes(8).toString('hex')}`,
        sessionId,
        after: 0,
        limit: 1,
      })
      const boundary = Number.isSafeInteger(probe?.boundary) && probe.boundary > 0 ? probe.boundary : 0
      // Start at the tail of the window the desk is willing to show, then page forward to the end
      // of the log. A byte-bounded page holds far fewer entries than a count-bounded one, so the
      // first window usually stops short; each attempt re-anchors later, keeping the newest entries
      // this one covered, until the pages reach the end.
      let start = Math.max(0, boundary - MAX_EVENTS_PER_SESSION)
      let collected = []
      let reachedEnd = boundary === 0
      for (let attempt = 0; attempt < MAX_EVENT_ATTEMPTS && !reachedEnd; attempt += 1) {
        collected = []
        let after = start
        let next = null
        for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
          const history = await hostRequest({
            v: ODK_LINK_CONTROL_PROTOCOL,
            type: 'history',
            requestId: `runtime-history-${randomBytes(8).toString('hex')}`,
            sessionId,
            after,
            limit: MAX_EVENT_PAGE_ENTRIES,
          })
          if (Array.isArray(history?.entries)) collected.push(...history.entries)
          next = history?.nextPosition
          if (next === null || next === undefined) { reachedEnd = true; break }
          // A page that does not advance cannot be paged past: the host returns the same offset
          // when one entry is too large for a single page.
          if (next === after) break
          after = next
        }
        if (reachedEnd || collected.length === 0) break
        const reanchored = boundary - collected.length
        if (reanchored <= start) break
        start = reanchored
      }
      const events = retainEvents(collected.flatMap((entry) => Array.isArray(entry?.events)
        ? entry.events.map(boundedEvent).filter(Boolean)
        : []))
      const firstPosition = Number.isSafeInteger(collected[0]?.position) ? collected[0].position : null
      const skippedOlder = firstPosition === null ? boundary > 0 : firstPosition > 1
      return {
        ok: true,
        events,
        // The view is incomplete both when the delivered window no longer starts at the log's
        // first entry and when paging never reached the end, so it must never read as complete.
        truncated: skippedOlder || !reachedEnd,
      }
    } catch (error) {
      const reason = error?.message || 'pi host unavailable'
      return { ok: false, reason: /not found|unknown|missing/i.test(reason) ? SESSION_LOG_MISSING : reason }
    }
  }

  /** The snapshot shape the runtime's Pi source already validates. */
  function snapshot() {
    const sessions = []
    const workspaces = new Map()
    for (const { machine, entry } of collectSessions().values()) {
      const session = reportedSession(entry.session, machine)
      sessions.push(session)
      const workspace = session.cwd || session.workspaceName || 'Default'
      if (!workspaces.has(workspace)) workspaces.set(workspace, { name: session.workspaceName, cwd: session.cwd, sessions: [] })
      workspaces.get(workspace).sessions.push(session)
    }
    sessions.sort((a, b) => (b.updatedAt || b.startedAt || 0) - (a.updatedAt || a.startedAt || 0))
    const machines_ = [...machines.keys()].sort()
    const observations = [...machines.values()].flatMap(state => [...state.observations.values()].sort((a, b) => b.at - a.at).slice(0, 1))
    return {
      ok: true,
      ...(observations.length ? { observation: { available: observations.every(value => value.available),
        unboundProcesses: observations.reduce((total, value) => total + value.unboundProcesses, 0) } } : {}),
      source: {
        kind: 'odk-link',
        label: machines_.length === 0 ? 'Open DeskOS Link' : `Open DeskOS Link · ${machines_.join(', ')}`,
      },
      scannedAt: now(),
      summary: {
        total: sessions.length,
        running: sessions.filter((session) => session.status === 'running').length,
        settled: sessions.filter((session) => session.status === 'settled').length,
        exited: sessions.filter((session) => session.status === 'exited').length,
        ...(sessions.some(session => session.status === 'unknown') ? { unknown: sessions.filter(session => session.status === 'unknown').length } : {}),
        workspacesCount: workspaces.size,
      },
      sessions,
      workspaces: [...workspaces.values()].map((workspace) => ({ ...workspace })),
    }
  }

  function eventsForSession(sessionId) {
    // One session may be described by several machines, and only its owner has
    // its events. Answering from the first machine that merely knows the
    // session reports "no events yet" for a session that has a readable stream.
    const matches = [...collectSessions().values()].filter(({ entry }) => entry.session.sessionId === sessionId)
    const known = matches.length > 0 || [...machines.values()].some(state => state.sessions.has(sessionId))
    for (const { entry } of matches) if (entry.events.length > 0) return { ok: true, events: entry.events, truncated: true }
    return { ok: false, reason: known ? 'no-reported-events' : SESSION_LOG_MISSING }
  }

  function handleRuntimeRequest(socket) {
    const readRecords = recordReader()
    const writeRuntime = (record, requestId) => {
      if (Buffer.byteLength(encodeJsonLine(record)) > MAX_RUNTIME_RESPONSE_BYTES) {
        return safeWrite(socket, {
          v: ODK_LINK_PROTOCOL, type: 'error', ok: false, reason: 'odk-link-response-too-large',
          ...(boundedIdentity(requestId) ? { requestId } : {}),
        }, MAX_RUNTIME_RESPONSE_BYTES)
      }
      return safeWrite(socket, record, MAX_RUNTIME_RESPONSE_BYTES)
    }
    socket.on('data', (chunk) => {
      for (const record of readRecords(chunk)) {
        if (!record || typeof record !== 'object' || record.v !== ODK_LINK_PROTOCOL) continue
        if (record.type === 'subscribe-completions') {
          if (Object.keys(record).length !== 2) continue
          if (!completionSubscribers.has(socket)) {
            completionSubscribers.add(socket)
            safeWrite(socket, { v: ODK_LINK_PROTOCOL, type: 'completion' })
          }
        } else if (record.type === 'snapshot') writeRuntime(snapshot(), record.requestId)
        else if (record.type === 'conclusions') {
          try { writeRuntime(conclusionPage(machines, { cursor: record.cursor ?? null, limit: record.limit ?? 16 }), record.requestId) }
          catch { writeRuntime({ok:false,reason:'invalid_conclusion_page'},record.requestId) }
        }
        else if (record.type === 'events') {
          const sessionId = String(record.sessionId ?? '')
          if (record.hostedPi === true) hostedEventsForSession(sessionId).then(reply => writeRuntime(reply, record.requestId))
          else {
            const reported = eventsForSession(sessionId)
            if (reported.reason !== SESSION_LOG_MISSING) writeRuntime(reported, record.requestId)
            else hostedEventsForSession(sessionId).then(reply => writeRuntime(reply, record.requestId))
          }
        } else if (record.type === 'machines') {
          writeRuntime({ v: ODK_LINK_PROTOCOL, type: 'machines', machines: [...machines.keys()] }, record.requestId)
        } else if (record.type === 'hosted-sessions') {
          hostedSnapshot().then((reply) => writeRuntime({ v: ODK_LINK_PROTOCOL, type: 'hosted-sessions', ...reply }, record.requestId))
        }
      }
    })
    socket.on('error', () => socket.destroy())
    socket.once('close', () => completionSubscribers.delete(socket))
  }

  async function openRuntimeSocket() {
    // The runtime channel is what a package on this machine talks to. Its
    // authentication is the endpoint's own: a Unix socket in a directory only
    // this user can enter, or, where a named pipe carries no owner to check, the
    // shared channel token that only this user can read.
    runtimeChannel = await listenChannel({
      endpoint: socketPath,
      token: channelToken,
      platform,
      onConnection: (socket) => handleRuntimeRequest(track(socket)),
      onReject: (reason) => {
        // Stated once per distinct reason: a client with the wrong token should
        // be visible in the journal, but not able to fill it.
        if (reason === lastChannelRejection) return
        lastChannelRejection = reason
        process.stderr.write(`Open DeskOS Link runtime channel refused a connection: ${reason}\n`)
      },
    })
  }

  return {
    listenHost,
    async start() {
      if (started) return { host: listenHost, port: server.address().port }
      server.maxConnections = MAX_CONNECTIONS
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, listenHost, () => {
          server.off('error', reject)
          resolve()
        })
      })
      server.on('connection', (socket) => attachPeer(track(socket)))
      try {
        await openRuntimeSocket()
      } catch (error) {
        // A refused start must not leave the network listener running.
        await new Promise((resolve) => server.close(resolve))
        throw error
      }
      started = true
      // A failed start must leave no subscription behind, so the resident
      // connection is taken only once the listener and channel are up.
      subscribePersonalAgent()
      readPersonalAgent()
      return { host: listenHost, port: server.address().port }
    },
    async stop() {
      // Every Open DeskOS Link is long-lived, so close() alone would wait for
      // connections that never end and a signal would hang. The service tracks
      // its own sockets rather than relying on an API that may not exist.
      for (const socket of [...openSockets]) socket.destroy()
      openSockets.clear()
      completionSubscribers.clear()
      await Promise.all([
        new Promise((resolve) => server.close(resolve)),
        // The runtime channel withdraws its own endpoint: a stopped service must
        // not leave a path that looks like a channel.
        runtimeChannel ? runtimeChannel.close() : Promise.resolve(),
      ])
      runtimeChannel = null
      if (personalAgentUnsubscribe) {
        try { personalAgentUnsubscribe() } catch { /* a failed release must not block a stop */ }
        personalAgentUnsubscribe = null
      }
      if (personalAgentStarted && typeof personalAgent?.stop === 'function') {
        try { personalAgent.stop() } catch { /* the resident client owns its own cleanup */ }
      }
      personalAgentStarted = false
      personalAgentSockets.clear()
      personalAgentClients.clear()
      personalAgentFrame = null
      machines.clear()
      controlAttributions.clear()
      pendingControlAttachments.clear()
      started = false
    },
    snapshot,
    eventsForSession,
    hostedSnapshot,
    machines: () => [...machines.keys()],
    connections: () => connections,
    sessionCount: () => snapshot().summary.total,
    /** The phones reading this desk, as the desk sees them. */
    personalAgentClients: () => [...personalAgentClients.values()],
  }
}

module.exports = {
  createOdkLinkService,
  parseRecords,
  boundedEvent,
  boundedText,
  localAddress,
  resolveListenHost,
  reportedSession,
  MAX_EVENTS_PER_SESSION,
  MAX_SESSION_EVENT_BYTES,
  MAX_SESSIONS_PER_MACHINE,
  SESSION_LOG_MISSING,
  ODK_LINK_PROTOCOL,
  ODK_LINK_CONTROL_PROTOCOL,
  controlProof,
  controlTranscript,
  personalAgentControlTranscript,
  tokenMatches,
}
