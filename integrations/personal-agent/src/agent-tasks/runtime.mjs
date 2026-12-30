import { join, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import lockfile from 'proper-lockfile'
import { ACTIVE, ID, TASK, LEARNING, VERIFICATION, text, object, pendingVerification, now,
  privateDirectory, privateTaskHistory, validateState, validateIdentity, authorOf } from './records.mjs'
import { openBotRegistry } from './registry.mjs'
import { openBotScheduler } from './scheduler.mjs'
import { createBotRooms } from './rooms.mjs'
import { createBotChats } from './bot-chats.mjs'
import { SubagentControl } from '../alma/subagent-control.mjs'
import { validSubagentMaxSteps } from '../alma/subagent-budget.mjs'
import { taskSnapshot } from '../alma/task-output.mjs'
import { ToolPreconditionError } from '../errors.mjs'

export { AGENT_AVATARS } from './records.mjs'

/** @typedef {{prompt: (text: string, onSnapshot?: (value: string) => void) => Promise<string>, abort: () => Promise<unknown>, close: () => void | Promise<unknown>, lastTaskResult?: {verification: {status: string, summary: string, checks?: {scope?: string}[]}, learning: {status: string}}}} Worker */
/** One process owns child lifecycle. Saved identities retain separate homes; temporary children have task-specific homes.
 * @param {{directory: string, createWorker: (spec: {taskId: string, requestId: string, room?: {id: string, history: object[]}, home: string, request: string, role: string, identity: {id: string, name: string, avatar: string, revision: string}|null, direct: boolean, taskPrivacy?: {privateData: boolean}, takeSteers?: () => string[], touchActivity?: () => void, maxSteps?: number, previousAnswer?: {text: string, verification: string}, signal: AbortSignal}) => Promise<Worker>, onUpdate?: (tasks: object[]) => void}} options
 */
export async function openAgentTasks({ directory, createWorker, onUpdate }) {
  if (!isAbsolute(directory) || typeof createWorker !== 'function') throw Error('Invalid agent task runtime configuration')
  privateDirectory(directory)
  let release
  try { release = await lockfile.lock(join(directory, 'owner'), { realpath: false, stale: 30000, retries: 0 }) }
  catch { throw Error('Agent task storage is owned by another runtime or unavailable') }
  let store, scheduler
  try {
    store = openBotRegistry(directory)
    scheduler = await openBotScheduler(join(directory, 'execution'))
  } catch (error) {
    try { store?.close() } finally { await release() }
    throw error
  }
  let state = store.state
  const control = new SubagentControl()
  let closed = false, closing, storageFailed = false
  const copy = value => structuredClone(value)
  const active = () => state.tasks.filter(task => ACTIVE.has(task.state)).map(task => ({ taskId: task.taskId, identity: copy(task.identity), state: task.state, updatedAt: task.updatedAt }))
  const publish = () => { try { onUpdate?.(active()) } catch { /* Observers do not own task execution. */ } }
  function available() { if (closed || storageFailed) throw Error('Agent task runtime is closed or storage is unavailable') }
  function commit(next, save, start = undefined) {
    validateState(next)
    try { save(); state = next }
    catch (error) { storageFailed = true; throw error }
    if (start) launch(start)
    publish()
  }
  function get(taskId) {
    const task = typeof taskId === 'string' && TASK.test(taskId) ? state.tasks.find(task => task.taskId === taskId) : undefined
    if (!task) throw Error('Agent task handle is unavailable')
    return task
  }
  function update(taskId, changes) {
    const next = { ...state, tasks: state.tasks.map(task => task.taskId === taskId ? { ...task, ...changes, updatedAt: now(task.updatedAt) } : task) }
    commit(next, () => store.saveTask(next.tasks.find(item => item.taskId === taskId)))
    return get(taskId)
  }
  function markCancelling(ids) {
    if (!ids.length) return
    const tasks = state.tasks.map(task => ids.includes(task.taskId)
      ? { ...task, state: 'cancelling', updatedAt: now(task.updatedAt) } : task)
    commit({ ...state, tasks }, () => {
      // The signals have already fired. Each marker is best effort. The final
      // result still requires a durable write. Restart treats both states as interrupted.
      for (const task of tasks) {
        if (!ids.includes(task.taskId)) continue
        try { store.saveTask(task) } catch { /* Continue with the other stopped runs. */ }
      }
    })
  }
  function preview(key) {
    const owner = control.get(key)
    return !owner?.signal.aborted ? owner?.draft : undefined
  }
  function launch(task, privateUpdate = undefined, room = undefined) {
    const kind = room ? 'room' : privateUpdate ? 'direct' : 'delegated'
    const key = room ? [task.taskId, task.identity.id].join('/') : task.taskId
    const requestId = [kind, task.taskId, task.turn, ...(room ? [task.identity.id] : [])].join('/')
    const change = privateUpdate ?? (changes => update(task.taskId, changes))
    const owner = control.beginSubagentRun(key, { kind, turn: task.turn, identityId: task.identity?.id, privateUpdate })
    // Only a resume retains the same transcript and its privacy boundary.
    const taskPrivacy = { privateData: task.privateData === true }
    function snapshot(value) {
      if (!privateUpdate || !control.working(owner) || typeof value !== 'string') return
      const draft = Buffer.from(value.slice(0, 4096)).subarray(0, 4096).toString('utf8').replace(/\uFFFD$/, '')
      if (draft === owner.draft || !text(draft, 4096)) return
      owner.draft = draft
      // Shared state carries an invalidation only. The owner reads the draft
      // through the private thread and never writes it to the registry.
      owner.timer ??= setTimeout(() => {
        owner.timer = undefined
        if (control.working(owner)) publish()
      }, 100)
    }
    let response = '', verification = pendingVerification(), learning = 'skipped'
    async function execute(taskSignal) {
      const execution = control.bindExecution(owner, taskSignal)
      const home = room ? join(directory, 'homes', 'rooms', room.id, task.identity.id)
        : join(directory, 'homes', privateUpdate ? 'direct' : task.identity ? 'saved' : 'temporary', task.identity?.id ?? task.taskId)
      privateDirectory(home)
      try {
        owner.worker = await createWorker({ taskId: task.taskId, requestId, home, request: task.request, role: task.role,
          identity: copy(task.identity), direct: kind === 'direct', room, previousAnswer: task.previousAnswer, signal: execution,
          ...(kind === 'delegated' ? {
            taskPrivacy,
            maxSteps: task.maxSteps,
            takeSteers: () => control.applySubagentSteers(owner),
            touchActivity: () => control.touchSubagentActivity(owner),
          } : {}),
        })
        execution.throwIfAborted()
        owner.phase = 'running'
        control.touchSubagentActivity(owner)
        change({ state: 'running' })
        execution.throwIfAborted()
        response = await owner.worker.prompt(task.request, privateUpdate ? snapshot : undefined)
        execution.throwIfAborted()
        if (!text(response, 16384)) return 'failed'
        const result = owner.worker.lastTaskResult
        verification = result && VERIFICATION.includes(result.verification?.status) && text(result.verification.summary, 1024)
          ? { status: result.verification.status, summary: result.verification.summary }
          : { status: 'not_run', summary: 'The child did not run completion verification.' }
        const checks = result?.verification?.checks
        if (kind === 'delegated' && verification.status === 'passed' && checks?.length && checks.every(check => check.scope === 'admission')) {
          verification = pendingVerification()
        }
        const observedLearning = result?.learning?.status ?? 'skipped'
        learning = LEARNING.includes(observedLearning) ? observedLearning : 'needs_review'
        return 'finished'
      } catch {
        return execution.aborted ? 'cancelled' : 'failed'
      } finally {
        control.settlePrompt(owner)
        await owner.worker?.close()
      }
    }
    owner.done = scheduler.schedule(requestId, owner.signal, execute).catch(() => 'failed').then(outcome => {
      clearTimeout(owner.timer)
      if (!control.endSubagentRun(owner)) return
      if (owner.signal.aborted) outcome = 'cancelled'
      try {
        const terminal = outcome === 'finished' ? { state: outcome, response, verification, learning }
          : { state: outcome, response: '', verification: pendingVerification(), learning: 'skipped' }
        change(taskPrivacy.privateData ? { ...terminal, privateData: true } : terminal)
      } catch {
        if (!privateUpdate) state = { ...state, tasks: state.tasks.map(item => item.taskId === task.taskId
          ? { ...item, state: 'interrupted', response: '', verification: pendingVerification(), learning: 'skipped' } : item) }
        publish()
      }
    })
  }
  function admissionError(id, count = 1) {
    if (id && [...control.values()].some(owner => owner.identityId === id)) return 'busy'
    if (control.size + count > 4) return 'capacity'
  }
  function admit(task, resume = false) {
    const reason = admissionError(task.identity?.id)
    if (reason === 'busy') throw Error('Saved agent already has an active task')
    if (reason) throw Error('Agent task concurrency capacity reached')
    const tasks = resume ? state.tasks.map(item => item.taskId === task.taskId ? task : item) : [...state.tasks, task]
    commit({ ...state, tasks }, () => store.saveTask(task), task)
    return taskSnapshot(task)
  }
  const routes = { store, registry: () => state, admissionError, launch, publish, preview }
  const rooms = createBotRooms({ ...routes, stop: (key, turn) => {
    const owner = control.get(key)
    return owner?.kind === 'room' && owner.turn === turn && control.stopSubagent(owner)
  } })
  const chats = createBotChats({ ...routes,
    saveIdentity: value => runtime.saveIdentity(value),
    stop(taskId) {
      const owner = control.get(taskId)
      if (!owner?.privateUpdate) return runtime.cancel(taskId)
      if (control.stopSubagent(owner)) owner.privateUpdate({ state: 'cancelling' })
    },
  })
  const runtime = {
    get busy() { return control.size > 0 },
    botCommand(command) {
      if (closed || storageFailed) return { ok: false, reason: 'unavailable' }
      try {
        if (command?.action?.startsWith?.('room_')) return rooms.commandForOwner(command)
        if (command?.action === 'cancel' && control.get(command.taskId)?.phase === 'settled') return { ok: false, reason: 'stale' }
        const result = chats.commandForOwner(command)
        if (command?.action === 'list' && result.ok) return { ...result, rooms: rooms.list() }
        return result
      } catch { return { ok: false, reason: 'unavailable' } }
    },
    identities: () => copy(state.identities),
    saveIdentity(value) {
      available()
      const selected = validateIdentity(value)
      const previous = state.identities.find(item => item.id === selected.id)
      if (previous ? value.expectedRevision !== previous.revision : value.expectedRevision !== undefined) throw new ToolPreconditionError('Saved agent revision does not match')
      if (!previous && state.identities.length === 64) throw Error('Saved agent capacity reached')
      const identities = previous ? state.identities.map(item => item.id === previous.id ? selected : item) : [...state.identities, selected]
      commit({ ...state, identities }, () => store.saveIdentity(selected))
      return copy(selected)
    },
    start(value) {
      available()
      if (!object(value, ['request', 'identityId', 'role', 'maxSteps']) || !text(value.request, 8192) || (value.role !== undefined && !text(value.role, 4096))
        || (value.maxSteps !== undefined && !validSubagentMaxSteps(value.maxSteps))
        || (value.identityId !== undefined && (!text(value.identityId, 64) || !ID.test(value.identityId) || value.role !== undefined))) throw Error('Invalid agent task identity, role or request')
      if (state.tasks.length === 128) throw Error('Agent task record capacity reached')
      const saved = value.identityId ? state.identities.find(item => item.id === value.identityId) : undefined
      if (value.identityId && !saved) throw Error('Saved agent identity is unavailable')
      const identity = saved ? authorOf(saved) : null
      const createdAt = chats.admissionTime(identity)
      const task = { taskId: randomUUID(), identity, request: value.request, role: saved?.role ?? value.role ?? '', state: 'starting', response: '', privateData: false,
        ...(value.maxSteps === undefined ? {} : { maxSteps: value.maxSteps }),
        verification: pendingVerification(), learning: 'skipped', createdAt, updatedAt: createdAt, turn: 1 }
      return admit(task)
    },
    input(taskId, request, { mode = 'input', turn = undefined, maxSteps = undefined } = {}) {
      available()
      const task = get(taskId)
      if (!text(request, 8192)) throw Error('Invalid agent task request')
      if (maxSteps !== undefined && (mode === 'steer' || !validSubagentMaxSteps(maxSteps))) throw Error('Invalid subagent step budget')
      if (mode === 'steer') {
        if (task.state !== 'running' || task.turn !== turn) throw Error('Agent task turn is not running')
        return control.sendToSubagent(taskId, turn, request)
      }
      if (mode !== 'input' || turn !== undefined) throw Error('Invalid agent task delivery mode')
      if (ACTIVE.has(task.state) || control.get(taskId)) throw Error('Agent task is already active; cancel or wait for its current turn')
      return admit({ ...task, request, turn: task.turn + 1, state: 'starting', response: '', privateData: privateTaskHistory(task), updatedAt: chats.admissionTime(task.identity),
        ...(maxSteps === undefined ? {} : { maxSteps }),
        verification: pendingVerification(), learning: 'skipped' }, true)
    },
    status(taskId) {
      const task = get(taskId)
      return taskSnapshot({ ...task, ...control.liveSubagentMeta(taskId, task.turn) })
    },
    list: ({ offset = 0, limit = 16 } = {}) => {
      if (!Number.isInteger(offset) || offset < 0 || offset > 128 || !Number.isInteger(limit) || limit < 1 || limit > 32) throw Error('Invalid agent task page')
      return { tasks: copy([...state.tasks].reverse().slice(offset, offset + limit).map(({ request: _request, role: _role, response: _response, privateData: _private, ...metadata }) =>
        ({ ...metadata, ...control.liveSubagentMeta(metadata.taskId, metadata.turn) }))), total: state.tasks.length }
    },
    activity: active,
    workReferences() {
      available()
      return [...state.tasks].sort((a, b) => Number(ACTIVE.has(b.state)) - Number(ACTIVE.has(a.state))
        || b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8).map(task => ({
        kind: 'agent_task', id: task.taskId, name: task.identity?.name ?? 'Temporary task', state: task.state,
        verification: task.verification.status, updatedAt: task.updatedAt,
      }))
    },
    cancel(taskId) {
      available()
      const task = get(taskId)
      if (!ACTIVE.has(task.state) || task.state === 'cancelling') return taskSnapshot(task)
      const owner = control.get(taskId)
      if (owner?.kind === 'delegated' && owner.turn === task.turn && control.stopSubagent(owner)) markCancelling([taskId])
      return taskSnapshot(get(taskId))
    },
    stopThreadSubagents() {
      const stopped = control.stopThreadSubagents()
      markCancelling(stopped)
      return stopped
    },
    async wait(taskId) { get(taskId); await control.get(taskId)?.done; return taskSnapshot(get(taskId)) },
    close() {
      if (!closing) {
        closed = true
        for (const owner of control.values()) control.stopSubagent(owner)
        closing = (async () => {
          try {
            await Promise.allSettled([...control.values()].map(owner => owner.done))
            await scheduler.close()
          } finally { try { store.close() } finally { await release() } }
        })()
      }
      return closing
    },
  }
  return runtime
}
