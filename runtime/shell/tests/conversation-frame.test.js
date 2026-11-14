const {test}=require('node:test')
const assert=require('node:assert/strict')
const {parseConversation}=require('../src/conversation-frame')
const id='11111111-1111-4111-8111-111111111111'
const value=()=>({revision:1,turns:[{id,at:100,transcript:'Original owner input',message:'Central answer',state:'idle'}],omittedCount:0})
test('central history projects only bounded display fields without granting authority',()=>{
 const input=value();input.turns[0].secret='not-projected'
 assert.deepEqual(parseConversation(input),value())
 assert.deepEqual(parseConversation({...value(),turns:[{...value().turns[0],state:'unconfirmed'}]}).turns[0].state,'unconfirmed')
 for(const change of [v=>v.revision=-1,v=>v.revision=1.5,v=>v.turns.push(v.turns[0]),v=>v.turns[0].state='completed',v=>v.turns[0].id='bad',v=>v.turns[0].transcript='a'.repeat(4097),v=>v.turns[0].message='a'.repeat(16385),v=>v.omittedCount=-1,v=>v.turns[0].replyTo={},v=>v.turns[0].threadId='bad']) {
  const invalid=value();change(invalid);assert.equal(parseConversation(invalid),null)
 }
 assert.equal(parseConversation({revision:1,turns:Array.from({length:9},(_,i)=>({...value().turns[0],id:id.replace('11111111-',String(i).padStart(8,'0')+'-')}))}),null)
 const huge={revision:1,turns:Array.from({length:8},(_,i)=>({...value().turns[0],id:id.replace('11111111-',String(i).padStart(8,'0')+'-'),message:'界'.repeat(16000)}))}
 assert.equal(parseConversation(huge),null)
})

test('history keeps a completed reply presentation and drops invalid optional detail',()=>{
 const input=value()
 const presentation={text:'A short lead',ui:{type:'Suggestion',props:{},children:[{type:'Text',props:{value:'Saved detail'},children:[]}]}}
 input.turns[0].replyPresentation=presentation
 assert.deepEqual(parseConversation(input).turns[0].replyPresentation,presentation)
 for(const invalid of [{...presentation,ui:{type:'Suggestion',children:'invalid'}},{...presentation,text:'x'.repeat(181)}]){
  input.turns[0].replyPresentation=invalid
  assert.deepEqual(parseConversation(input),value())
 }
 input.turns[0].replyPresentation=presentation
 input.turns[0].state='thinking'
 assert.equal(parseConversation(input).turns[0].replyPresentation,undefined)
 input.turns[0].state='idle'
 input.turns[0].message='请选择地点：T3主航站楼；T3出发3号门。'
 const choices={text:'',ui:{type:'Suggestion',props:{},children:[{type:'OptionSet',props:{},children:[
  {type:'Option',props:{label:'T3主航站楼',value:'terminal'},children:[]},
  {type:'Option',props:{label:'T3出发3号门',value:'gate3'},children:[]},
 ]}]}}
 input.turns[0].replyPresentation=choices
 assert.deepEqual(parseConversation(input).turns[0].replyPresentation,choices)
 const {projectPersonalAgentFrame}=require('../src/personal-agent-frame')
 const projected=projectPersonalAgentFrame({...input.turns[0],conversation:input})
 assert.deepEqual(projected.replyPresentation,choices)
 assert.deepEqual(projected.conversation.turns[0].replyPresentation,choices)
 for(const type of ['ApprovedAction','Button']){
  input.turns[0].replyPresentation={...choices,ui:{...choices.ui,children:[{type,props:{label:'Submit',action:'submit'},children:[]}]}}
  assert.equal(parseConversation(input).turns[0].replyPresentation,undefined)
 }
})

test('a saved triple-copy presentation falls back to the original message without changing identity',()=>{
 const input=value();input.turns[0].message='验证场'
 const original=structuredClone(input)
 input.turns[0].replyPresentation={text:'',ui:{type:'Suggestion',props:{},children:[
  {type:'Heading',props:{value:'验证场'},children:[]},
  {type:'Reading',props:{label:'验证场',value:'验证场'},children:[]},
 ]}}
 assert.deepEqual(parseConversation(input),original)
 input.turns[0].replyPresentation.ui.children[1].props.label='回复'
 assert.deepEqual(parseConversation(input),original)
})
