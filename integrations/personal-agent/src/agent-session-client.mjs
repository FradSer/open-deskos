import { randomUUID } from 'node:crypto'
import { taskCommand, taskTransportExchange, carriedProject, taskMutationFailure, taskNotSentError } from './task-client.mjs'
import { validSessionName } from './session-replies.mjs'
import { isProjectDescendant } from './task-project.mjs'

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const DIGEST = /^[a-f0-9]{64}$/
const MUTATIONS = new Set(['start', 'resume', 'prompt', 'cancel', 'respond', 'end'])
export const DEFAULT_SESSION_AGENT = 'pi'

function task(session) {
  // The gateway's activity field contains assistant text. Only native state
  // describes work, and idle cannot settle an outstanding admission.
  const activity = session.isAlive === true && (session.state === 'running' || session.state === 'waiting') ? 'working'
    : session.isAlive === true && session.state === 'idle' && !session.nativeTurnId && !session.currentTurnId ? 'idle' : undefined
  return { taskId: session.sessionId, project: session.cwd, agent: session.agent, nativeSessionId: session.nativeSessionId,
    ...(activity ? { activity } : {}),
    ...(validSessionName(session.name) ? { sessionName: session.name } : {}),
    state: session.state === 'idle' ? 'settled' : session.state === 'error' ? 'failed' : session.state === 'starting' ? 'pending' : session.state || session.status,
    lifecycle: session.state === 'starting' ? 'launching' : session.isAlive ? 'live' : session.lifecycle || 'unknown',
    revision: session.revision, currentTurnId: session.nativeTurnId || null, lastTurnId: session.lastTurnId || null,
    ...(session.lastTurnOutcome ? { turnOutcome: session.lastTurnOutcome } : {}),
    capabilities: session.capabilities || { read: true }, requests: session.requests || [], prompt: session.latestGoal || '', response: session.activity || '',
    updatedAt: new Date(session.updatedAt || 0).toISOString(), verification: 'not_run' }
}

/** Shared native gateway transport; legacy tool names remain compatibility identifiers. */
export async function agentSessionTaskRequest(target, request, signal, timeout = 10000) {
  const command = request.command === 'launch' ? 'start' : request.command
  if (![...MUTATIONS, 'list', 'status', 'history'].includes(command) || !carriedProject(request.project, Boolean(target.host))) throw taskNotSentError('Invalid agent session request')
  const sessionId = request.taskId || (command === 'start' ? randomUUID() : undefined)
  if (command !== 'list' && !UUID.test(sessionId || '')) throw taskNotSentError('Invalid agent session identity')
  if (command === 'start' && (typeof request.agent !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(request.agent))) {
    if (request.agent !== undefined) throw taskNotSentError('Invalid agent provider')
  }
  if (['start', 'prompt'].includes(command) && (typeof request.prompt !== 'string' || !request.prompt.trim() || Buffer.byteLength(request.prompt) > 16384)) throw taskNotSentError('Invalid agent prompt')
  const mutationId = MUTATIONS.has(command) ? request.mutationId || randomUUID() : undefined
  if (mutationId && !UUID.test(mutationId)) throw taskNotSentError('Invalid mutation identity')
  if (MUTATIONS.has(command) && command !== 'start' && !DIGEST.test(request.expectedRevision || '')) throw taskNotSentError('Read the current agent session revision before control')
  const payload = { version: 1, requestId: randomUUID(), command, project: request.project,
    ...(command === 'list' && request.refresh === false ? { refresh: false } : {}),
    ...(sessionId ? { sessionId } : {}), ...(mutationId ? { mutationId } : {}),
    ...(command === 'start' ? { agent: request.agent ?? DEFAULT_SESSION_AGENT, text: request.prompt } : {}),
    ...(command === 'resume' && request.prompt !== undefined ? { text: request.prompt } : {}),
    ...(command === 'prompt' ? { text: request.prompt, ...(request.streamingBehavior ? { streamingBehavior: request.streamingBehavior } : {}) } : {}),
    ...(request.expectedRevision ? { expectedRevision: request.expectedRevision } : {}),
    ...(command === 'cancel' ? { nativeTurnId: request.expectedTurnId } : {}),
    ...(command === 'respond' ? { nativeRequestId: request.nativeRequestId, response: request.response } : {}) }
  const identity = { command, target: target.id, project: request.project, taskId: sessionId, mutationId }
  const failure = message => mutationId ? taskMutationFailure(identity) : Error(message)
  const response = await taskTransportExchange(taskCommand(target.executable, target.host), JSON.stringify(payload) + '\n', signal, timeout, failure, Boolean(target.host), 2 * 1024 * 1024)
  if (response?.version !== 1 || response.requestId !== payload.requestId || typeof response.ok !== 'boolean') throw failure('Invalid agent response correlation')
  if (response.delivery === 'unconfirmed') throw failure('Agent delivery is unconfirmed')
  if (!response.ok) {
    const error = Object.assign(Error('Agent session request refused: ' + (/^[a-z_]{1,80}$/.test(response.errorCode || '') ? response.errorCode : 'gateway_request_failed')), { code: response.errorCode })
    throw error
  }
  const base = { version: 1, requestId: response.requestId, ok: true, endpointKind: 'agent_gateway',
    ...(response.accepted !== undefined ? { accepted: response.accepted, delivery: response.delivery === 'accepted' ? 'ran' : response.delivery === 'starting' ? 'queued' : response.delivery, mutationId } : {}) }
  // Only the gateway can resolve a configured alias on its own filesystem.
  // Keep canonical task identities for history, subscriptions and later control.
  const project = response.resolvedProject ?? request.project
  if (!carriedProject(project, Boolean(target.host))) throw failure('Invalid agent project receipt')
  const alias = project === request.project ? {} : { requestedProject: request.project }
  if (command === 'list') {
    if (!Array.isArray(response.sessions)) throw failure('Invalid agent session list')
    const tasks = []
    for (const session of response.sessions) {
      if (!UUID.test(session?.sessionId ?? '') || !carriedProject(session.cwd, Boolean(target.host))) continue
      if (session.cwd === project) tasks.push({ ...task(session), ...alias })
      else if (isProjectDescendant(session.cwd, project)) {
        tasks.push({ ...task(session), ...(project === request.project ? {} : { requestedRoot: request.project }) })
      }
    }
    const omittedSessions = (response.omittedSessions || 0) + (response.sessions.length - tasks.length)
    return { ...base, tasks, incomplete: omittedSessions > 0, truncated: false, omittedSessions }
  }
  if (command === 'history') {
    const position = response.position, after = request.position ?? 0
    if (response.sessionId !== sessionId || !Array.isArray(response.events)
      || !Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(after) || after < 0) throw failure('Invalid agent history receipt')
    return { ...base, task: { taskId: sessionId, project, ...alias },
      history: { events: position > after ? [{ position, events: response.events }] : [], entries: [], boundary: position, continuation: null, truncated: response.truncated === true } }
  }
  const session = response.session
  if (session?.sessionId !== sessionId || session.cwd !== project || (command === 'start' && session.agent !== payload.agent)
    || (mutationId && response.accepted !== true)) throw failure('Invalid agent session receipt')
  return { ...base, task: { ...task(session), ...alias }, ...(response.delivery === 'starting' ? { pending: true } : {}) }
}
