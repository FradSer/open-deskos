import { createHash } from 'node:crypto'
/** @typedef {{messageId:string, sourceKey:string, sourceRevision:string}} ReplyTo */
/** @typedef {{id:string, replyTo:ReplyTo, threadId:string, text:string, source:{key:string,revision:string,machine:string,project:string,sessionId:string,control:string,target?:string,taskId?:string,taskRevision?:string}}} BoundSessionReply */
/** @typedef {{host:{name:string,platform:string}, request:(command:string, params:object, signal?:AbortSignal)=>Promise<any>}} OriginatingApplications */
/** @typedef {{id:string, bind:(reply:BoundSessionReply)=>void, readOnly?:boolean, requireDeliveryAcknowledgement?:()=>void, finishGeneration?:()=>void, applications?:OriginatingApplications}} OwnerTurn */
const replyStatuses = ['queued','dispatching','delivered','unknown','answered','failed']
export function validReplyTo(value) {
 return value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===3 && Object.keys(value).every(key=>['messageId','sourceKey','sourceRevision'].includes(key))
  && /^[a-f0-9]{64}$/.test(value.messageId) && /^[a-f0-9]{64}$/.test(value.sourceRevision)
  && typeof value.sourceKey==='string' && value.sourceKey.trim().length>0 && value.sourceKey.length<=256 && !/[\x00-\x1f\x7f]/.test(value.sourceKey)
}
const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const bounded=(value,max)=>typeof value==='string' && value.length<=max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
export function validSessionReply(reply) {
 if(!reply || Object.keys(reply).some(key=>!['id','threadId','text','sessionId','replyTo','status','at','answer','receipt'].includes(key))
  || !uuid(reply.id) || !/^[a-f0-9]{64}$/.test(reply.threadId) || !validReplyTo(reply.replyTo)
  || !bounded(reply.text,3000) || !reply.text.trim() || !Number.isFinite(reply.at) || reply.at<0 || !replyStatuses.includes(reply.status)
  || (!bounded(reply.sessionId,256) || !reply.sessionId.trim())
  || reply.answer!==undefined && !bounded(reply.answer,4000))return false
 const receipt=reply.receipt
 return receipt===undefined || receipt && typeof receipt==='object' && !Array.isArray(receipt) && Object.keys(receipt).every(key=>['accepted','delivery','mutationId'].includes(key))
  && (receipt.accepted===undefined || typeof receipt.accepted==='boolean') && (receipt.delivery===undefined || ['ran','queued','unknown'].includes(receipt.delivery))
  && (receipt.mutationId===undefined || uuid(receipt.mutationId))
}
export function sessionThread(source, target=undefined) {
 const host=target??(source.control==='configured'?source.target:undefined)
 return createHash('sha256').update(JSON.stringify([host?'configured':'reported',host??source.machine,source.project,source.sessionId])).digest('hex')
}
/** Host-owned restrictions apply even through a remembered tool schema.
 * @param {()=>OwnerTurn|undefined} [getOwner] */
export function guardReplyTools(tools,getReply,getOwner=()=>undefined) {
 return tools.map(tool=>({...tool,execute:async(...args)=>{
  if(getOwner()?.readOnly===true && tool.annotations?.readOnlyHint!==true)throw Error('This owner turn is read-only; wait for a later owner selection')
  const reply=getReply()
  if(reply) {
   if(!['remote_pi_updates','remote_pi_followup'].includes(tool.name))throw Error('Reply is bound to its original session; another capability is unavailable')
   if(tool.name==='remote_pi_followup' && typeof reply.text==='string' && args[1]?.prompt!==reply.text)throw Error('Use the exact owner reply text without adding instructions')
   if(tool.name==='remote_pi_followup' && (args[1]?.sourceKey!==reply.source.key || args[1]?.sourceRevision!==reply.source.revision))throw Error('Reply source reference changed')
  }
  return tool.execute(...args)
 }}))
}

export function matchesTaskProject(receipt, project) {
  return typeof project === 'string' && project.length > 0 && (receipt?.task?.project === project
    || (receipt?.endpointKind === 'agent_gateway' && receipt.task?.requestedProject === project))
}

/** A correlated transport receipt proves session admission, never completion.
 * @param {unknown} payload
 * @param {unknown} params
 * @param {'prompt' | 'resume'} [command]
 * @returns {string | undefined}
 */
export function hostedPromptAcknowledgement(payload, params, command = 'prompt') {
  /** @param {unknown} value @returns {Record<string, unknown> | undefined} */
  const object = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
  const receipt = object(payload), request = object(params), task = object(receipt?.task)
  const recovering = command === 'resume' && receipt?.endpointKind === 'agent_gateway'
    && receipt.pending === true && receipt.delivery === 'queued'
  if (!receipt || !request || !task || receipt.ok !== true || receipt.accepted !== true
    || receipt.delivery === 'unknown' || receipt.pending === true && !recovering || !uuid(request.taskId)
    || task.taskId !== request.taskId || !matchesTaskProject(receipt, request.project)) return undefined
  if (command === 'resume') return recovering
    ? typeof request.prompt === 'string' && request.prompt.trim()
      ? '原会话正在恢复，新指令已受理，执行结果仍需确认。' : '原会话正在恢复。'
    : undefined
  return receipt.delivery === 'queued' ? '这条指令已排入原任务，执行结果仍需确认。' : '原任务已受理这条指令，执行结果仍需确认。'
}
export function validSessionName(value) {
  return typeof value === 'string' && value.length <= 160 && value.trim() === value && !/[\x00-\x1f\x7f\u2028\u2029]/.test(value)
}
