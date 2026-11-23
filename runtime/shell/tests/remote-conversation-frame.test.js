const {test}=require('node:test')
const assert=require('node:assert/strict')
const {parseRemoteConversation}=require('../src/remote-conversation-frame')
const frame=()=>({state:'partial',messages:[{id:'a'.repeat(64),text:'A remote Pi reports a result.',verification:'reported_unverified',synthesisVerification:'passed',sources:[{key:'b'.repeat(64),revision:'c'.repeat(64),machine:'synthetic-Mac',sessionId:'synthetic-session',project:'/synthetic/project',control:'report_only',availability:'unavailable'}]}],omitted:8,hasMore:true,heldCount:0,total:1})
test('the complete superseded message reference survives both display hops',()=>{
 const reference={messageId:'d'.repeat(64),sourceKey:'e'.repeat(64),sourceRevision:'f'.repeat(64)}
 const input={...frame(),supersededMessages:[reference,{...reference,sourceRevision:'invalid'}]}
 assert.deepEqual(parseRemoteConversation(parseRemoteConversation(input)).supersededMessages,[reference])
 assert.equal(parseRemoteConversation({...input,supersededMessages:Array(129).fill(reference)}).supersededMessages,undefined)
})
test('a native session name survives the frame separately from the generated label',()=>{
 const input=frame(),source=input.messages[0].sources[0]
 source.taskName='Generated label'
 source.sessionName='A native title that can be longer than the generated label limit'
 const displayed=parseRemoteConversation(parseRemoteConversation(input)).messages[0].sources[0]
 assert.equal(displayed.sessionName,source.sessionName)
 assert.equal(displayed.taskName,source.taskName)
 source.sessionName='bad\nname'
 assert.equal(parseRemoteConversation(input).messages[0].sources[0].sessionName,undefined)
})
test('exact native answers retain their provenance and only a bound reply reference',()=>{
 const input=frame(),item=input.messages[0],id='12345678-1234-4123-8123-123456789abc'
 Object.assign(item,{presentation:'assistant_update',synthesisVerification:'source_exact',text:'原会话继续'})
 Object.assign(item.sources[0],{control:'configured',target:'mac',sessionId:id,taskId:id,availability:'live'})
 const parsed=parseRemoteConversation(input)
 assert.equal(parsed.messages[0]?.text,item.text);assert.equal(parsed.messages[0].synthesisVerification,'source_exact')
 assert.equal(parseRemoteConversation(parsed).messages[0].synthesisVerification,'source_exact')
 for(const mutate of [x=>x.messages[0].sources[0].control='report_only',x=>x.messages[0].sources[0].taskId='other',x=>x.messages[0].sources.push(x.messages[0].sources[0]),x=>delete x.messages[0].presentation]){
  const invalid=structuredClone(input);mutate(invalid);assert.equal(parseRemoteConversation(invalid).state,'unavailable')
 }
})
test('remote frames retain provenance and honest partial state without copying actions',()=>{
 const input=frame();input.messages[0].sources[0].action={tool:'coding_task_prompt'}
 const result=parseRemoteConversation(input)
 assert.equal(result.state,'partial');assert.equal(result.omitted,8);assert.equal(result.messages[0].sources[0].control,'report_only');assert.equal(result.messages[0].sources[0].action,undefined)
 for(const invalid of [{...frame(),state:'complete'},{...frame(),messages:Array(9).fill(frame().messages[0])},{...frame(),messages:[{...frame().messages[0],verification:'passed'}]}])assert.equal(parseRemoteConversation(invalid).state,'unavailable')
})
test('only the fixed assistant update presentation marker crosses the remote frame',()=>{
 const input=frame();input.messages[0].presentation='assistant_update'
 assert.equal(parseRemoteConversation(input).messages[0].presentation,'assistant_update')
 delete input.messages[0].presentation
 assert.equal(Object.hasOwn(parseRemoteConversation(input).messages[0],'presentation'),false)
 for(const presentation of ['assistant','verified',null,{},true]){
  input.messages[0].presentation=presentation
  assert.equal(parseRemoteConversation(input).state,'unavailable')
 }
})
test('assistant update text stays short and nonblank while legacy reports remain compatible',()=>{
 const input=frame();input.messages[0].presentation='assistant_update'
 for(const text of [' '.repeat(10),'x'.repeat(601)]){input.messages[0].text=text;assert.equal(parseRemoteConversation(input).state,'unavailable')}
 input.messages[0].text='x'.repeat(600);assert.equal(parseRemoteConversation(input).messages[0].text.length,600)
 delete input.messages[0].presentation;input.messages[0].text='x'.repeat(4000);assert.equal(parseRemoteConversation(input).messages[0].text.length,4000)
})

test('complete long native text survives repeated parsing with a compatible preview',()=>{
 const input=frame(),item=input.messages[0],id='12345678-1234-4123-8123-123456789abc'
 const original='原始结果。'.repeat(180)
 Object.assign(item,{presentation:'assistant_update',synthesisVerification:'source_exact',text:original.slice(0,599)+'…',sourceText:original})
 Object.assign(item.sources[0],{control:'configured',target:'mac',sessionId:id,taskId:id,availability:'live'})
 item.replyPresentation={text:'',ui:{type:'Suggestion',props:{},children:[{type:'Text',props:{value:original},children:[]}]}}
 const parsed=parseRemoteConversation(parseRemoteConversation(input)).messages[0]
 assert.equal(parsed.sourceText,original);assert.equal(parsed.text,item.text);assert.deepEqual(parsed.replyPresentation,item.replyPresentation)
 for(const modify of [message=>message.synthesisVerification='passed',message=>message.sourceText='!'+original,message=>message.sourceText+='长'.repeat(2048)]){
  const invalid=structuredClone(input);modify(invalid.messages[0]);assert.equal(parseRemoteConversation(invalid).state,'unavailable')
 }
})

test('a reviewed task keeps its read-only card without granting a new action',()=>{
 const input=frame(), item=input.messages[0]
 item.presentation='assistant_update'
 item.replyPresentation={text:'Document updated.',ui:{type:'Suggestion',props:{},children:[
  {type:'Text',props:{value:'Independent check is pending.'},children:[]},
 ]}}
 item.text='Document updated.\nIndependent check is pending.'
 const parsed=()=>parseRemoteConversation(input).messages[0]
 assert.deepEqual(parsed().replyPresentation,item.replyPresentation)
 item.replyPresentation.ui.children[0].type='ApprovedAction'
 assert.equal(parsed().replyPresentation,undefined)
 assert.equal(parsed().text,item.text)
})

test('session threads and durable owner replies retain only bounded references',()=>{
 const input=frame();const threadId='d'.repeat(64)
 input.messages[0].threadId=threadId;input.messages[0].sources[0].threadId=threadId
 input.replies=[{id:'12345678-1234-4123-8123-123456789abc',threadId,text:'继续这个任务',replyTo:{messageId:'a'.repeat(64),sourceKey:'b'.repeat(64),sourceRevision:'c'.repeat(64)},status:'answered',at:1700000000000,answer:'已完成。',receipt:{accepted:true,delivery:'ran',mutationId:'12345678-1234-4123-8123-123456789abd',target:'untrusted'}}]
 const parsed=parseRemoteConversation(input)
 assert.equal(parsed.messages[0].sources[0].threadId,threadId)
 assert.equal(parsed.messages[0].threadId,threadId)
 assert.equal(parsed.replies[0].text,'继续这个任务')
 assert.equal(parsed.replies[0].answer,'已完成。')
 assert.equal(parsed.replies[0].receipt.target,undefined)
 for(const mutate of [value=>value.messages[0].threadId='e'.repeat(64),value=>value.replies[0].threadId='bad',value=>value.replies[0].replyTo.target='mac',value=>value.replies[0].status='verified']) {
  const invalid=structuredClone(input);mutate(invalid);assert.equal(parseRemoteConversation(invalid).state,'unavailable')
 }
})

test('descriptive task names survive projection without granting control',()=>{
 const input=frame(); input.messages[0].sources[0].taskName='Android 客户端连接'
 const source=parseRemoteConversation(input).messages[0].sources[0]
 assert.equal(source.taskName,'Android 客户端连接'); assert.equal(source.control,'report_only')
 for(const taskName of ['', 'x'.repeat(41), 'bad\nname', 42]) {
  input.messages[0].sources[0].taskName=taskName
  assert.equal(parseRemoteConversation(input).state,'unavailable')
 }
 delete input.messages[0].sources[0].taskName
 assert.equal(parseRemoteConversation(input).state,'partial','legacy sources remain readable')
})
