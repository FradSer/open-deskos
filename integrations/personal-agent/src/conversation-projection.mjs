import { open, rename, unlink, lstat, realpath, mkdir } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { createWindowsPrivatePaths } from './proactive-private-windows.mjs'
import { validateReplyProjection } from './reply-projection.mjs'

const STORE_LIMIT=1024*1024, FRAME_LIMIT=60*1024, DISPLAY_TURN_LIMIT=8
const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
const hash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const terminal=state=>['idle','error','unconfirmed'].includes(state)
const states=['thinking','transcribing','idle','error','unconfirmed']
const text=(value,limit)=>typeof value==='string' && value.length<=limit && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)
const exact=(value,keys)=>value && !Array.isArray(value) && Object.keys(value).every(key=>keys.includes(key))
function validReply(value) { return exact(value,['messageId','sourceKey','sourceRevision']) && hash(value.messageId) && text(value.sourceKey,256) && value.sourceKey.trim() && !/[\x00-\x1f\x7f]/.test(value.sourceKey) && hash(value.sourceRevision) }
function validTurn(value) {
 return exact(value,['id','at','transcript','message','state','replyTo','threadId']) && uuid(value.id)
  && Number.isFinite(value.at) && value.at>=0 && text(value.transcript,4096) && text(value.message,16384)
  && states.includes(value.state) && (value.replyTo===undefined || validReply(value.replyTo)) && (value.threadId===undefined || hash(value.threadId))
}
const bytes=value=>Buffer.byteLength(JSON.stringify(value))
const clone=value=>structuredClone(value)
function withReplyPresentation(turn, presentation) {
 if (turn.state !== 'idle' || turn.replyTo || !presentation?.ui) return turn
 try {
  return {...turn,replyPresentation:clone(validateReplyProjection(presentation,turn.message))}
 } catch { return turn }
}

function withoutReplyPresentation({replyPresentation,...turn}) { return turn }

function clipped(value,limit) {
 if(Buffer.byteLength(JSON.stringify(value))<=limit)return value
 const notice='\n[Display truncated]';let result='',used=2
 const reserve=Buffer.byteLength(JSON.stringify(notice))-2
 for(const character of value) {
  const cost=Buffer.byteLength(JSON.stringify(character))-2
  if(used+cost+reserve>limit)break
  result+=character;used+=cost
 }
 return result+notice
}

/** Public display data only. This store cannot dispatch or restore owner operations. */
export async function createConversationProjection({file}) {
 let data={v:1,revision:0,omittedCount:0,turns:[]},healthy=true,closed=false,dirty=false,pending=Promise.resolve(),running=false,parentIdentity,windowsPrivate
 const parent=typeof file==='string'?dirname(file):''
 const history={path:file,identity:undefined}
 // Older residents reject extra turn fields. Keep their text checkpoint readable on rollback.
 const presentations={path:`${file}.openui`,identity:undefined,contents:'{}',healthy:true}
 function privatePath(operation,path,directory) {
  if(process.platform==='win32') {windowsPrivate??=createWindowsPrivatePaths();windowsPrivate(operation,path,directory)}
 }
 function fileIdentity(info) {
  if(!info.isFile() || info.isSymbolicLink() || info.nlink!==1 || info.size>STORE_LIMIT
   || process.platform!=='win32' && (info.uid!==process.getuid() || info.mode&0o077))throw Error('Unsafe conversation file')
  return {dev:info.dev,ino:info.ino,size:info.size,mtime:info.mtimeMs}
 }
 async function inspect(path) {
  if(await realpath(parent)!==parent)throw Error('Unsafe conversation directory')
  const directory=await lstat(parent)
  if(!directory.isDirectory() || process.platform!=='win32' && (directory.uid!==process.getuid() || directory.mode&0o077))throw Error('Unsafe conversation directory')
  privatePath('Check',parent,true)
  const parentNow={dev:directory.dev,ino:directory.ino}
  if(parentIdentity && JSON.stringify(parentNow)!==JSON.stringify(parentIdentity))throw Error('Conversation directory changed')
  parentIdentity=parentNow
  try {
   const info=await lstat(path)
   privatePath('Check',path,false)
   return fileIdentity(info)
  } catch(error) {if(error.code==='ENOENT')return undefined;throw error}
 }
 async function persist(checkpoint, contents) {
  const {path,identity}=checkpoint
  const current=await inspect(path)
  if(JSON.stringify(current)!==JSON.stringify(identity))throw Error('Conversation file changed')
  const temporary=join(parent,`.conversation-${randomUUID()}.tmp`)
  let handle
  try {
   handle=await open(temporary,'wx',0o600);privatePath('Protect',temporary,false)
   await handle.writeFile(contents);await handle.sync();await handle.close();handle=undefined
   // Recheck immediately before publishing; never replace a newly foreign path.
   if(JSON.stringify(await inspect(path))!==JSON.stringify(identity))throw Error('Conversation file changed')
   await rename(temporary,path);checkpoint.identity=await inspect(path)
   if(process.platform!=='win32') {const directory=await open(parent,'r');try{await directory.sync()}finally{await directory.close()}}
  } finally {await handle?.close().catch(()=>{});await unlink(temporary).catch(()=>{})}
 }
 async function readCheckpoint(checkpoint) {
  const {path}=checkpoint
  const identity=checkpoint.identity=await inspect(path)
  if(!identity)return undefined
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
   if(JSON.stringify(fileIdentity(await handle.stat()))!==JSON.stringify(identity))throw Error('Conversation descriptor changed')
   const buffer=Buffer.alloc(STORE_LIMIT+1);let size=0
   while(size<buffer.length) {const {bytesRead}=await handle.read(buffer,size,buffer.length-size,null);if(!bytesRead)break;size+=bytesRead}
   if(size>STORE_LIMIT || JSON.stringify(fileIdentity(await handle.stat()))!==JSON.stringify(identity) || JSON.stringify(await inspect(path))!==JSON.stringify(identity))throw Error('Conversation file changed')
   return JSON.parse(buffer.subarray(0,size).toString('utf8'))
  } finally {await handle.close()}
 }
 function schedule() {
  dirty=true
  if(running || !healthy)return
  running=true
  pending=Promise.resolve().then(async()=>{
   try {
    while(dirty && healthy) {
     dirty=false
     const snapshot=data
     await persist(history,JSON.stringify({...snapshot,turns:snapshot.turns.map(withoutReplyPresentation)}))
     if(!presentations.healthy)continue
     const contents=JSON.stringify(Object.fromEntries(snapshot.turns.slice(-DISPLAY_TURN_LIMIT)
      .filter(turn=>turn.replyPresentation).map(turn=>[turn.id,turn.replyPresentation])))
     if(contents===presentations.contents)continue
     try {await persist(presentations,contents);presentations.contents=contents}
     catch {presentations.healthy=false}
    }
   }
   catch {healthy=false}
   finally {running=false}
  }).catch(()=>{healthy=false;running=false})
 }
 try {
  if(!isAbsolute(file))throw Error('Conversation path must be absolute')
  try {await mkdir(parent,{mode:0o700});privatePath('Protect',parent,true)}catch(error){if(error.code!=='EEXIST')throw error}
  const stored=await readCheckpoint(history)
  if(stored!==undefined) {
   if(!exact(stored,['v','revision','omittedCount','turns']) || stored.v!==1 || !Number.isSafeInteger(stored.revision) || stored.revision<0
    || !Number.isSafeInteger(stored.omittedCount) || stored.omittedCount<0 || !Array.isArray(stored.turns) || stored.turns.length>128 || stored.turns.some(turn=>!validTurn(turn))
    || new Set(stored.turns.map(turn=>turn.id)).size!==stored.turns.length)throw Error('Invalid conversation checkpoint')
   data=stored
  }
  try {
   const saved=await readCheckpoint(presentations)
   if(saved!==undefined) {
    if(!saved || typeof saved!=='object' || Array.isArray(saved) || Object.keys(saved).some(id=>!uuid(id)))throw Error('Invalid reply presentations')
    presentations.contents=JSON.stringify(saved)
    data={...data,turns:data.turns.map(turn=>withReplyPresentation(turn,saved[turn.id]))}
   }
  } catch {presentations.healthy=false}
  if(stored!==undefined) {
   if(data.turns.some(turn=>!terminal(turn.state))) {
    data={...data,revision:data.revision+1,turns:data.turns.map(turn=>terminal(turn.state)?turn:{...turn,state:'unconfirmed'})};schedule();await pending
   }
  }
 } catch {healthy=false;data={v:1,revision:0,omittedCount:0,turns:[]}}
 return {
  observe(status) {
   try {
    if(closed || status?.ownerOnly===true || status?.v!==1 || status.type!=='status' || !uuid(status.ownerTurnId) || !states.includes(status.state) || status.state==='unconfirmed')return
    if(terminal(status.state) && status.transcript==='' && status.message==='')return
    const previous=data.turns.find(turn=>turn.id===status.ownerTurnId)
    if(previous && terminal(previous.state))return
    let turn={id:status.ownerTurnId,at:previous?.at??Date.now(),transcript:status.transcript,message:status.message,state:status.state,
     ...(status.replyTo!==undefined?{replyTo:clone(status.replyTo)}:{}),...(status.threadId!==undefined?{threadId:status.threadId}:{})}
    if(!validTurn(turn))return
    turn=withReplyPresentation(turn,status.replyPresentation)
    if(JSON.stringify(previous)===JSON.stringify(turn))return
    const next={v:1,revision:data.revision+1,omittedCount:data.omittedCount,turns:previous?data.turns.map(item=>item.id===turn.id?turn:item):[...data.turns,turn]}
    while(next.turns.length>128 || bytes({...next,turns:next.turns.map(withoutReplyPresentation)})>STORE_LIMIT) {next.turns.shift();next.omittedCount++}
    data=next;schedule()
   } catch {}
  },
  findReplyId(matches) {
   return data.turns.findLast(turn => turn.state === 'idle' && !turn.replyTo && matches(turn))?.id
  },
  snapshot() {
   const saved=clone(data.turns.slice(-DISPLAY_TURN_LIMIT))
   const turns=saved.map(turn=>({...withoutReplyPresentation(turn),transcript:clipped(turn.transcript,12000),message:clipped(turn.message,44000)}))
   const frame={v:1,type:'conversation',conversation:{revision:data.revision,turns,omittedCount:data.omittedCount+data.turns.length-turns.length}}
   while(bytes(frame)>FRAME_LIMIT && turns.length>1) {turns.shift();frame.conversation.omittedCount++}
   // Keep the same text history under pressure. Add recent presentations first.
   for(const turn of turns.toReversed()) {
    const presentation=saved.find(item=>item.id===turn.id).replyPresentation
    if(!presentation)continue
    turn.replyPresentation=presentation
    if(bytes(frame)>FRAME_LIMIT)delete turn.replyPresentation
   }
   return frame
  },
  async close() {closed=true;await pending;return healthy},
 }
}
