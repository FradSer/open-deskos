import { sessionThread, validSessionName } from './session-replies.mjs'
import { join } from 'node:path'
import { RemoteConversation } from './remote-conversation.mjs'
import { createHash } from 'node:crypto'
import { loadShellModule } from './plugin-composition.mjs'
import { loadTargets, taskRequest, carriedProject, watchTaskCompletions } from './task-client.mjs'
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const nativePiEvent=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const decisionKind = { approval: 'approval', confirm: 'approval', input: 'input', select: 'input', editor: 'input' }
const decisionIdentity = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value)

// A single native turn can contain failed attempts, tool steps and a retry.
// Only the last event can supply the answer to the matching admission.
function gatewayTurnAnswer(events, turnId, outcome) {
  if (!events?.length) return
  const index = events.findLastIndex(event => event?.kind === 'user' && event.eventId === turnId)
  const admission = events[index]
  if (!admission || admission.queuedFor || !['accepted', 'queued'].includes(admission.delivery)) return
  // Only the gateway can bind additional input to this same native turn.
  if (events.slice(index + 1).some(event => event?.kind === 'user' && (event.delivery !== 'queued' || event.queuedFor !== turnId))) return
  const answer = events.at(-1)
  if (answer?.kind !== 'assistant' || answer.partial || typeof answer.text !== 'string' || !answer.text.trim()) return
  if (outcome === 'finished' && answer.stopReason !== 'stop') return
  return answer
}
/** @param {{env?: NodeJS.ProcessEnv, link?: any, targets?: any[], request?: typeof taskRequest, backfill?: (source: any, options?: {signal?: AbortSignal}) => Promise<any>}} [options]
 * Shared Link reports and separately configured control targets never infer authority from each other. */
export async function createRemoteAgentReader({env=process.env,link,targets,request=taskRequest,backfill}={}) {
  const client=link??loadShellModule('odk-link-client.js').createOdkLinkClient({env})
  const fill=backfill??loadShellModule('pi-session-backfill.js').createPiBackfill({env})
  const configured=targets??await loadTargets(env.ODK_TASK_TARGETS_FILE)
  const gateways = configured.filter(target => target.endpointKind === 'agent_gateway')
  const lifetime=new AbortController()
  const subscriptions=[],subscriptionStates=new Map()
  let inventory=[],unavailable=0,incomplete=0
  let active=lifetime.signal
  const reported=new Map()
  const piProjectTasks=new Map()
  const boundTargets=machine=>configured.filter(target=>target.reportMachines?.includes(machine))
  async function readDecisions(signal = undefined, sessionNames = new Map()) {
    const active = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : []), AbortSignal.timeout(15000)])
    const decisions = new Map()
    for (const target of gateways) for (const root of target.roots.slice(0, 32)) {
      let page
      try { page = await request(target, { command: 'list', project: root, refresh: false }, active, 5000) }
      catch { active.throwIfAborted(); continue }
      if (page.endpointKind !== 'agent_gateway' || !Array.isArray(page.tasks)) continue
      for (const task of page.tasks.slice(0, 64)) {
        if (!uuid(task?.taskId) || !carriedProject(task.project, Boolean(target.host))
          || !(task.requestedProject === root || task.requestedRoot === root || task.project === root
            || task.project.startsWith(root.replace(/\/$/, '') + '/'))) continue
        const threadId = sessionThread({ control: 'configured', target: target.id, project: task.project, sessionId: task.taskId })
        if (validSessionName(task.sessionName)) {
          sessionNames.set(threadId, task.sessionName)
          if (task.agent==='pi' && uuid(task.nativeSessionId)) {
            sessionNames.set(sessionThread({control:'configured',target:target.id,project:task.project,sessionId:task.nativeSessionId}),task.sessionName)
          }
        }
        if (task.lifecycle !== 'live' || !['waiting', 'running'].includes(task.state) || task.capabilities?.respond !== true
          || !decisionIdentity(task.currentTurnId) || !Array.isArray(task.requests)) continue
        const agent = typeof task.agent === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(task.agent) ? task.agent : undefined
        for (const item of task.requests) {
          if (!decisionIdentity(item?.requestId) || !Object.hasOwn(decisionKind, item.kind)) continue
          const id = hash([task.taskId, task.currentTurnId, item.requestId])
          if (decisions.has(id)) continue
          const label = typeof item.label === 'string' ? item.label.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 120) : ''
          decisions.set(id, { id, threadId, sessionId: task.taskId, agent, kind: decisionKind[item.kind], label,
            ...(validSessionName(task.sessionName)?{sessionName:task.sessionName}:{}) })
          if (decisions.size === 32) return [...decisions.values()]
        }
      }
    }
    active.throwIfAborted()
    return [...decisions.values()]
  }
  async function loadInventory() {
    inventory=[];unavailable=0;incomplete=configured.reduce((count,target)=>count+Math.max(0,target.roots.length-32),0);const seen=new Set()
    for(const target of configured)for(const project of target.roots.slice(0,32)) {
      try {
        const reply=await request(target,{command:'list',project},active)
        if(!Array.isArray(reply.tasks))throw Error('Unavailable inventory')
        if(reply.truncated || reply.incomplete || reply.tasks.length>100)incomplete++
        for(const task of reply.tasks.slice(0,100)) {
          if(!task || typeof task.taskId!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(task.taskId) || !carriedProject(task.project,Boolean(target.host)) || task.project.length>4096){incomplete++;continue}
          const key=hash([target.id,task.project,task.taskId])
          if(seen.has(key))continue
          seen.add(key);inventory.push({target,task,key,endpointKind:reply.endpointKind==='agent_gateway'?'agent_gateway':reply.endpointKind==='hosted'?'hosted':'current_session_or_unknown'})
        }
      }catch{unavailable++}
    }
  }
  async function configuredRecord({target,task,key=hash([target.id,task.project,task.taskId]),endpointKind},signal,status) {
    let current=task,available=true,history
    try {
      const reply=status??await request(target,{command:'status',project:task.project,taskId:task.taskId},signal)
      if(!reply.task || reply.task.taskId!==task.taskId || reply.task.project!==task.project || endpointKind==='agent_gateway' && reply.endpointKind!=='agent_gateway')throw Error('Session identity changed')
      current=reply.task
      if(endpointKind==='agent_gateway' && uuid(current.lastTurnId)) {
        const reply=await request(target,{command:'history',project:task.project,taskId:task.taskId},signal)
        if(reply.endpointKind!=='agent_gateway' || !Array.isArray(reply.history?.events))throw Error('Native history unavailable')
        history={events:reply.history.events.flatMap(batch=>Array.isArray(batch.events)?batch.events:[]),truncated:reply.history.truncated===true}
      }
    }catch{available=false}
    let conclusion=available&&typeof current.response==='string'?current.response:''
    let event
    if(endpointKind==='agent_gateway') {
      conclusion=''
      if (!current.currentTurnId) event = gatewayTurnAnswer(history?.events, current.lastTurnId, current.turnOutcome)
      if (event) conclusion = event.text
    }
    const record={key,machine:target.id,sessionId:task.taskId,taskId:task.taskId,target:target.id,project:task.project,
      ...(endpointKind==='agent_gateway' && /^[a-z][a-z0-9-]{0,47}$/.test(current.agent??'')?{agent:current.agent}:{}),
      ...(validSessionName(current.sessionName)?{sessionName:current.sessionName}:{}),
      updatedAt:Number.isFinite(Date.parse(current.updatedAt))?Date.parse(current.updatedAt):0,state:current.state??'unknown',
      currentTurnId:current.currentTurnId??null,lastTurnId:current.lastTurnId??null,...(current.turnOutcome?{turnOutcome:current.turnOutcome}:{}),taskRevision:current.revision??hash(current),endpointKind,control:'configured',conclusion:conclusion.slice(0,2048),
      truncated:conclusion.length>2048,historyTruncated:history?history.truncated:true,execution:'reported_unverified',conclusionOutcome:current.turnOutcome==='finished'?'reported_finished':['failed','cancelled'].includes(current.turnOutcome)?current.turnOutcome:'unknown',availability:available?'live':'unavailable',
      ...(endpointKind==='agent_gateway'?{eventId:event?.eventId??null,conclusionIsLatestAssistant:Boolean(event && event===history?.events.findLast(item=>item?.kind==='assistant')),latestEventIsAssistant:history?.events.at(-1)?.kind==='assistant'}:{})}
    const piEvents=endpointKind==='agent_gateway' && current.agent==='pi' && uuid(current.nativeSessionId)
      ? history?.events.filter(event=>event?.kind==='assistant' && event.stopReason==='stop' && !event.partial && nativePiEvent(event.eventId) && nativePiEvent(event.nativeEventId)) : undefined
    const reportKeys=piEvents?.length ? (target.reportMachines??[]).filter(machine=>boundTargets(machine).length===1).map(machine=>hash([machine,current.nativeSessionId])) : []
    const piHistory=reportKeys.length ? {sourceKey:key,reportKeys,events:piEvents.map(event=>[event.eventId,event.nativeEventId])} : undefined
    return {...record,revision:hash({...record,sessionName:undefined}),...(piHistory?{piHistory}:{}),
      ...(current.agent==='pi'&&uuid(current.nativeSessionId)?{nativeSessionId:current.nativeSessionId}:{})}
  }
  async function matchLegacyPiReport(source,signal) {
    if (source.control!=='report_only' || source.agent && source.agent!=='pi' || !uuid(source.sessionId) || !nativePiEvent(source.eventId)
      || source.key!==hash([source.machine,source.sessionId])) return
    const bindings=boundTargets(source.machine)
    const target=bindings[0]
    if (bindings.length!==1 || target.endpointKind!=='agent_gateway' || !carriedProject(source.project,Boolean(target.host))) return
    try {
      const scope=JSON.stringify([target.id,source.project])
      if (!piProjectTasks.has(scope)) piProjectTasks.set(scope,request(target,{command:'list',project:source.project,refresh:false},signal,5000))
      const page=await piProjectTasks.get(scope)
      if(page.endpointKind!=='agent_gateway' || !Array.isArray(page.tasks))return
      const matches=page.tasks.filter(task=>task.agent==='pi' && task.project===source.project && task.nativeSessionId===source.sessionId && uuid(task.taskId))
      if(matches.length!==1 || !uuid(matches[0].lastTurnId))return
      const record=await configuredRecord({target,task:matches[0],endpointKind:'agent_gateway'},signal)
      if(record.nativeSessionId===source.sessionId && record.piHistory?.reportKeys.includes(source.key)
        && record.piHistory.events.some(([,nativeEventId])=>nativeEventId===source.eventId))return record
    } catch { signal.throwIfAborted() }
  }
  async function reportRecord(source,signal) {
        let fetched=null
        let sessionName=source.sessionName
        let linked
        if(source.gateway===true) {
          const bindings=configured.filter(target=>target.endpointKind==='agent_gateway' && target.reportMachines?.includes(source.machine))
          if(bindings.length===1)try {
            const status=await request(bindings[0],{command:'status',project:source.project,taskId:source.sessionId},signal)
            if(status.endpointKind==='agent_gateway' && status.task?.taskId===source.sessionId && status.task.project===source.project) {
              if(validSessionName(status.task.sessionName)) sessionName=status.task.sessionName
              if(uuid(status.task.lastTurnId)) {
                const record=await configuredRecord({target:bindings[0],task:status.task,endpointKind:'agent_gateway'},signal,status)
                if(record.availability==='live')return {...record,...(validSessionName(sessionName)?{sessionName}:{}),...(record.eventId && record.eventId===source.eventId?{reportKey:source.key}:{})}
              }
            }
            const reply=await request(bindings[0],{command:'history',project:source.project,taskId:source.sessionId},signal)
            if(reply.endpointKind==='agent_gateway' && Array.isArray(reply.history?.events))fetched={events:reply.history.events.flatMap(batch=>Array.isArray(batch.events)?batch.events:[]),truncated:reply.history.truncated===true}
          }catch{ /* A failed history read retains the bounded report without submitting a mutation. */ }
        } else {
          linked=await matchLegacyPiReport(source,signal)
          if(linked?.piHistory.events.some(([eventId,nativeEventId])=>eventId===linked.eventId && nativeEventId===source.eventId))return linked
          if(validSessionName(linked?.sessionName))sessionName=linked.sessionName
          if(!linked)fetched=await fill(source,{signal:signal})
        }
        signal.throwIfAborted()
        const event=fetched ? loadShellModule('pi-conclusions.js').latestAssistantConclusion(fetched.events) : undefined
        // A history read supersedes the cached conclusion, including an unfinished or empty tail.
        const record=fetched ? {
          ...source,
          conclusion:event?.text.slice(0,2048)??'',
          conclusionOutcome:event?.stopReason==='stop'?'reported_finished':'unknown',
          eventId:event?.eventId??null,
          conclusionIsLatestAssistant:Boolean(event),
          latestEventIsAssistant:Boolean(event),
          truncated:event?.truncated===true || (event?.text.length??0)>2048,
          historyTruncated:fetched.truncated===true,
          backend:source.gateway===true?'configured_gateway_tail':'configured_log_tail',
          availability:event?'live':'unavailable',
        } : {...source,backend:'reported_tail',availability:source.conclusion?'live':'unavailable'}
        if(validSessionName(sessionName))record.sessionName=sessionName
        else delete record.sessionName
        record.revision=hash({...record,revision:undefined,updatedAt:undefined,threadId:undefined,sessionName:undefined})
        return linked ? {...record,piHistory:linked.piHistory} : record
  }
  async function readCompletion(hint) {
    const target=gateways.find(target=>target.id===hint.target)
    const {taskId,project,lastTurnId,outcome}=hint
    if(!target || outcome!=='finished' || !uuid(taskId) || !uuid(lastTurnId) || !carriedProject(project,Boolean(target.host)))return
    const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(15000)])
    const status=await request(target,{command:'status',project,taskId},signal)
    if(status.endpointKind!=='agent_gateway' || status.task?.taskId!==taskId || status.task.project!==project
      || status.task.lastTurnId!==lastTurnId || status.task.turnOutcome!==outcome || status.task.currentTurnId)return
    return configuredRecord({target,task:{taskId,project},endpointKind:'agent_gateway'},signal,status)
  }
  async function readPiHistory(source,signal) {
    const target=gateways.find(target=>target.id===source.target)
    const {taskId,project}=source
    if(!target || taskId!==source.sessionId || !uuid(taskId) || !carriedProject(project,Boolean(target.host))
      || source.key!==hash([target.id,project,taskId]))return
    const active=AbortSignal.any([lifetime.signal,signal,AbortSignal.timeout(10000)])
    const record=await configuredRecord({target,task:{taskId,project},endpointKind:'agent_gateway'},active)
    if(record.availability==='live' && record.agent==='pi')return record
  }
  return {readCompletion,readPiHistory,readDecisions: gateways.length ? readDecisions : undefined, thread(source){const matches=boundTargets(source.machine);return sessionThread(source,matches.length===1?matches[0].id:undefined)},subscribe(onCompletion,onUnavailable=(_count)=>{}){
    if(subscriptions.length || lifetime.signal.aborted)return ()=>{}
    for(const target of configured)subscriptions.push(watchTaskCompletions(target,{signal:lifetime.signal,
      onCompletion:hint=>onCompletion(hint && target.endpointKind==='agent_gateway'?{...hint,target:target.id}:undefined),
      onState:state=>{subscriptionStates.set(target.id,state);onUnavailable([...subscriptionStates.values()].filter(value=>value==='unavailable').length)}}))
    return ()=>{for(const subscription of subscriptions)void subscription.close().catch(()=>{})}
  },async close(){lifetime.abort();await Promise.all(subscriptions.map(subscription=>subscription.close()));await client.stop?.()},async replyResult(source,receipt,signal) {
    if(receipt?.accepted!==true || !['ran','queued'].includes(receipt.delivery) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(receipt.mutationId??''))return
    const candidates=configured.filter(target=>target.endpointKind==='agent_gateway' && (source.control==='configured'
      ? target.id===source.target && source.taskId===source.sessionId && source.key===hash([source.target,source.project,source.taskId])
      : target.reportMachines?.includes(source.machine)))
    if(candidates.length!==1)return
    const active=AbortSignal.any([lifetime.signal,...(signal?[signal]:[]),AbortSignal.timeout(10000)])
    const target=candidates[0],status=await request(target,{command:'status',project:source.project,taskId:source.sessionId},active)
    const task=status.task
    if(status.endpointKind!=='agent_gateway' || !task || task.taskId!==source.sessionId || task.project!==source.project
      || !['settled','finished','ended'].includes(task.state) || task.currentTurnId || task.lastTurnId!==receipt.mutationId || task.turnOutcome!=='finished')return
    const history=await request(target,{command:'history',project:source.project,taskId:source.sessionId},active)
    if(history.endpointKind!=='agent_gateway' || !Array.isArray(history.history?.events))return
    const events=history.history.events.flatMap(batch=>Array.isArray(batch.events)?batch.events:[])
    const answer = gatewayTurnAnswer(events, receipt.mutationId, task.turnOutcome)?.text
    if (!answer) return
    if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(answer))return
    active.throwIfAborted()
    return {sessionId:source.sessionId,mutationId:receipt.mutationId,answer:answer.length>4000?answer.slice(0,3988)+'\n\n（内容已截断）':answer}
  },async followup(source,params,signal,{explicitReply=false,beforeSend=()=>{}}={}) {
    if(!source || source.revision!==params.sourceRevision)throw Error('Remote source revision changed')
    const active=AbortSignal.any([lifetime.signal,...(signal?[signal]:[]),AbortSignal.timeout(30000)])
    let bound=source
    if(explicitReply) {
      if(source.control==='configured' && source.key!==hash([source.target,source.project,source.taskId]))throw Error('Invalid configured source identity')
      const matches=[]
      const candidates=configured.filter(target=>source.control==='configured'?target.id===source.target:target.reportMachines?.includes(source.machine))
      if(!candidates.length)throw Error('Reporting machine has no configured control binding')
      for(const target of candidates) {
        const page=await request(target,{command:'list',project:source.project},active)
        if(target.endpointKind==='current_session' && page.endpointKind!==undefined && page.endpointKind!=='current_session')throw Error('Configured native endpoint conflicts with the protocol')
        if(!Array.isArray(page.tasks) || page.endpointKind!=='agent_gateway' && (page.incomplete || page.truncated) || page.tasks.length>100)throw Error('Incomplete reply inventory; clarify before sending')
        for(const task of page.tasks)if(task?.taskId===source.sessionId && task.project===source.project)matches.push({target,task,nativeEndpoint:page.endpointKind==='current_session' || target.endpointKind==='current_session',endpointKind:page.endpointKind==='agent_gateway'?'agent_gateway':page.endpointKind==='hosted'?'hosted':'current_session_or_unknown'})
      }
      if(matches.length!==1)throw Error('Reply session is absent or ambiguous; no prompt sent')
      const match=matches[0]
      bound={...source,target:match.target.id,taskId:match.task.taskId,taskRevision:match.task.revision??hash(match.task),endpointKind:match.endpointKind,nativeEndpoint:match.nativeEndpoint}
    } else if(source.control!=='configured' || source.key!==hash([source.target,source.project,source.taskId]))throw Error('Remote source is stale or report-only')
    const target=configured.find(target=>target.id===bound.target)
    if(!target)throw Error('Remote control target is unavailable')
    const status=await request(target,{command:'status',project:source.project,taskId:bound.taskId},active)
    if(bound.nativeEndpoint && status.endpointKind!==undefined && status.endpointKind!=='current_session')throw Error('Native endpoint conflicts with the status protocol')
    const fresh=status.task
    // Explicit replies use list only for identity; Hosted status supplies the admission CAS.
    const requiresSnapshotRevision=!explicitReply || !bound.nativeEndpoint && !['hosted','agent_gateway'].includes(bound.endpointKind)
    if(!fresh || fresh.taskId!==bound.taskId || fresh.project!==source.project || requiresSnapshotRevision && (fresh.revision??hash(fresh))!==bound.taskRevision)throw Error('Remote task revision changed; read and clarify before sending')
    if(explicitReply) {
      if(bound.endpointKind==='agent_gateway') {
        if(!fresh.capabilities?.reply && !fresh.capabilities?.resume)throw Error('Original native session is read-only or busy; no prompt sent')
        if(typeof fresh.revision!=='string' || !/^[a-f0-9]{64}$/.test(fresh.revision))throw Error('Native session revision unavailable')
        beforeSend()
        return request(target,{command:fresh.capabilities.reply?'prompt':'resume',project:source.project,taskId:bound.taskId,prompt:params.prompt,expectedRevision:fresh.revision,
          ...(params.streamingBehavior?{streamingBehavior:params.streamingBehavior}:{})},active)
      }
      const live=fresh.lifecycle==='live' && ['settled','running','finished','failed','cancelled'].includes(fresh.state)
      const restorable=bound.endpointKind==='hosted' && ['finished','failed','cancelled','interrupted'].includes(fresh.state) && ['ended','interrupted'].includes(fresh.lifecycle) && ['idle_expired','evicted','host_restart'].includes(fresh.endedReason) && typeof fresh.sessionFile==='string'
      if(!live && !restorable)throw Error('Original session is not live or safely recoverable; no prompt sent')
    }
    const requiresKnownDelivery=!explicitReply || !bound.nativeEndpoint
    if(requiresKnownDelivery && fresh.deliveries?.some(delivery=>delivery.state==='unknown' || delivery.status==='unknown' || delivery.admission==='unknown'))throw Error('Earlier delivery is unknown; reconcile without replay')
    if(explicitReply && bound.endpointKind==='hosted') {
      if(typeof fresh.revision!=='string' || !/^[a-f0-9]{64}$/.test(fresh.revision))throw Error('Remote task revision unavailable; read and clarify before sending')
      bound={...bound,taskRevision:fresh.revision}
    }
    beforeSend()
    return request(target,{command:'prompt',project:source.project,taskId:bound.taskId,prompt:params.prompt,
      ...(params.streamingBehavior?{streamingBehavior:params.streamingBehavior}:{}),
      ...(bound.endpointKind==='hosted'?{expectedRevision:bound.taskRevision}:{})},active)
  },async read(cursor=null) {
    active=AbortSignal.any([lifetime.signal,AbortSignal.timeout(30000)])
    active.throwIfAborted()
    if(cursor!==null && typeof cursor!=='string')return {ok:false,reason:'cursor_expired'}
    if(cursor===null){reported.clear();piProjectTasks.clear()}
    if(cursor===null || cursor.startsWith('report:')) {
      const page=await client.conclusions({cursor:cursor?.slice(7)??null,limit:4,signal:active})
      if(!page.ok && page.reason==='cursor_expired')return page
      const records=[]
      for(const source of page.records??[]) {
        const record=await reportRecord(source,active)
        if(record.control==='configured') {
          if(reported.get(record.key)===record.lastTurnId)continue
          reported.set(record.key,record.lastTurnId)
        }
        records.push(record)
      }
      return {ok:true,records,total:page.total??0,omitted:page.omitted??0,nextCursor:page.nextCursor?`report:${page.nextCursor}`:'hosted:0',unavailableSources:page.ok?0:1}
    }
    if(!/^hosted:\d+$/.test(cursor))return {ok:false,reason:'cursor_expired'}
    const offset=Number(cursor.slice(7));if(offset===0)await loadInventory()
    if(offset>inventory.length)return {ok:false,reason:'cursor_expired'}
    const records=[]
    const page=inventory.slice(offset,offset+4)
    for(const source of page) {
      const record=await configuredRecord(source,active)
      if(record.endpointKind==='agent_gateway' && reported.has(record.key) && reported.get(record.key)===record.lastTurnId)continue
      records.push(record)
    }
    active.throwIfAborted()
    const next=offset+page.length
    return {ok:true,records,total:inventory.length,omitted:Math.max(0,inventory.length-next)+incomplete,nextCursor:next<inventory.length?`hosted:${next}`:null,unavailableSources:unavailable}
  }}
}

// Stored tool and integration identifiers remain valid during the migration.
export const createRemotePiReader = createRemoteAgentReader

/** Acquire remote resources only after an Agent exists, and unwind every failed startup. */
export async function attachRemoteConversation({agent,env,stateDir,publish=(_frame)=>{},createReader=createRemotePiReader}) {
  if(!agent.remoteEnabled)return undefined
  let reader
  try {
    reader=await createReader({env})
    const remote=new RemoteConversation({file:join(stateDir,'personal-agent','remote-conversation.json'),read:cursor=>reader.read(cursor),synthesize:input=>agent.summarizeRemote(input),nameTasks:agent.nameRemoteTasks?input=>agent.nameRemoteTasks(input):undefined,
      readCompletion:reader.readCompletion,
      readPiHistory:reader.readPiHistory,
      readDecisions:reader.readDecisions,
      readReplyResult:reader.replyResult?(source,receipt,signal)=>reader.replyResult(source,receipt,signal):undefined,
      onReplyDiagnostic:event=>console.warn(JSON.stringify({event:'remote_reply_result',...event})),
      onSynthesisDiagnostic:event=>console.warn(JSON.stringify({event:'remote_synthesis',...event})),
      projectPresentation:agent.projectReply?(original,context)=>agent.projectReply(original,context?.signal,{reviewedRemote:true,taskName:context?.taskName,nativeSource:context?.nativeSource}):undefined,
      onPresentationDiagnostic:event=>console.info(JSON.stringify({event:'remote_openui_projection',...event})),
      publish,thread:source=>reader.thread?.(source)??sessionThread(source)})
    const ownerAttempts=new WeakSet()
    agent.attachRemoteContext(()=>remote.context(),(offset,limit,sourceKey)=>sourceKey?remote.reference(sourceKey):remote.snapshot(offset,limit,{includePresentation:false}),
      async (params,signal,reply,owner)=>{
        if(!reply) {
          if(!owner || typeof owner!=='object' || typeof owner.text!=='string' || !owner.text.trim())throw Error('A current owner instruction is required')
          if(ownerAttempts.has(owner))throw Error('Owner follow-up already attempted in this turn; do not replay')
          const reference=remote.reference(params.sourceKey)
          if(!reference.source || reference.source.revision!==params.sourceRevision)throw Error('Remote source revision changed')
          ownerAttempts.add(owner)
          reply=remote.beginReply({messageId:reference.messageId,sourceKey:reference.source.key,sourceRevision:reference.source.revision},owner.text,{...(owner.id?{id:owner.id}:{}),onBound:bound=>owner.bind?.(bound)})
          params={...params,prompt:owner.text}
        }
        return remote.dispatchReply(reply,beforeSend=>reader.followup(reply.source,params,signal,{explicitReply:true,beforeSend}))
      })
    remote.subscribe=onCompletion=>reader.subscribe?.(hint=>{
      if(hint)void remote.receiveCompletion(hint)
      onCompletion()
    },count=>remote.subscriptionState(count))
    const close=agent.close
    agent.close=async()=>{const pending=remote.close();try{await close()}finally{await reader.close();await pending}}
    return remote
  } catch(error) {
    const cleanup=await Promise.allSettled([Promise.resolve().then(()=>reader?.close()),Promise.resolve().then(()=>agent.close())])
    if(cleanup.some(result=>result.status==='rejected')){console.error('Remote startup cleanup failed');process.exitCode=1}
    throw error
  }
}
