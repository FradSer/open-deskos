import { AudioLimitError } from './errors.mjs'
import { randomUUID } from 'node:crypto'
import { rideEstimateReply } from './didi/preview.mjs'
import { isScheduledRideProposal } from './recommendations/index.mjs'

const replyPersistenceFailure = 'Reply status could not be saved. Check its delivery receipt before sending again.'
const rideRouteKey = value => typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/g, '').toLowerCase() : ''

function replyAcknowledgement(outcome, id) {
  if(outcome?.id===id && ['queued','failed'].includes(outcome.status) && outcome.receipt===undefined)return '这条指令未发送到原会话。'
  if(outcome?.id===id && outcome.status==='delivered' && outcome.receipt?.accepted===true) {
    if(outcome.receipt.delivery==='queued')return '指令已进入原会话队列，尚不代表任务完成。'
    if(outcome.receipt.delivery==='ran')return '原会话已受理指令并开始本轮处理，尚不代表任务完成。'
  }
  return '暂不能确认原会话是否收到指令。'
}

function boundedText(text, limit, label) {
  const notice = `\n\n[${label} truncated]`
  return text.length <= limit ? text : text.slice(0, limit - notice.length) + notice
}


/** @typedef {{stop: () => Promise<string>, cleanup: () => Promise<void>, done: Promise<void>}} Recording */
/** @typedef {{text: string, ui?: object}} ReplyPresentation */
/** @typedef {(reply: {transcript: string, message: string}) => boolean} ReplyMatcher */
/** @typedef {{id: string, label: string, text: string, context?: string, rideRoute?: string, expiresAt?: number, matchesReply?: ReplyMatcher, perform?: () => Promise<{message: string, presentation: ReplyPresentation}>}} ReplyAction */
/** @typedef {{record: (onLevel: (level: number) => void) => Promise<Recording>, transcribe: (path: string, signal: AbortSignal) => Promise<string>, stopTurn?: (ownerTurnId: string) => boolean, prompt: (text: string, onResponseSnapshot: (snapshot: string) => void, reply?: import('./session-replies.mjs').BoundSessionReply, owner?: import('./session-replies.mjs').OwnerTurn) => Promise<string | void>, projectReply?: (answer: string, signal: AbortSignal) => Promise<ReplyPresentation>, getAgentTasks?: () => { botCommand: (command: object) => object } | undefined, getReplyActions?: () => ReplyAction[], findReplyId?: (matches: ReplyMatcher) => string | undefined, failureMessage?: string, getJudgmentStatus?: () => {status: string, provider: string, model?: string} | undefined, checkJev?: (signal: AbortSignal) => Promise<{status: string, reason?: string}>}} Dependencies */

export class PersonalAgentService {
  /** @param {Dependencies} dependencies */
  constructor(dependencies) {
    this.dependencies = dependencies
    this.status = { proposalCapabilities: { read: false, respond: false, acknowledge: false }, replyInput: true, textInput: true, v: 1, type: 'status', state: 'idle', message: '', transcript: '', level: 0 }
    this.listeners = new Set()
    this.closed = false
    this.terminated = false
    this.suspending = undefined
    this.starting = false
    this.controller = new AbortController()
    /** @type {Recording | undefined} */
    this.recording = undefined
    this.captureId = 0
    this.closing = undefined
    this.pending = Promise.resolve()
    this.cancelStreaming = () => {}
    /** @type {{id: string, stopped: boolean} | undefined} */
    this.generation = undefined
    /** @type {{ proposals: any[], proposalPopup: boolean, proposalHiddenCount?: number, proposalError?: string, proposalPartialFailure?: true }} */
    this.proposalFrame = { proposals: [], proposalPopup: false }
    this.replyRideRoutes = new Set()
    /** @type {{ownerTurnId?: string, ownerOnly?: boolean, proposalReply?: {id: string, expiresAt?: number, validUntil?: string}, replyTo?: import('./session-replies.mjs').ReplyTo, threadId?: string}} */
    this.replyFrame = {}
    this.watch = undefined
    this.configurationHeld = false
    this.watchBusy = false
    this.home = undefined
    this.briefing = { state: 'unavailable', items: [], generatedAt: 0, omittedSources: 0 }
    this.pendingNotifications = []
    this.agentFrame = { state: 'unavailable', tasks: [] }
    if (dependencies.checkJev) {
      this.jev = { status: 'checking' }
      this.publishJev(this.jev)
      // One startup check. Only explicit owner login can refresh it; subscriptions and resume cannot.
      const signal = this.controller.signal
      this.jevCheck = Promise.resolve().then(() => {
        signal.throwIfAborted()
        return dependencies.checkJev(signal)
      }).then(jev => {
        if (!this.closed && !signal.aborted) this.publishJev(jev)
      }).catch(() => {
        if (!this.closed && !signal.aborted) this.publishJev({ status: 'unavailable' })
      })
    }
  }

  async refreshJevAuthentication() {
    // Only explicit owner login calls this. Drain startup so it cannot overwrite fresh health.
    await this.jevCheck
    if (this.closed || this.controller.signal.aborted || !this.dependencies.checkJev) throw Error('Jev check unavailable')
    const signal = this.controller.signal
    this.publishJev({status:'checking'})
    const health = await this.dependencies.checkJev(signal)
    signal.throwIfAborted()
    if (this.closed) throw Error('Jev check unavailable')
    this.publishJev(health)
    return health
  }

  publishJev(jev) {
    this.jev = jev
    this.status = { ...this.status, jev }
    for (const listener of this.listeners) listener(this.status)
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  setConfigurationHeld(held) {
    this.configurationHeld = held
    this.syncWatch()
  }

  // One writer computes ownership after listeners run. A listener can accept
  // the next turn while the previous turn publishes its final status.
  syncWatch() {
    const busy = this.configurationHeld || this.starting || !['idle', 'error'].includes(this.status.state)
    if (!this.watch || this.watchBusy === busy) return
    this.watchBusy = busy
    this.watch.setBusy?.(busy)
  }

  attachWatch(watch) {
    this.watch = watch
    this.watchBusy = watch?.busy === true
    this.syncWatch()
    this.status = { ...this.status, proposalCapabilities: { read: Boolean(watch), respond: Boolean(watch), acknowledge: Boolean(watch) } }
    for (const listener of this.listeners) listener(this.status)
  }

  attachHome(home) { this.home = home }

  attachRemoteUpdates(remote) {
    this.remoteUnsubscribe?.()
    this.remote?.setDecisionBusy?.(true)
    this.remote = remote
    this.remoteRefreshQueued = Boolean(remote)
    this.publishRemote(remote?.snapshot() ?? { state: 'disabled', messages: [] })
    this.remoteUnsubscribe = remote?.subscribe?.(() => this.refreshRemote())
    this.refreshRemote()
  }

  refreshRemote() {
    if(this.closed || !this.remote)return
    const remote=this.remote
    void Promise.resolve().then(()=>remote.refreshReplies?.()).catch(()=>{})
    this.remoteRefreshQueued=true
    return this.drainRemote()
  }

  drainRemote() {
    const busy = this.closed || this.starting || !['idle', 'error'].includes(this.status.state)
    this.remote?.setDecisionBusy?.(busy)
    if(busy || !this.remoteRefreshQueued || !this.remote || this.remoteRefreshing)return this.remoteRefreshing
    const remote=this.remote
    this.remoteRefreshQueued=false
    const pending=Promise.resolve().then(()=>remote.drain?.()??remote.poll()).catch(()=>{}).finally(()=>{
      if(this.remoteRefreshing!==pending)return
      this.remoteRefreshing=undefined
      this.drainRemote()
    })
    this.remoteRefreshing=pending
    return pending
  }

  publishRemote(remote) {
    if (this.closed) return
    this.remoteFrame = structuredClone(remote)
    this.home?.invalidate()
    this.status = { ...this.status, ...this.replyFrame, remote: this.remoteFrame }
    for (const listener of this.listeners) listener(this.status)
  }

  botCommand(command) {
    if (this.closed || this.agentFrame.state !== 'live') return { ok: false, reason: 'unavailable' }
    return this.dependencies.getAgentTasks?.()?.botCommand?.(command) ?? { ok: false, reason: 'unavailable' }
  }

  publishAgents(tasks) {
    if (this.closed) return
    // Only invalidate the display. Private conversations never travel in status frames.
    const bots = this.dependencies.getAgentTasks?.()?.botCommand ? { botRevision: randomUUID() } : {}
    const activityChanged = this.agentFrame.state !== 'live' || JSON.stringify(tasks) !== JSON.stringify(this.agentFrame.tasks)
    this.agentFrame = Array.isArray(tasks) ? { state: 'live', tasks: structuredClone(tasks), ...bots } : { state: 'unavailable', tasks: [] }
    if (activityChanged) this.home?.invalidate()
    this.status = { ...this.status, agents: this.agentFrame }
    for (const listener of this.listeners) listener(this.status)
  }

  publishBriefing(briefing) {
    if (this.closed) return
    this.briefing = briefing
    this.status = { ...this.status, briefing }
    for (const listener of this.listeners) listener(this.status)
  }

  servicePush(readingIds) {
    this.home?.invalidate()
    if (readingIds?.includes('odk.app.pi-sessions.completed')) {
      this.refreshRemote()
      readingIds = readingIds.map(id => id === 'odk.app.pi-sessions.completed' ? 'odk.app.pi-sessions' : id)
    }
    if (this.closed || !this.watch) return false
    return this.watch.push(readingIds)
  }

  consumerReady() {
    if (!this.closed) return this.watch?.consumerReady?.()
  }

  visibleProposals() {
    if (!this.replyRideRoutes.size) return this.proposalFrame.proposals
    return this.proposalFrame.proposals.map(proposal => {
      if ((!proposal.rideStartAvailable && !proposal.rideEstimateAvailable) || !isScheduledRideProposal(proposal)) return proposal
      const route = proposal.evidence?.find(row => row.field === 'route' && row.state === 'live')?.value
      return this.replyRideRoutes.has(rideRouteKey(route))
        ? { ...proposal, rideStartAvailable: false, rideEstimateAvailable: false, rideContinued: true }
        : proposal
    })
  }

  propose({ proposals, popup, interaction, recovery, hiddenCount, error, partialFailure }) {
    this.proposalFrame = { proposals, proposalPopup: false, proposalHiddenCount: hiddenCount ?? 0,
      ...(error ? { proposalError: error, ...(partialFailure === true ? { proposalPartialFailure: true } : {}) } : {}) }
    const frame = { ...this.status, ...this.proposalFrame, proposals: this.visibleProposals(), message: boundedText(this.status.message, proposals.length ? 8192 : 16384, 'Response'), proposalPopup: popup, proposalInteraction: interaction === true, proposalRecovery: recovery === true, ...(error ? { proposalError: error } : {}) }
    if (!error) delete frame.proposalError
    if (!this.proposalFrame.proposalPartialFailure) delete frame.proposalPartialFailure
    this.status = { ...frame, proposalPopup: false, proposalInteraction: false, proposalRecovery: false }
    for (const listener of this.listeners) listener(frame)
  }

  async proposalCommand(command) {
    if (!this.watch || this.closed) throw Error('Suggestions unavailable')
    if (command.type === 'proposal_presented') { await this.watch.presented(command.ids); return }
    if (command.type === 'proposal_list') { this.watch.interact(true); return }
    if (this.starting || !['idle', 'error'].includes(this.status.state)) throw Error('Personal Agent turn is in progress')
    if (['ride_start', 'ride_estimate'].includes(command.decision)
        && this.status.proposals?.some(proposal => proposal.id === command.id && proposal.rideContinued)) throw Error('Use the current ride action')
    if (command.decision === 'ride_start') {
      const ownerTurnId = randomUUID()
      const watch = this.watch
      this.replyFrame = { ownerTurnId, ownerOnly: true, proposalReply: { id: command.id } }
      this.setState('thinking', '', '打车')
      this.pending = (async () => {
        try {
          const request = await watch.startRide(command.id, this.controller.signal, true)
          if (this.closed || this.watch !== watch) return
          const response = await this.promptResponse(request, undefined, Object.freeze({ ...this.ownerContext(ownerTurnId, () => {}), readOnly: true }))
          if (this.watch === watch) await this.publishReply(response, undefined)
        } catch {
          if (!this.closed) this.setState('error', '暂时无法开始叫车，请检查当前行程后重试。')
        }
      })()
      await this.pending
      return
    }
    if (command.decision === 'ride_estimate') {
      // The button requests discovery only. Keep route data in the owner view.
      this.replyFrame = { ownerTurnId: randomUUID(), ownerOnly: true, proposalReply: { id: command.id } }
      this.setState('thinking', '', '查看滴滴预估价')
      this.pending = (async () => {
        try {
          const estimate = await this.watch.estimateRide(command.id, this.controller.signal, true)
          if (!this.closed) {
            const { message, expiresAt, validUntil, presentation } = rideEstimateReply(estimate)
            if (presentation) this.replyFrame.proposalReply = { id: command.id, expiresAt, validUntil }
            this.setState('idle', message, this.status.transcript, undefined, presentation)
          }
        } catch (error) {
          if (!this.closed) this.setState('error', Number.isFinite(error?.retryAfterMs)
            ? '滴滴查询频率受限，请一分钟后再试。' : '暂时无法获取滴滴预估价，请重试。')
        }
      })()
      await this.pending
      return
    }
    const selected = command.decision === 'accept' ? this.watch.list?.().find(proposal => proposal.id === command.id) : undefined
    const draftReply = selected?.privateData === true && selected.action?.tool === 'private_source_prepare_reply'
    if (!draftReply) { await this.watch.respond(command.id, command.decision, command.confirmation ?? ''); return }
    if (this.watch.busy) throw Error('Proposal response busy or unavailable')
    // Bind privacy before any source read. This is a local, read-only draft turn,
    // separate from public conversation history and remote session delivery.
    this.replyFrame = { ownerTurnId: randomUUID(), ownerOnly: true }
    this.setState('thinking', '', selected.nextStep || '准备回复')
    const pending = (async () => {
      try {
        // This confirmation owns the turn it just marked as thinking.
        const result = await this.watch.respond(command.id, command.decision, command.confirmation ?? '', true)
        const receipt = result?.execution?.receipt
        if (this.closed || result?.status !== 'completed' || result.execution?.outcome !== 'completed'
          || receipt?.tool !== 'private_source_prepare_reply' || receipt.readOnly !== true || receipt.unsent !== true
          || receipt.presentation !== 'conversation' || typeof result.result !== 'string' || !result.result.trim()) throw Error('Reply draft unavailable')
        this.setState('idle', result.result)
      } catch {
        if (!this.closed) this.setState('error', '回复草稿未生成，请检查当前邮件和建议。')
        throw Error('Reply draft unavailable')
      }
    })()
    // Shutdown drains the operation but contains its rejection. Its command
    // receipt still reports the original refusal to the requesting client.
    this.pending = pending.catch(() => {})
    await pending
  }

  notify(message) {
    if (this.closed) return
    this.pendingNotifications.push({ id: randomUUID(), message: boundedText(message, 4096, 'Ride update') })
    if (!this.starting && ['idle', 'error'].includes(this.status.state)) this.setState(this.status.state, this.status.message, this.status.transcript, this.status.voiceFailure, this.status.replyPresentation)
  }

  replyActions() {
    if (this.closed || this.starting || !['idle','error'].includes(this.status.state)) return []
    try { return this.dependencies.getReplyActions?.() ?? [] } catch { return [] }
  }

  sendReplyAction(id, applications = undefined) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return false
    const action = this.replyActions().find(value => value.id === id)
    if (!action || action.expiresAt !== undefined && action.expiresAt <= Date.now()) return false
    if (typeof action.perform === 'function') {
      if (this.watch?.responding) return false
      this.replyFrame = {ownerTurnId:randomUUID()}
      this.setState('thinking','',action.label)
      this.pending = (async () => {
        try {
          const result = await action.perform()
          if (!this.closed) {
            this.setState('idle',result.message,this.status.transcript,undefined,result.presentation)
            this.watch?.interact()
          }
        } catch {
          console.warn(JSON.stringify({event:'reply_action_failed'}))
          if (!this.closed) this.setState('error','操作结果未确认，请先查看最新状态。')
        }
      })()
      return true
    }
    return this.sendText(action.text, undefined, applications)
  }

  setState(state, message = '', transcript = this.status.transcript, voiceFailure = undefined, replyPresentation = undefined) {
    clearTimeout(this.replyActionTimer)
    const limit = this.proposalFrame.proposals.length ? 8192 : 16384
    const reply = boundedText(message, limit, 'Response')
    const notifications = !this.starting && ['idle', 'error'].includes(state) ? this.pendingNotifications.splice(0) : []
    const judgment = this.dependencies.getJudgmentStatus?.()
    this.status = {
      ...(judgment ? {judgment} : {}), proposalCapabilities: { read: Boolean(this.watch), respond: Boolean(this.watch), acknowledge: Boolean(this.watch) }, ...this.proposalFrame, ...this.replyFrame, ...(this.jev ? { jev: this.jev } : {}), agents: this.agentFrame, ...(this.remoteFrame ? { remote: this.remoteFrame } : {}), ...(this.home || this.status.briefing ? { briefing: this.briefing } : {}), replyInput: true, textInput: true, v: 1, type: 'status', state, level: 0, ...(state === 'recording' ? {cancelInput:true} : {}),
      ...(state === 'thinking' && this.generation && this.generation.id === this.replyFrame.ownerTurnId ? { stopInput: true } : {}),
      message: reply, ...(state === 'error' && ['microphone','timeout','unavailable','protocol','invalid_audio','cleanup'].includes(voiceFailure) ? {voiceFailure} : {}), ...(notifications.length ? { notifications } : {}),
      ...(state === 'idle' && replyPresentation ? { replyPresentation } : {}),
      transcript: boundedText(transcript, 4096, 'Transcript'),
    }
    if (this.dependencies.getReplyActions) {
      const actions = this.replyActions()
      this.status.replyActions = actions.flatMap(({text,perform,rideRoute,matchesReply,...action}) => {
        if (!matchesReply) return [action]
        const currentReply = state === 'idle' && this.status.ownerTurnId && !this.status.ownerOnly && !this.status.replyTo && matchesReply(this.status)
        const targetTurnId = currentReply ? this.status.ownerTurnId : this.dependencies.findReplyId?.(matchesReply)
        return targetTurnId ? [{...action,targetTurnId}] : []
      })
      const showActions = !this.status.replyTo && (!this.status.ownerOnly || this.status.proposalReply)
      this.replyRideRoutes = new Set(showActions ? actions
        .filter(action => action.expiresAt === undefined || action.expiresAt > Date.now())
        .map(action => rideRouteKey(action.rideRoute)).filter(Boolean) : [])
      this.status.proposals = this.visibleProposals()
      const deadline = Math.min(...this.status.replyActions.map(action => action.expiresAt).filter(value => Number.isFinite(value) && value > Date.now()))
      if (Number.isFinite(deadline)) {
        this.replyActionTimer = setTimeout(() => {
          if (!this.closed) this.setState(this.status.state,this.status.message,this.status.transcript,this.status.voiceFailure,this.status.replyPresentation)
        },Math.min(2147483647,deadline-Date.now()+1))
        this.replyActionTimer.unref?.()
      }
    }
    for (const listener of this.listeners) listener(this.status)
    this.syncWatch()
    this.drainRemote()
  }

  // Input can be reserved before the public state leaves idle.
  get inputHeld() {
    return this.closed || this.starting || Boolean(this.watch?.responding)
  }

  async toggle() {
    if (this.inputHeld) return
    if (this.status.state === 'recording') return this.finish()
    if (!['idle', 'error'].includes(this.status.state)) return
    this.starting = true
    this.drainRemote()
    this.syncWatch()
    this.pending = this.start()
    await this.pending
  }

  async start() {
    this.replyFrame={}
    this.status = { ...this.status, message: '', notifications: [], transcript: '' }
    delete this.status.voiceFailure
    try {
      const captureId = ++this.captureId
      this.recording = await this.dependencies.record(level => {
        if (this.closed || captureId !== this.captureId || this.status.state !== 'recording') return
        this.status = { ...this.status, level }
        for (const listener of this.listeners) listener(this.status)
      })
      if (this.closed) { await this.discard(); return }
      this.setState('recording')
      this.observeRecording(this.recording,captureId)
    } catch {
      if (!this.closed) this.setState('error', 'Microphone unavailable', this.status.transcript, 'microphone')
    } finally {
      this.starting = false
      this.drainRemote()
      if (['idle', 'error'].includes(this.status.state) && this.pendingNotifications.length) this.setState(this.status.state, this.status.message, this.status.transcript, this.status.voiceFailure)
      this.syncWatch()
    }
  }

  observeRecording(recording,captureId) {
    void recording.done.then(() => {
      if(this.closed || captureId!==this.captureId || this.recording!==recording)return
      const applications = this.remoteRecording?.applications
      if(this.remoteRecording?.recording===recording)this.remoteRecording=undefined
      return this.finish(applications)
    },() => {
      if(!this.closed && captureId===this.captureId && this.status.state==='recording')this.pending=this.failCapture()
    })
  }

  /** Reserve synchronously before a remote display receives capture permission. */
  reserveRemoteRecording(recording,requestStop,applications = undefined,requestCancel = undefined) {
    if(this.inputHeld || !['idle','error'].includes(this.status.state))return false
    this.replyFrame={}
    this.recording=recording
    this.remoteRecording={recording,requestStop,applications,requestCancel}
    this.setState('recording','','')
    this.observeRecording(recording,++this.captureId)
    return true
  }

  cancelRemoteRecording(recording, reason = 'cancelled') {
    if(this.recording!==recording || this.remoteRecording?.recording!==recording)return Promise.resolve(false)
    const failures = { microphone: 'Microphone unavailable', timeout: 'Recording timed out. Try again.', unavailable: 'Recording connection lost. Try again.', protocol: 'Recording transfer failed. Try again.', invalid_audio: 'Recording audio is invalid. Try again.' }
    if(reason!=='cancelled' && !Object.hasOwn(failures,reason))return Promise.resolve(false)
    return this.cancelCapture(recording, reason, failures[reason] || '')
  }

  cancelRecording() {
    if (this.closed || this.starting || this.status.state !== 'recording' || !this.recording) return Promise.resolve(false)
    if (this.remoteRecording?.requestCancel) return this.remoteRecording.requestCancel()
    return this.cancelCapture(this.recording, 'cancelled')
  }

  cancelCapture(recording, reason, message = '') {
    this.captureId++
    this.remoteRecording=undefined
    this.starting=true
    const cancellation=(async()=>{
      const cleaned=await this.discard()
      if(!cleaned)this.recording=recording
      this.starting=!cleaned
      if(!this.closed)this.setState(cleaned && reason==='cancelled'?'idle':'error',cleaned?message:'Recording cleanup failed',reason==='cancelled'?'':this.status.transcript,cleaned?reason:'cleanup')
      return cleaned
    })()
    this.pending=cancellation.then(()=>{})
    return cancellation
  }

  async failCapture() {
    if (this.status.state !== 'recording' || this.closed) return
    this.setState('transcribing')
    if (await this.releaseCapture() && !this.closed) this.setState('error', 'Microphone unavailable', this.status.transcript, 'microphone')
  }

  async releaseCapture() {
    const recording = this.recording
    if (await this.discard()) return true
    this.recording = recording
    if (!this.closed) {
      this.starting = true
      this.setState('error', 'Recording cleanup failed', this.status.transcript, 'cleanup')
    }
    return false
  }

  finish(applications = undefined) {
    if (this.closed || this.status.state !== 'recording') return this.pending
    if(this.remoteRecording) {
      try{this.remoteRecording.requestStop()}catch{this.pending=this.cancelRemoteRecording(this.recording,'unavailable').then(()=>{})}
      return this.pending
    }
    this.setState('transcribing')
    this.pending = this.submitTurn({ recording: this.recording, applications })
    return this.pending
  }

  /** Submit a typed turn through the same resident session as voice. */
  sendText(text, replyTo = undefined, applications = undefined) {
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > 3000
      || this.inputHeld || !['idle', 'error'].includes(this.status.state)) return false
    let reply
    try { if(replyTo!==undefined) { if(!this.remote) return false;reply=this.remote.beginReply(replyTo,text.trim()) } }catch{return false}
    this.pending = this.submitTurn({ text: text.trim(), reply, applications })
    return true
  }

  stopTurn(ownerTurnId) {
    const current = this.generation
    if (this.closed || !current || current.id !== ownerTurnId || !this.status.stopInput) return false
    this.generation = undefined
    // A child cancellation can publish its own status synchronously.
    this.setState('thinking', this.status.message)
    if (!this.dependencies.stopTurn(ownerTurnId)) return false
    current.stopped = true
    this.cancelStreaming()
    this.setState('thinking', '')
    return true
  }

  ownerContext(id,onBound,applications = undefined) {
    return Object.freeze({id,...(applications ? { applications } : {}),bind:reply=>{
      if(this.replyFrame.ownerOnly===true)throw Error('Private owner turns cannot bind to remote sessions')
      if(this.closed || this.status.state!=='thinking' || this.replyFrame.ownerTurnId!==id || reply.id!==id)throw Error('Owner reply binding is no longer active')
      onBound(reply)
      this.replyFrame={ownerTurnId:id,replyTo:reply.replyTo,threadId:reply.threadId}
    }})
  }

  // One admission, owner identity and terminal receipt for all input sources.
  async submitTurn({ text = undefined, recording = undefined, reply = undefined, applications = undefined }) {
    const selectedReply = Boolean(reply)
    const ownerTurnId = reply?.id ?? randomUUID()
    const generation = { id: ownerTurnId, stopped: false }
    let response = ''
    let failure = ''
    try {
      if (recording) {
        const path = await recording.stop()
        if (this.closed) return
        text = await this.dependencies.transcribe(path, this.controller.signal)
        if (this.closed) return
      }
      this.replyFrame = { ownerTurnId, ...(reply ? { replyTo: reply.replyTo, threadId: reply.threadId } : {}) }
      if (!reply && this.dependencies.stopTurn) this.generation = generation
      this.setState('thinking', '', text)
      const owner = this.ownerContext(ownerTurnId, bound => { reply = bound }, applications)
      response = await this.promptResponse(text, reply, owner)
      if (reply) {
        const outcome = selectedReply ? this.remote?.replyOutcome?.(reply.id) : undefined
        const status = outcome?.status === 'queued' && outcome.receipt === undefined ? 'failed' : 'answered'
        this.remote?.completeReply(reply.id, { status, answer: boundedText(response, 4000, 'Response') })
      }
    } catch (error) {
      if (error instanceof AudioLimitError) failure = `Recording exceeds the ${error.limit.toLocaleString('en-US')}-byte upload limit; record a shorter request`
      else if (reply) failure = 'Reply did not complete. Check its delivery receipt before sending again.'
      else failure = this.dependencies.failureMessage || 'Personal Agent request failed; try again'
      if (reply) {
        try { this.remote?.completeReply(reply.id, { status: 'failed' }) }
        catch { failure = replyPersistenceFailure }
      }
    } finally {
      this.generation = undefined
      if (recording) await this.releaseCapture()
    }
    if (this.closed || this.starting) return
    if (generation.stopped) {
      this.setState('idle', '已停止生成。已发出的操作可能仍会生效。')
      this.watch?.interact()
    } else if (failure) this.setState('error', failure)
    else await this.publishReply(response, reply)
  }

  async publishReply(response, boundReply) {
    if (this.closed) return
    let presentation
    if (response && !boundReply && this.dependencies.projectReply) {
      try { presentation = await this.dependencies.projectReply(response, this.controller.signal) }
      catch { /* Preserve the completed answer if the projection worker fails. */ }
    }
    if (this.closed) return
    this.setState('idle', response, this.status.transcript, undefined, presentation?.ui ? presentation : undefined)
    this.watch?.interact()
  }

  async promptResponse(text, reply = undefined, owner = undefined) {
    let active = true
    let latest = ''
    let published = false
    let timer
    const stop = () => { active = false; clearTimeout(timer); timer = undefined }
    this.cancelStreaming = stop
    const finishGeneration = () => {
      stop()
      if (!owner || this.generation?.id !== owner.id) return
      this.generation = undefined
      if (!this.closed && this.status.stopInput) this.setState('thinking', this.status.message)
    }
    let bound=reply
    let acknowledge=Boolean(reply)
    const clearDraft=()=>{
      clearTimeout(timer);timer=undefined;latest=''
      this.generation = undefined
      if(this.status.message || this.status.stopInput)this.setState('thinking','')
    }
    const currentOwner=owner?Object.freeze({...owner,finishGeneration,requireDeliveryAcknowledgement:()=>{
      if(!active || this.closed || this.status.state!=='thinking' || this.replyFrame.ownerTurnId!==owner.id)throw Error('Owner reply binding is no longer active')
      acknowledge=true;clearDraft()
    },bind:value=>{
      if (owner.readOnly) throw Error('Private owner turns cannot bind to remote sessions')
      if (!active) throw Error('Owner reply binding is no longer active')
      owner.bind(value)
      bound=value
      if(acknowledge || this.generation)clearDraft()
    }}):undefined
    try {
      const response=await this.dependencies.prompt(text, snapshot => {
        if (!active || this.closed || acknowledge) return
        latest = boundedText(snapshot, 16_384, 'Response')
        if (timer || latest === this.status.message) return
        // Durable already coalesces drafts. Let a stoppable turn show its first
        // text on the next tick so a display can cancel outside this callback.
        const first = !published && this.status.stopInput
        timer = setTimeout(() => {
          timer = undefined
          if (!active || this.closed || acknowledge || latest === this.status.message || (first && !latest.trim())) return
          published = true
          this.setState('thinking', latest)
        }, first ? 0 : 100)
      },reply,currentOwner) || ''
      if(!acknowledge || !bound)return response
      if(this.closed || !owner || bound.id!==owner.id || this.replyFrame.ownerTurnId!==owner.id)throw Error('Owner reply binding is no longer active')
      return replyAcknowledgement(this.remote?.replyOutcome?.(owner.id),owner.id)
    } finally {
      finishGeneration()
      this.cancelStreaming = () => {}
    }
  }

  async discard() {
    const recording = this.recording
    this.recording = undefined
    if(this.remoteRecording?.recording===recording)this.remoteRecording=undefined
    try {
      await recording?.cleanup()
      return true
    } catch {
      if (this.closed) this.recording = recording
      return false
    }
  }

  close() {
    clearTimeout(this.replyActionTimer)
    this.terminated = true
    if (!this.closing) {
      const attempt = this.suspending
        ? this.suspending.catch(() => {}).then(() => this.shutdown())
        : this.shutdown()
      this.closing = attempt
      void attempt.catch(() => { if (this.closing === attempt) this.closing = undefined })
    }
    return this.closing
  }

  suspend() {
    if (this.terminated) return this.close()
    if (!this.suspending) {
      const attempt = this.shutdown()
      this.suspending = attempt
      void attempt.catch(() => { if (this.suspending === attempt) this.suspending = undefined })
    }
    return this.suspending
  }

  async resume() {
    await this.suspending
    if (this.terminated || !this.suspending) return
    this.controller = new AbortController()
    this.closed = false
    this.suspending = undefined
  }

  async shutdown() {
    this.remoteUnsubscribe?.()
    this.remoteUnsubscribe=undefined
    this.remoteRefreshQueued=false
    this.remote?.setDecisionBusy?.(true)
    this.remote = undefined
    this.closed = true
    if (this.jev?.status === 'checking') this.jev = { status: 'unavailable' }
    this.agentFrame = { state: 'unavailable', tasks: [] }
    this.captureId++
    this.controller.abort()
    this.cancelStreaming()
    this.setState('idle', '', '')
    if (!await this.discard()) throw Error('Recording cleanup failed')
    await this.pending
    if (this.recording) throw Error('Recording cleanup failed')
    this.starting = false
    this.syncWatch()
  }
}
