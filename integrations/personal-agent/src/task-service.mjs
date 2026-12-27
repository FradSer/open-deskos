import { GenerationRegistry } from './alma/generation-registry.mjs'
import { HostedTurnGuard, reapHostedIdle, waitCancelled } from './alma/hosted-sessions.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { admittedProject, atomicRecord, loadRecords, privateDirectory, RECORD_LIMIT, serializeRecord, validText, validateConfig, within, resumeSessionHeader } from './task-store.mjs'

const TASK_TEXT_LIMIT = 16 * 1024
const INCOMPLETE_RESPONSE = '任务执行未正常完成，请检查本机会话记录'
const HOST_CAP = 4
const DEFAULT_IDLE_MS = 30 * 60 * 1000
/** The Console buffers Attach catch-up until it accepts the Attach, bounded to 2,048 events and
 *  1 MiB, so the host streams at most half of that before refusing with an actionable reason. */
const CATCHUP_MAX_ENTRIES = 1024
const CATCHUP_MAX_BYTES = 512 * 1024
/** Per-session goal preview carried by `list`. */
const LIST_GOAL_BYTES = 1024
/**
 * Ceiling on what all goal previews together may add to one `list` frame, measured in
 * escaped JSON bytes. JSON escaping can cost six bytes per source byte, so bounding the
 * source text (LIST_GOAL_BYTES) is not by itself a wire-size bound. Sessions past the
 * ceiling keep their record and lose only the preview.
 */
const LIST_GOAL_BUDGET = 128 * 1024

/**
 * Goal previews for `list`. Each preview is bounded to LIST_GOAL_BYTES and the set is bounded on
 * its escaped JSON cost, charged BEFORE a preview is emitted, so a preview that would cross
 * LIST_GOAL_BUDGET is dropped and the whole set can never exceed it. Every record survives; only
 * its preview is lost.
 */
export function goalPreviews(records) {
  let budget = LIST_GOAL_BUDGET
  return records.map(({ prompt, response, requestedProject, sessionFile, controlAudit, ...task }) => {
    const goal = boundedText(typeof prompt === 'string' ? prompt : '', LIST_GOAL_BYTES)
    const cost = Buffer.byteLength(JSON.stringify(goal)) - 2
    if (cost > budget) return { ...task, goal: '' }
    budget -= cost
    return { ...task, goal }
  })
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MUTATION_ID_BYTES = 256

/** @param {Task} task */
export function reserveTaskRecord(task) {
  serializeRecord({ ...task, state: 'interrupted', lifecycle: 'interrupted', response: INCOMPLETE_RESPONSE })
}
function boundedResponse(task) {
  let remaining = RECORD_LIMIT - Buffer.byteLength(JSON.stringify({ ...task, response: '' }))
  let response = ''
  for (const character of boundedText(task.response)) {
    const cost = Buffer.byteLength(JSON.stringify(character)) - 2
    if (cost > remaining) break
    response += character
    remaining -= cost
  }
  return response
}
/** @param {string} text @param {number} [limit] */
export function boundedText(text, limit = TASK_TEXT_LIMIT) {
  const bytes = Buffer.from(text)
  if (bytes.length <= limit) return bytes.toString('utf8')
  let end = limit
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString('utf8')
}
/** @typedef {{taskId:string,project:string,prompt:string,state:string,lifecycle?:string,activity?:string,turnOutcome?:string,verification:string,createdAt:string,updatedAt:string,response:string,sessionFile?:string,controlledBy?:{machineName:string,sessionId:string},controlAudit?:Array<{machineName:string,sessionId:string,at:string}>,mutationReceipts?:Array<{command:string,mutationId:string,digest:string}>,currentTurnId?:string,lastTurnId?:string,endedReason?:string}} Task */
/** @typedef {{task:Task,generations:GenerationRegistry,signal:AbortSignal,sessionDir:string,model?:string,onEvent?:(event:object)=>void,resume?:boolean}} TaskInput */

function validConsole(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    validText(value.machineName, 256) && !!value.machineName.trim() &&
    validText(value.sessionId, 256) && !!value.sessionId.trim()
}
function validMutationId(value) {
  return value === undefined || (validText(value, MUTATION_ID_BYTES) && !!value.trim())
}
function canonicalMutation(request) {
  const payload = { command: ['start', 'launch'].includes(request.command) ? 'launch' : request.command, taskId: request.taskId }
  for (const key of ['project', 'prompt', 'streamingBehavior', 'expectedTurnId', 'expectedRevision']) if (request[key] !== undefined) payload[key] = request[key]
  return JSON.stringify(payload)
}
function mutationDigest(payload) {
  return createHash('sha256').update(payload).digest('hex')
}

/** @param {import('./task-store.mjs').TaskConfig & {idleMs?:number}} input
 * @param {{createSession:(input:TaskInput)=>Promise<object>,readHistory?:(sessionFile:string,position?:number,limit?:number)=>object}} adapter */
export async function createTaskService(input, adapter) {
  const config = await validateConfig(input)
  const records = await loadRecords(config.stateDir)
  const idleMs = Number.isSafeInteger(input.idleMs) && input.idleMs >= 0 ? input.idleMs : DEFAULT_IDLE_MS
  const generations = new GenerationRegistry()
  const completionObservers = new Map()
  /** @type {Map<string,{hosted:any,controller:AbortController,guard?:HostedTurnGuard,answer?:Promise<any>,turn?:Promise<void>,draining?:Promise<boolean>,attached?:{connectionId:string,attachmentId?:string,send?:(event:object)=>void,liveAfter?:number},idleTimer?:NodeJS.Timeout,initialization?:Promise<void>,resumePrevious?:Task}>} */
  const live = new Map()
  const initializations = new Set()
  const mutations = new Map()
  const mutationRoot = join(config.stateDir, 'mutations')
  await privateDirectory(mutationRoot)
  for (const task of records.values()) {
    for (const receipt of task.mutationReceipts ?? []) mutations.set(`${task.taskId}:${receipt.command}:${receipt.mutationId}`, {
      taskId: task.taskId, command: receipt.command, mutationId: receipt.mutationId,
      payloadDigest: receipt.digest, status: receipt.status ?? 'completed', ...(receipt.error ? { error: receipt.error } : {}),
    })
    const directory = join(mutationRoot, task.taskId)
    let names = []
    try { names = await readdir(directory) } catch (error) { if (error.code !== 'ENOENT') throw error }
    for (const name of names) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) throw new Error('Mutation receipt store corrupted')
      const receipt = JSON.parse(await readFile(join(directory, name), 'utf8'))
      if (!receipt || receipt.taskId !== task.taskId || !['launch', 'prompt', 'cancel', 'end'].includes(receipt.command) || !validMutationId(receipt.mutationId) || !/^[0-9a-f]{64}$/.test(receipt.payloadDigest) || !['accepted', 'completed', 'failed'].includes(receipt.status)) throw new Error('Mutation receipt store corrupted')
      mutations.set(`${receipt.taskId}:${receipt.command}:${receipt.mutationId}`, receipt)
    }
  }
  // Launch reconciliation is indexed by mutation identity independently of
  // the caller-generated Hosted Pi identity, so conflicting identity reuse is
  // refused rather than starting a replacement session.
  let launchNames = []
  try { launchNames = await readdir(join(mutationRoot, 'launch')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  for (const name of launchNames) {
    if (!/^[0-9a-f]{64}\.json$/.test(name)) throw new Error('Mutation receipt store corrupted')
    const receipt = JSON.parse(await readFile(join(mutationRoot, 'launch', name), 'utf8'))
    if (!receipt || receipt.command !== 'launch' || !validMutationId(receipt.mutationId) || !/^[0-9a-f]{64}$/.test(receipt.payloadDigest) || !['accepted', 'completed', 'failed'].includes(receipt.status) || !UUID.test(receipt.taskId)) throw new Error('Mutation receipt store corrupted')
    mutations.set(`launch:${receipt.mutationId}`, receipt)
  }
  let serial = Promise.resolve()
  let closing = false
  let storageFailure = false
  const save = task => atomicRecord(join(config.stateDir, `${task.taskId}.json`), task)
  const mutationDirectory = receipt => receipt.command === 'launch' ? join(mutationRoot, 'launch') : join(mutationRoot, receipt.taskId)
  const mutationFile = receipt => join(mutationDirectory(receipt), `${createHash('sha256').update(`${receipt.command}\0${receipt.mutationId}`).digest('hex')}.json`)
  const saveMutation = async receipt => {
    await privateDirectory(mutationDirectory(receipt))
    await atomicRecord(mutationFile(receipt), receipt)
  }
  /** @template T @param {() => T} operation */
  const enqueue = operation => {
    const result = serial.then(operation)
    serial = result.then(() => {}, () => {})
    return result
  }
  const taskRevision = task => createHash('sha256').update(JSON.stringify(task)).digest('hex')
  const publicTask = task => ({ ...JSON.parse(JSON.stringify(task)), revision: taskRevision(task) })
  const overlaps = project => [...live.entries()].some(([id, value]) => {
    const task = records.get(id)
    return (value.initialization || value.draining || ['launching', 'live'].includes(task?.lifecycle) && (task.lifecycle === 'launching' || task.activity === 'working' || value.attached)) && (within(task.project, project) || within(project, task.project))
  })
  const liveCount = () => [...live.entries()].filter(([id, entry]) => entry.initialization || entry.draining || records.get(id)?.lifecycle === 'live' || records.get(id)?.lifecycle === 'launching').length

  async function persist(task) {
    task.updatedAt = new Date().toISOString()
    task.response = boundedResponse(task)
    try { await save(task) } catch (error) { storageFailure = true; throw error }
  }

  function clearIdle(entry) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }

  async function park(task, entry, reason) {
    clearIdle(entry)
    await entry.hosted.dispose()
    task.lifecycle = 'ended'
    task.activity = undefined
    task.state = task.turnOutcome === 'cancelled' ? 'cancelled' : task.turnOutcome === 'failed' ? 'failed' : 'finished'
    task.endedReason = reason
    await persist(task)
    live.delete(task.taskId)
  }

  function scheduleIdle(task, entry) {
    clearIdle(entry)
    if (closing || entry.attached || task.lifecycle !== 'live' || task.activity !== 'idle') return
    const timer = setTimeout(() => {
      enqueue(async () => {
        if (closing || entry.idleTimer !== timer || live.get(task.taskId) !== entry) return
        await reapHostedIdle(live, records, Date.now(), idleMs, false, park)
      }).catch(() => { storageFailure = true })
    }, idleMs)
    entry.idleTimer = timer
    timer.unref?.()
  }

  /**
   * Why one session cannot be driven right now, or undefined when it can. A launch in flight is a
   * live durable session whose Durable conversation is still opening, so it is neither drivable nor over:
   * reporting it as ended would be false, and a second prompt before the first turn starts would
   * have to be queued rather than steered.
   */
  function refusalFor(task, entry) {
    if (entry && task.lifecycle === 'live') return undefined
    return task.lifecycle === 'launching' ? 'Hosted Pi 正在启动' : 'Hosted Pi 已结束'
  }

  const resumable = task => !!task.sessionFile && ['idle_expired', 'evicted', 'host_restart'].includes(task.endedReason) && ['ended', 'interrupted'].includes(task.lifecycle)
  async function checkPrompt(request) {
    const task = findTask(request), entry = live.get(task.taskId)
    const restoring = !entry && resumable(task)
    if (!restoring) { const refusal = refusalFor(task, entry); if (refusal) throw Error(refusal) }
    if (request.expectedRevision !== undefined && request.expectedRevision !== taskRevision(task)) throw Error('Task revision 已变化')
    if (!validText(request.prompt, 64 * 1024) || !request.prompt.trim()) throw Error('Hosted Pi prompt 无效')
    if (restoring) {
      if (!request.mutationId) throw Error('恢复原会话需要新的 mutation identity')
      if (await admittedProject(config, task.project) !== task.project) throw Error('原会话项目已变化')
      if (liveCount() >= HOST_CAP || overlaps(task.project)) throw Error('项目或主机任务已满')
      await resumeSessionHeader(task, join(config.stateDir, 'sessions', task.taskId))
    } else if (task.activity === 'working' && entry.controller.signal.aborted) throw Error('Hosted Pi 请求正在取消')
    else if ((task.activity === 'working' || entry.hosted.isStreaming) && !['steer', 'followUp'].includes(request.streamingBehavior)) throw Error('流式提示需要 delivery behavior')
    return restoring
  }

  function publish(task, event) {
    const attached = live.get(task.taskId)?.attached
    if (!attached?.send) return
    if (Number.isSafeInteger(event?.position) && event.position <= (attached.liveAfter ?? 0)) return
    try { attached.send({ version: 1, type: 'event', taskId: task.taskId, ...event }) } catch { /* socket backpressure/closure owns cleanup */ }
  }

  async function finishTurn(task, entry, turnId, result, ending = false) {
    if (task.lifecycle !== 'live' || live.get(task.taskId) !== entry || task.currentTurnId !== turnId) return
    const cancelled = entry.controller.signal.aborted || result?.stopReason === 'aborted'
    task.response = boundedText(result?.text || '')
    if (entry.hosted.sessionFile !== undefined) task.sessionFile = entry.hosted.sessionFile
    task.turnOutcome = cancelled ? 'cancelled' : result?.stopReason === 'stop' ? 'finished' : 'failed'
    task.lastTurnId = task.currentTurnId
    task.currentTurnId = undefined
    if (task.turnOutcome !== 'finished' && !task.response.trim()) task.response = task.turnOutcome === 'cancelled' ? '任务已取消' : INCOMPLETE_RESPONSE
    const expire = ending || idleMs === 0 && !entry.attached
    if (!expire) {
      task.activity = 'idle'
      task.state = 'settled'
    } else {
      task.lifecycle = 'ended'
      task.activity = undefined
      task.state = task.turnOutcome
      task.endedReason = ending ? 'explicit' : 'idle_expired'
      if (ending) task.controlledBy = undefined
    }
    await persist(task)
    if(task.response.trim() && task.lastTurnId)for(const observer of completionObservers.values()) {
      if(!observer.projects.some(project=>within(project,task.project)))continue
      try { observer.send({version:1,type:'completion',requestId:observer.requestId,taskId:task.taskId,project:task.project,lastTurnId:task.lastTurnId,outcome:task.turnOutcome}) } catch { /* Connection cleanup removes the observer. */ }
    }
    publish(task, { type: 'state', state: task.state, lifecycle: task.lifecycle, activity: task.activity, turnOutcome: task.turnOutcome, response: task.response })
    if (ending) return
    entry.turn = entry.answer = undefined
    if (expire) { await entry.hosted.dispose(); live.delete(task.taskId) }
    else scheduleIdle(task, entry)
  }

  async function beginTurn(task, entry, prompt) {
    clearIdle(entry)
    entry.controller = new AbortController()
    task.lifecycle = 'live'
    task.activity = 'working'
    task.state = 'running'
    task.turnOutcome = undefined
    task.currentTurnId = randomUUID()
    task.response = ''
    // Record the same identity that the Harness will use before any provider
    // request or tool call can start.
    await persist(task)
    const turnId = task.currentTurnId
    entry.guard ??= new HostedTurnGuard()
    // End may already own the control queue when the worker settles. Keep its
    // answer separate from the queued write so End can commit it exactly once.
    entry.answer = entry.guard.prompt(entry.hosted, turnId, entry.controller.signal, () => entry.hosted.prompt(prompt, { requestId: turnId }))
      .catch(() => undefined)
    entry.turn = entry.answer.then(result => enqueue(() => finishTurn(task, entry, turnId, result)))
      .catch(() => { storageFailure = true })
  }

  function initialize(task, entry, promptText = task.prompt, resume = false) {
    const work = new Promise(resolve => setImmediate(resolve)).then(() => createHosted(task, entry, promptText, resume)).catch(() => { storageFailure = true })
    entry.initialization = work
    initializations.add(work)
    void work.then(() => {
      initializations.delete(work)
      entry.initialization = undefined
      if (live.get(task.taskId) === entry && !entry.turn && !entry.draining && ['ended', 'interrupted'].includes(task.lifecycle)) live.delete(task.taskId)
    })
  }

  async function createHosted(task, entry, promptText = task.prompt, resume = false) {
    try {
      entry.hosted = await adapter.createSession({
        task: { ...task }, resume, generations,
        signal: entry.controller.signal,
        sessionDir: join(config.stateDir, 'sessions', task.taskId),
        model: config.model,
        onEvent: event => enqueue(() => { if (live.get(task.taskId) === entry) publish(task, event) }),
      })
      if (resume && entry.hosted.sessionFile !== task.sessionFile) throw Error('原会话身份不匹配')
      const admitted = await enqueue(async () => {
        if (closing || task.lifecycle !== 'launching' || live.get(task.taskId) !== entry) return false
        if (entry.hosted.sessionFile !== undefined) task.sessionFile = entry.hosted.sessionFile
        await beginTurn(task, entry, promptText)
        return true
      })
      // The initializer still holds its slot until disposal finishes.
      if (!admitted) {
        const hosted = entry.hosted
        entry.hosted = undefined
        await hosted.dispose()
      }
    } catch {
      try { await entry.hosted?.dispose() } catch {}
      await enqueue(async () => {
        // An explicit end or a host restart during the launch owns the receipt by now, so a session
        // that could not be built must not rewrite a terminal state as failed.
        if (closing || task.lifecycle !== 'launching' || live.get(task.taskId) !== entry) return
        live.delete(task.taskId)
        if (resume) Object.assign(task, entry.resumePrevious)
        else { task.state = 'failed'; task.lifecycle = 'ended'; task.activity = undefined; task.turnOutcome = 'failed'; task.response = '任务执行失败，请检查本机会话记录' }
        await persist(task).catch(() => {})
      })
    }
  }

  async function start(request) {
    if (!UUID.test(request.taskId || '') || !validText(request.prompt, 64 * 1024) || !request.prompt.trim() || !validMutationId(request.mutationId)) throw new Error('任务 ID 或提示无效')
    const existing = records.get(request.taskId)
    if (existing) {
      if ((existing.requestedProject ?? existing.project) !== request.project || existing.prompt !== request.prompt) throw new Error('任务 ID 已用于不同请求')
      return { task: publicTask(existing) }
    }
    const project = await admittedProject(config, request.project)
    if (liveCount() >= HOST_CAP || overlaps(project)) {
      // Abandoned work must never block all further work: reclaim the oldest live session that is
      // idle and attached to no Console before refusing the launch.
      if (liveCount() >= HOST_CAP) await reapHostedIdle(live, records, Date.now(), idleMs, true, park)
      if (liveCount() >= HOST_CAP || overlaps(project)) throw new Error('项目或主机任务已满')
    }
    const now = new Date().toISOString()
    if (request.console !== undefined && !validConsole(request.console)) throw new Error('Console identity 无效')
    /** @type {Task & {requestedProject:string}} */
    const stored = { taskId: request.taskId, project, prompt: request.prompt, state: 'running', lifecycle: 'launching', activity: undefined, verification: 'not_run', createdAt: now, updatedAt: now, response: '', requestedProject: request.project }
    if (request.console) stored.controlAudit = [{ ...request.console, at: now }]
    reserveTaskRecord(stored)
    await save(stored)
    records.set(stored.taskId, stored)
    const entry = { hosted: undefined, controller: new AbortController(), turn: undefined, attached: undefined, idleTimer: undefined }
    live.set(stored.taskId, entry)
    initialize(stored, entry)
    return { task: publicTask(stored) }
  }

  function findTask(request) {
    const task = records.get(request.taskId)
    if (!task || (request.project !== undefined && task.project !== request.project && task.requestedProject !== request.project)) throw new Error('未找到任务')
    return task
  }

  async function prompt(request) {
    const task = findTask(request)
    const entry = live.get(task.taskId)
    if (await checkPrompt(request)) {
      const previous = structuredClone(task)
      task.lifecycle = 'launching'; task.state = 'running'; task.activity = undefined; task.endedReason = undefined; task.controlledBy = undefined
      try { await persist(task) } catch (error) { Object.assign(task, previous); throw error }
      const restored = { hosted: undefined, controller: new AbortController(), resumePrevious: previous }
      live.set(task.taskId, restored)
      initialize(task, restored, request.prompt, true)
      return { task: publicTask(task), accepted: true, resuming: true }
    }
    // Alma's queueLocalSteer handles the generation ending during the row
    // write. The task receipt can still say working while finish is queued.
    // Consult the guard before dispatching, never retry an uncertain send.
    if (entry.guard?.hasInflight || entry.hosted.isStreaming) {
      if (!['steer', 'followUp'].includes(request.streamingBehavior)) throw new Error('流式提示需要 delivery behavior')
      const requestId = request.mutationId ? 'delivery:' + mutationDigest(request.mutationId) : randomUUID()
      await entry.hosted.deliver(request.prompt, request.streamingBehavior, { requestId })
      return { task: publicTask(task), accepted: true }
    }
    if (generations.busy(task.taskId)) throw Error('Hosted Pi 已有活动请求')
    await beginTurn(task, entry, request.prompt)
    return { task: publicTask(task), accepted: true }
  }

  async function cancel(request) {
    const task = findTask(request)
    const entry = live.get(task.taskId)
    if (entry?.resumePrevious && task.lifecycle === 'launching') {
      entry.controller.abort()
      Object.assign(task, entry.resumePrevious)
      await persist(task)
    } else if (entry && task.lifecycle === 'launching') {
      return end(request)
    } else if (entry?.guard?.hasInflight && task.activity === 'working') {
      // The signal reaches only the current guard. Finish retains the slot
      // and project until the underlying prompt actually settles.
      entry.controller.abort()
    }
    return { task: publicTask(task), accepted: true }
  }

  async function end(request) {
    const task = findTask(request)
    // Preserve the last turn outcome while an explicit End disables later restoration.
    if (task.lifecycle === 'ended' || task.lifecycle === 'interrupted') {
      if (resumable(task)) { task.endedReason = 'explicit'; await persist(task) }
      return { task: publicTask(task), accepted: true }
    }
    const entry = live.get(task.taskId)
    const launching = task.lifecycle === 'launching'
    const restoring = launching && !!entry?.resumePrevious
    if (entry) clearIdle(entry)
    if (entry?.turn) {
      if (entry.guard.hasInflight) entry.controller.abort()
      const answer = entry.controller.signal.aborted ? undefined : await entry.answer
      await finishTurn(task, entry, task.currentTurnId, answer, true)
    } else {
      if (launching) entry?.controller.abort()
      if (restoring) Object.assign(task, entry.resumePrevious)
      else if (task.state === 'settled') task.state = task.turnOutcome
      else task.state = task.turnOutcome = 'cancelled'
      task.lifecycle = 'ended'
      task.activity = undefined
      task.endedReason = 'explicit'
      task.controlledBy = undefined
      await persist(task)
      publish(task, { type: 'state', state: task.state, lifecycle: task.lifecycle, activity: task.activity, turnOutcome: task.turnOutcome, response: task.response })
    }
    if (entry) {
      entry.attached = undefined
      // A late initializer disposes its own session. A live worker retains
      // its project and slot while Stop and teardown run outside the queue.
      if (!launching && entry.hosted) {
        entry.draining = Promise.resolve(entry.guard?.stopping)
          .then(() => entry.hosted.dispose())
          .then(() => true, () => false)
        // Disposal can itself release a pending prompt. Wait for both before
        // another worker can reuse this project, even if the Console has left.
        void Promise.all([entry.draining, entry.turn]).then(([disposed]) => {
          if (disposed && live.get(task.taskId) === entry) live.delete(task.taskId)
        })
      }
    }
    return { task: publicTask(task), accepted: true }
  }

  async function attach(request, context) {
    const task = findTask(request)
    const entry = live.get(task.taskId)
    const refusal = refusalFor(task, entry)
    if (refusal) throw new Error(refusal)
    if (!validConsole(request.console) || !context?.connectionId) throw new Error('Console identity 无效')
    const after = request.after ?? request.position
    if (after !== undefined && after !== null && (!Number.isSafeInteger(after) || after < 0)) throw new Error('History position 无效')
    if (request.attachmentId !== undefined && (!validText(request.attachmentId, 256) || !request.attachmentId.trim())) throw new Error('Attachment identity 无效')
    const previous = entry.attached
    const previousControlledBy = task.controlledBy
    const previousAudit = task.controlAudit
    task.controlledBy = request.console
    const audit = task.controlAudit ?? []
    if (!audit.some(item => item.machineName === request.console.machineName && item.sessionId === request.console.sessionId)) audit.push({ ...request.console, at: new Date().toISOString() })
    task.controlAudit = audit.slice(-16)
    try {
      // Persist attribution before granting the new connection authority. A
      // failed receipt leaves the previous Console in control.
      await persist(task)
    } catch (error) {
      task.controlledBy = previousControlledBy
      task.controlAudit = previousAudit
      throw error
    }
    if (previous && previous.connectionId !== context.connectionId) previous.send?.({ version: 1, type: 'replaced', taskId: task.taskId })
    // All Durable events enter this same serial queue. Installing the attachment before
    // sampling the boundary makes the catch-up fence atomic with later publishes.
    entry.attached = { connectionId: context.connectionId, attachmentId: request.attachmentId, send: context.send, liveAfter: Number.MAX_SAFE_INTEGER }
    const boundary = entry.hosted.boundary?.() ?? entry.hosted.history(0, 1).boundary
    entry.attached.liveAfter = boundary
    clearIdle(entry)
    if (after !== undefined && after !== null) {
      let position = after
      let streamedEntries = 0
      let streamedBytes = 0
      while (position < boundary) {
        const page = entry.hosted.history(position, request.limit ?? 100)
        const batches = page.events ?? page.entries ?? []
        for (const batch of batches) {
          const bytes = Buffer.byteLength(JSON.stringify(batch))
          // An unbounded stream would overflow the Console's catch-up buffer and break resume,
          // so refuse with a reason the operator can act on instead of streaming into it.
          if (streamedEntries + 1 > CATCHUP_MAX_ENTRIES || streamedBytes + bytes > CATCHUP_MAX_BYTES) {
            throw new Error('Hosted Pi 历史补偿超出有界预算，请分页读取历史')
          }
          streamedEntries += 1
          streamedBytes += bytes
          context.send({ version: 1, type: 'event', taskId: task.taskId, ...batch })
        }
        const next = page.continuation
        const appliedThrough = batches.length > 0 ? batches.at(-1).position : position
        // A page may contain only non-message physical entries. Null
        // continuation then means the reader scanned through its boundary.
        const candidate = Number.isSafeInteger(next) ? next : Number.isSafeInteger(page.boundary) ? Math.min(page.boundary, boundary) : appliedThrough
        if (!Number.isSafeInteger(candidate) || candidate <= position) break
        position = candidate
      }
      if (position < boundary) throw new Error('Hosted Pi history catch-up incomplete')
    }
    return { task: publicTask(task), attachmentId: request.attachmentId, boundary, history: { events: [], entries: [], boundary, continuation: null }, caughtUp: true }
  }

  async function history(request) {
    const task = findTask(request)
    const position = request.after ?? request.position ?? 0
    const limit = request.limit ?? 64
    if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('History position 无效')
    const entry = live.get(task.taskId)
    // A launch in flight has no Durable session to read yet, and dereferencing one would leak a
    // TypeError the coordinator cannot act on. A session that is already over keeps the durable
    // path below, because its receipt stores the log it wrote.
    if (entry && task.lifecycle === 'launching') throw new Error('Hosted Pi 正在启动')
    const value = entry?.hosted && !entry.draining ? entry.hosted.history(position, limit) : adapter.readHistory?.(task.sessionFile, position, limit) ?? { events: [], entries: [], boundary: 0, continuation: null }
    return { task: publicTask(task), history: value }
  }

  async function launchMutation(request) {
    if (!validMutationId(request.mutationId) || request.mutationId === undefined) return start(request)
    const key = `launch:${request.mutationId}`
    const payloadDigest = mutationDigest(canonicalMutation(request))
    const existing = mutations.get(key)
    if (existing) {
      if (existing.payloadDigest !== payloadDigest) throw new Error('Mutation identity 已用于不同请求')
      if (existing.status === 'failed') throw new Error(existing.error || 'Mutation failed')
      const recorded = records.get(existing.taskId)
      if (!recorded) {
        return {
          task: { taskId: existing.taskId, project: request.project, state: 'pending', lifecycle: 'launching', verification: 'not_run' },
          accepted: true,
          duplicate: true,
          pending: true,
        }
      }
      return { task: publicTask(recorded), accepted: true, duplicate: true, pending: existing.status === 'accepted' }
    }
    const receipt = { taskId: request.taskId, command: 'launch', mutationId: request.mutationId, payloadDigest, status: 'accepted' }
    await saveMutation(receipt)
    mutations.set(key, receipt)
    try {
      const result = await start(request)
      receipt.status = 'completed'
      await saveMutation(receipt)
      mutations.set(key, receipt)
      return result
    } catch (error) {
      receipt.status = 'failed'
      receipt.error = error instanceof Error ? error.message : 'Mutation failed'
      await saveMutation(receipt).catch(() => {})
      mutations.set(key, receipt)
      throw error
    }
  }

  async function mutation(request, operation) {
    if (!validMutationId(request.mutationId)) throw new Error('Mutation identity 无效')
    const key = `${request.taskId}:${request.command}:${request.mutationId}`
    const payloadDigest = mutationDigest(canonicalMutation(request))
    const existing = request.mutationId === undefined ? undefined : mutations.get(key)
    if (existing) {
      if (existing.payloadDigest !== payloadDigest) throw new Error('Mutation identity 已用于不同请求')
      if (existing.status === 'failed') throw new Error(existing.error || 'Mutation failed')
      return { task: publicTask(findTask(request)), accepted: true, duplicate: true, pending: existing.status === 'accepted' }
    }
    const task = findTask(request)
    // Validate the requested transition before writing an accepted receipt.
    if (request.command === 'prompt') {
      await checkPrompt(request)
    } else {
      if (request.expectedTurnId !== undefined && request.expectedTurnId !== task.currentTurnId) throw Error('Turn identity 已变化')
      if (request.expectedRevision !== undefined && request.expectedRevision !== taskRevision(task)) throw Error('Task revision 已变化')
    }
    if (request.mutationId === undefined) return operation()
    const receipt = { taskId: request.taskId, command: request.command, mutationId: request.mutationId, payloadDigest, status: 'accepted' }
    // The receipt is the no-replay boundary: no prompt, abort, or disposal may
    // begin until the accepted mutation identity is durable. Receipts live in
    // separate files so a long session cannot overflow its task record.
    await saveMutation(receipt)
    mutations.set(key, receipt)
    try {
      const result = await operation()
      receipt.status = 'completed'
      await saveMutation(receipt)
      mutations.set(key, receipt)
      return result
    } catch (error) {
      receipt.status = 'failed'
      receipt.error = error instanceof Error ? error.message : 'Mutation failed'
      await saveMutation(receipt).catch(() => {})
      mutations.set(key, receipt)
      throw error
    }
  }

  async function dispatch(request, context) {
    if (closing || storageFailure) throw new Error('任务服务不可用')
    if (!request || request.version !== 1 || typeof request.requestId !== 'string' || !request.requestId || request.requestId.length > 128) throw new Error('任务协议无效')
    if (Buffer.byteLength(JSON.stringify(request)) > 64 * 1024) throw new Error('请求过大')
    if(request.command==='subscribe_completions') {
      if(!context?.connectionId || typeof context.send!=='function' || Object.keys(request).some(key=>!['version','requestId','command','projects'].includes(key)) || !Array.isArray(request.projects) || !request.projects.length || request.projects.length>32 || completionObservers.size>=32)throw Error('Invalid completion subscription')
      const projects=await Promise.all(request.projects.map(project=>admittedProject(config,project)))
      completionObservers.set(context.connectionId,{projects,send:context.send,requestId:request.requestId})
      return {subscription:'completions'}
    }
    if (['start', 'launch'].includes(request.command)) return launchMutation(request)
    if (request.command === 'list') {
      const project = request.project === undefined ? undefined : await admittedProject(config, request.project)
      // A project scope covers its own subtree, so naming a development root lists the sessions
      // under it and naming a project answers for that project and everything below it. Most
      // recently updated first, with the durable identity as the tiebreak, so a position in this
      // answer means the same session on the next read and a spoken reference stays resolvable.
      const all = [...records.values()]
        .filter(task => !project || within(project, task.project))
        .sort((a, b) => {
          if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1
          return a.taskId < b.taskId ? -1 : 1
        })
      const tasks = goalPreviews(all.slice(0, 100))
      return { tasks, truncated: all.length > tasks.length }
    }
    if (request.command === 'status') return { task: publicTask(findTask(request)) }
    if (request.command === 'prompt') return mutation(request, () => prompt(request))
    if (request.command === 'cancel') return mutation(request, () => cancel(request))
    if (request.command === 'end') return mutation(request, () => end(request))
    if (request.command === 'attach') return attach(request, context)
    if (request.command === 'history') return history(request)
    throw new Error('未知任务命令')
  }

  return {
    async handle(request, context = undefined) {
      const base = { version: 1, endpointKind: 'hosted', requestId: typeof request?.requestId === 'string' ? request.requestId : '' }
      const reply = async () => {
        try { return { ...base, ok: true, ...await dispatch(request, context) } }
        catch (error) { return { ...base, ok: false, error: error instanceof Error && !('code' in error) ? error.message : '任务请求失败' } }
      }
      if (request?.command === 'end') {
        const result = await enqueue(reply)
        const draining = result.ok && live.get(request.taskId)?.draining
        if (draining && !await draining) return { ...base, ok: false, error: 'Hosted Pi 会话释放失败' }
        return result
      }
      if (request?.command !== 'prompt' || request.streamingBehavior !== undefined || request.expectedRevision !== undefined) return enqueue(reply)
      const recorded = () => request.mutationId !== undefined && mutations.has(`${request.taskId}:prompt:${request.mutationId}`)
      // Let the stopped turn commit outside this queue. Recheck its exact
      // owner before admission, including End, replacement and later turns.
      const result = await enqueue(() => {
        const entry = live.get(request.taskId)
        if (!entry?.turn || entry.draining || !entry.controller.signal.aborted || recorded()) return reply()
        return { entry, turnId: records.get(request.taskId)?.currentTurnId, drained: waitCancelled(entry.turn) }
      })
      if (!('drained' in result)) return result
      const settled = await result.drained
      return enqueue(() => {
        if (recorded()) return reply()
        const task = records.get(request.taskId)
        if (!settled || live.get(request.taskId) !== result.entry || task?.lastTurnId !== result.turnId
          || task?.turnOutcome !== 'cancelled' || task.activity !== 'idle') {
          return { ...base, ok: false, error: 'Hosted Pi 已结束或请求正在取消' }
        }
        return reply()
      })
    },
    disconnect(connectionId) {
      return enqueue(async () => {
        completionObservers.delete(connectionId)
        for (const [id, entry] of live) {
          if (entry.attached?.connectionId !== connectionId) continue
          entry.attached = undefined
          const task = records.get(id)
          task.controlledBy = undefined
          await persist(task)
          scheduleIdle(task, entry)
        }
      })
    },
    async close() {
      closing = true
      completionObservers.clear()
      await serial
      for (const entry of live.values()) {
        clearIdle(entry)
        if (entry.turn) entry.controller.abort()
      }
      for (const entry of live.values()) if (entry.initialization) entry.controller.abort()
      await Promise.all(initializations)
      await Promise.all([...live.values()].map(entry => entry.turn).filter(Boolean))
      await Promise.all([...live.values()].map(entry => entry.draining ?? entry.hosted?.dispose()))
      live.clear()
      await serial
    },
  }
}
