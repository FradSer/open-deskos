import { nodeExecutable } from './helpers/node-executable.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, symlink, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { carriedProject, loadTargets, taskCommand, taskCompletionCommand, taskFailureReceipt, taskRequest, taskWasNotSent } from '../src/task-client.mjs'
import { sshEnvironment } from '../src/ssh-environment.mjs'

const local = value => process.platform === 'win32' ? value.replaceAll('/', '\\') : value
const target = { id: 'mac', name: 'Mac', executable: '/bin/helper', roots: [local('/work')] }
const TASK_ID = '12345678-1234-1234-1234-123456789abc'

test('Windows SSH retains ProgramData without forwarding provider settings', () => {
  for (const key of ['ProgramData', 'PROGRAMDATA', 'programdata']) {
    assert.deepEqual(sshEnvironment({ [key]: 'C:\\ProgramData', SystemRoot: 'C:\\Windows', ODK_PROVIDER_KEY: 'private', OPENAI_API_KEY: 'private' }), {
      [key]: 'C:\\ProgramData', SystemRoot: 'C:\\Windows', LC_ALL: 'C',
    })
  }
})

async function fixture(t, source) {
  const dir = await mkdtemp(join(tmpdir(), 'task-client-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }))
  const executable = join(dir, 'helper')
  await writeFile(executable, '#!/usr/bin/env node\n' + source, { mode: 0o700 })
  return { ...target, executable: await nodeExecutable(t, executable) }
}

test('strict SSH invocation quotes spaces and apostrophes without shell payloads', () => {
  assert.deepEqual(taskCommand("/work/it's helper", 'user@mac.local'), {
    executable: 'ssh', args: ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5', '--', 'user@mac.local', "'/work/it'\\''s helper'"],
  })
  const stream=taskCompletionCommand('/work/helper','user@mac.local')
  assert.deepEqual(stream.args,['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=5','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2','--','user@mac.local',"'/work/helper'"])
  for (const host of ['-oProxyCommand=bad', 'mac;whoami', 'mac\n']) assert.throws(() => taskCommand('/bin/helper', host), /Invalid SSH/)
  assert.throws(() => taskCommand('helper'), /absolute/)
  assert.throws(() => taskCommand('/bin/helper\n'), /Invalid/)
})

// Admission belongs to the host, so the coordinator carries the project verbatim. Repeating the root
// policy here is what refused a project the daemon had itself just reported whenever a configured
// root was a symlink, and the reported project is exactly what a spoken reference has to reuse.
test('the coordinator carries a project verbatim instead of repeating the host root policy', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'task-verbatim-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }))
  const real = join(dir, 'real')
  const link = join(dir, 'link')
  await mkdir(join(real, 'sub'), { recursive: true })
  await symlink(real, link, 'dir')
  const helper = await fixture(t, 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const r=JSON.parse(s);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:true,task:r}))})')
  const configured = { ...helper, roots: [link] }
  const reported = join(real, 'sub')
  assert.equal((await taskRequest(configured, { command: 'status', project: reported, taskId: TASK_ID })).task.project, reported)
  const outside = join(dir, 'elsewhere')
  assert.equal((await taskRequest(configured, { command: 'status', project: outside, taskId: TASK_ID })).task.project, outside,
    'a project outside the declared roots must travel; the host decides')
  // The host's own refusal is what an operator sees, unchanged and unexplained further.
  const refusing = await fixture(t, `process.stdin.once('data',d=>{const r=JSON.parse(d);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:false,error:"项目不在允许的开发目录内"}))})`)
  await assert.rejects(taskRequest({ ...refusing, roots: [link] }, { command: 'list', project: outside }), /项目不在允许的开发目录内/)
})

test('target configuration rejects duplicate IDs, unexpected keys and invalid roots', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'task-targets-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }))
  const path = join(dir, 'targets.json')
  for (const config of [
    { targets: [target, target] }, { targets: [{ ...target, id: 'other' }] },
    { targets: [{ ...target, roots: ['relative'] }] }, { targets: [{ ...target, host: '' }] },
    { targets: [{ ...target, command: 'bad' }] }, { targets: [target], extra: true },
    { targets: [{ ...target, roots: ['/opt/odk/current'] }] },
    ...['hosted','unknown',null,3].map(endpointKind=>({targets:[{...target,endpointKind}]})),
    ...['host', ['valid','valid'], ['bad host'], ['-oProxyCommand=x']].map(reportMachines=>({targets:[{...target,reportMachines}]})),
  ]) {
    await writeFile(path, JSON.stringify(config))
    await assert.rejects(loadTargets(path), /Invalid|Duplicate/)
  }
  await writeFile(path, JSON.stringify({ targets: [target] }))
  assert.deepEqual(await loadTargets(path), [target])
  const bound={...target,reportMachines:['synthetic-mac.local'],endpointKind:'current_session'}
  await writeFile(path,JSON.stringify({targets:[bound]}));assert.deepEqual(await loadTargets(path),[bound])
  assert.deepEqual(await loadTargets(undefined), [])
})

test('Chinese requests retain Unicode and one generated task UUID', async t => {
  const configured = await fixture(t, 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const r=JSON.parse(s);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:true,task:r}))})')
  const response = await taskRequest(configured, { command: 'start', project: local('/work/中文'), prompt: '修改天气 Widget 并测试' })
  assert.equal(response.task.prompt, '修改天气 Widget 并测试')
  assert.equal(response.task.project, local('/work/中文'))
  assert.match(response.task.taskId, /^[0-9a-f-]{36}$/)
  assert.notEqual(response.task.taskId, response.requestId)
  await assert.rejects(taskRequest(configured, { command: 'start', project: local('/work/../else'), prompt: 'no' }), /project/)
  // A sibling path is not the coordinator's call: it travels, and the host answers for it.
  assert.equal((await taskRequest(configured, { command: 'start', project: local('/working'), prompt: 'no' })).task.project, local('/working'))
})

test('all native providers share a gateway envelope and current revision before control', async t => {
  const configured = { ...await fixture(t, `let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const r=JSON.parse(s);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:true,accepted:true,delivery:'accepted',session:{sessionId:r.sessionId,nativeSessionId:'native',agent:r.agent||'codex',cwd:r.project,state:'idle',isAlive:true,revision:'a'.repeat(64)},echo:r}))})`), endpointKind: 'agent_gateway' }
  for (const agent of ['pi', 'codex', 'claude', 'additional-agent']) {
    const response = await taskRequest(configured, { command: 'start', project: local('/work'), agent, prompt: '原生回复', taskId: TASK_ID })
    assert.equal(response.endpointKind, 'agent_gateway')
    assert.equal(response.task.taskId, TASK_ID)
    assert.equal(response.task.agent, agent)
    assert.equal(response.delivery, 'ran')
  }
  await assert.rejects(taskRequest(configured, { command: 'prompt', project: local('/work'), taskId: TASK_ID, prompt: 'continue' }), error => {
    assert.match(error.message, /revision/)
    assert.equal(taskWasNotSent(error), true)
    return true
  })
  assert.equal(taskWasNotSent(Object.assign(Error('Read the current agent session revision before control'), { delivery: 'not_sent' })), false)
  assert.equal((await taskRequest(configured, { command: 'prompt', project: local('/work'), taskId: TASK_ID, prompt: 'continue', expectedRevision: 'a'.repeat(64) })).task.taskId, TASK_ID)
})

test('a matching gateway request ID cannot confirm a different session or launch', async t => {
  const mutationId = '77777777-7777-4777-8777-777777777777'
  const project = local('/work/alias'), resolvedProject = local('/work/canonical')
  const session = { sessionId: TASK_ID, cwd: resolvedProject, agent: 'pi' }
  const identity = { target: target.id, project, taskId: TASK_ID }
  const send = async (command, patch) => {
    const reply = { version: 1, ok: true, resolvedProject, session, accepted: true, delivery: 'starting', ...patch }
    const helper = await fixture(t, `const r = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
      console.log(JSON.stringify({requestId:r.requestId, ...${JSON.stringify(reply)}}))`)
    const request = command === 'start' ? { ...identity, command, mutationId, prompt: 'Review the source.' } : { ...identity, command }
    return taskRequest({ ...helper, endpointKind: 'agent_gateway' }, request)
  }
  const mismatched = [{ session: null }, { session: { ...session, sessionId: mutationId } },
    { session: { ...session, cwd: resolvedProject + '-sibling' } }]
  for (const patch of mismatched) await assert.rejects(send('status', patch), /session/i)
  for (const patch of [...mismatched, { session: { ...session, agent: 'codex' } }, { accepted: undefined }]) {
    await assert.rejects(send('start', patch), error => {
      assert.deepEqual(taskFailureReceipt(error), { ...identity, command: 'start', mutationId })
      assert.equal(taskWasNotSent(error), false)
      return true
    })
  }
  const accepted = await send('start', {})
  assert.equal(accepted.task.project, resolvedProject)
  assert.equal(accepted.task.requestedProject, project)
  assert.equal(accepted.delivery, 'queued')
})

test('a gateway history receipt preserves task identity and only completes the read', async t => {
  const { proposalExecutionResult } = await import('../src/agent.mjs')
  const alias = local('/work/alias'), canonical = local('/work/actual')
  const params = { target: 'mac', project: alias, taskId: TASK_ID }
  const read = async page => {
    const helper = await fixture(t, `const r = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
      console.log(JSON.stringify({version:1, requestId:r.requestId, ok:true, sessionId:r.sessionId,
        resolvedProject:${JSON.stringify(canonical)}, events:[], position:0, ...${JSON.stringify(page)} }))`)
    return taskRequest({ ...helper, endpointKind: 'agent_gateway' }, { ...params, command: 'history' })
  }
  const reply = await read({})
  assert.deepEqual(reply.task, { taskId: TASK_ID, project: canonical, requestedProject: alias })
  const result = proposalExecutionResult('coding_task_history', params, { structuredContent: reply })
  assert.equal(result.outcome, 'completed')
  assert.deepEqual(result.receipt, { ...params, tool: 'coding_task_history' })
  for (const page of [{ sessionId: '00000000-0000-4000-8000-0123456789ab' }, { events: null }, { position: -1 }]) {
    await assert.rejects(read(page), /history/i)
  }
})

test('a host-confirmed project alias acknowledges only its own admission', async () => {
  const { proposalExecutionResult } = await import('../src/agent.mjs')
  const { hostedPromptAcknowledgement } = await import('../src/session-replies.mjs')
  const params = { target: 'mac', project: local('/work/alias'), taskId: TASK_ID }
  const task = { taskId: TASK_ID, project: local('/work/actual'), requestedProject: params.project }
  const payload = { ok: true, endpointKind: 'agent_gateway', accepted: true, delivery: 'ran', task }
  assert.ok(hostedPromptAcknowledgement(payload, params))
  assert.equal(proposalExecutionResult('coding_task_start', params, { structuredContent: payload }).outcome, 'accepted')
  for (const wrong of [{ ...payload, endpointKind: 'hosted' }, { ...payload, task: { ...task, requestedProject: undefined, requestedRoot: params.project } }]) {
    assert.equal(hostedPromptAcknowledgement(wrong, params), undefined)
    assert.equal(proposalExecutionResult('coding_task_start', params, { structuredContent: wrong }).outcome, 'unknown')
  }
})

test('local control helpers retain their application environment', async t => {
  const previous = process.env.ODK_FIXTURE_CLIENT_ONLY
  process.env.ODK_FIXTURE_CLIENT_ONLY = 'local-helper-fixture'
  t.after(() => { if (previous === undefined) delete process.env.ODK_FIXTURE_CLIENT_ONLY; else process.env.ODK_FIXTURE_CLIENT_ONLY = previous })
  const configured = await fixture(t, 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const r=JSON.parse(s);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:true,task:{clientOnly:process.env.ODK_FIXTURE_CLIENT_ONLY}}))})')
  assert.equal((await taskRequest(configured, { command: 'list', project: local('/work') })).task.clientOnly, 'local-helper-fixture')
})

test('unknown mutation outcomes expose original target and task ID, never retry', async t => {
  const configured = await fixture(t, 'process.stdin.resume();setTimeout(()=>{},60000)')
  await assert.rejects(taskRequest(configured, { command: 'start', project: local('/work'), prompt: '测试' }, undefined, 30), error => {
    assert.equal(taskWasNotSent(error), false)
    assert.match(error.message, /outcome unknown.*do not retry/i)
    assert.match(error.message, /mac/)
    assert.match(error.message, /[0-9a-f]{8}-[0-9a-f-]{27}/)
    return true
  })
})

test('unknown transport errors retain an unforgeable receipt for the exact submitted mutation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'task-receipt-wire-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const wireFile = join(directory, 'wire.ndjson')
  const configured = await fixture(t, `const fs=require('node:fs');let input='';process.stdin.on('data',chunk=>input+=chunk);process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(wireFile)},input);process.exit(1)})`)
  const { taskFailureReceipt } = await import('../src/task-client.mjs')
  assert.equal(typeof taskFailureReceipt, 'function')
  let failure
  await assert.rejects(taskRequest(configured, { command: 'start', project: local('/work'), prompt: 'Controlled request' }), error => { failure = error; return true })
  const { readFile } = await import('node:fs/promises')
  const submitted = (await readFile(wireFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(submitted.length, 1, 'An uncertain mutation must never be retried')
  const expected = { command: 'start', target: configured.id, project: local('/work'), taskId: submitted[0].taskId, mutationId: submitted[0].mutationId }
  assert.deepEqual(taskFailureReceipt(failure), expected)
  const copy = taskFailureReceipt(failure)
  copy.taskId = 'forged'
  assert.deepEqual(taskFailureReceipt(failure), expected, 'A caller cannot change the transport-owned receipt')
  assert.equal(taskFailureReceipt(Object.assign(Error(failure.message), { receipt: expected })), undefined)
})

test('aborted mutations retain reconciliation information', async t => {
  const configured = await fixture(t, 'process.stdin.resume();setTimeout(()=>{},60000)')
  const taskId = '12345678-1234-1234-1234-123456789abc'
  for (const command of ['start', 'cancel']) {
    const controller = new AbortController()
    const response = taskRequest(configured, { command, project: local('/work'), prompt: '测试', taskId }, controller.signal)
    controller.abort()
    await assert.rejects(response, error => {
      assert.match(error.message, /outcome unknown.*do not retry/i)
      assert.ok(error.message.includes('project=' + local('/work')))
      if (command === 'cancel') assert.ok(error.message.includes(taskId))
      return true
    })
  }
})

test('reject uncorrelated, oversized and failed responses', async t => {
  for (const source of [
    'console.log(JSON.stringify({version:1,requestId:"wrong",ok:true}))',
    'console.log("x".repeat(262145))',
    'process.exit(1)',
  ]) {
    const configured = await fixture(t, source)
    await assert.rejects(taskRequest(configured, { command: 'list', project: local('/work') }), /response|failed/)
    await assert.rejects(taskRequest(configured, { command: 'start', project: local('/work'), prompt: '测试' }), /outcome unknown/)
  }
})

test('known daemon rejections preserve safe reasons and hide unknown text', async t => {
  for (const reason of ['项目或主机任务已满', '未找到任务', 'Hosted Pi 已结束', 'Hosted Pi 正在启动', '流式提示需要 delivery behavior', '原会话目录必须使用真实私有规范路径', '原会话文件不可安全恢复', '原会话头无效', '原会话身份不匹配', 'private provider diagnostic']) {
    const configured = await fixture(t, `process.stdin.once('data',data=>{const r=JSON.parse(data);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:false,error:${JSON.stringify(reason)}}))})`)
    await assert.rejects(taskRequest(configured, { command: 'list', project: local('/work') }), error => {
      assert.equal(error.message, reason === 'private provider diagnostic' ? 'Managed task request rejected' : reason)
      return true
    })
  }
})

// A daemon that refuses a prompt before accepting it leaves nothing to reconcile, so the operator
// must be told why instead of being handed the unknown-outcome warning that exists for timeouts.
test('a refused prompt reports the reason rather than an unknown outcome', async t => {
  for (const reason of ['Hosted Pi 已结束', 'Hosted Pi 正在启动', '流式提示需要 delivery behavior', '原会话目录必须使用真实私有规范路径', '原会话文件不可安全恢复', '原会话头无效', '原会话身份不匹配', 'private provider diagnostic']) {
    const configured = await fixture(t, `process.stdin.once('data',data=>{const r=JSON.parse(data);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:false,error:${JSON.stringify(reason)}}))})`)
    await assert.rejects(taskRequest(configured, { command: 'prompt', project: local('/work'), taskId: '12345678-1234-1234-1234-123456789abc', prompt: '继续完成测试' }), error => {
      assert.doesNotMatch(error.message, /outcome unknown|do not retry/i)
      assert.equal(error.message, reason === 'private provider diagnostic' ? 'Managed task request rejected' : reason)
      return true
    })
  }
})

// A remote target's project is a path on that host, so a desk that reaches the target
// over SSH must judge it as that host writes it. Normalizing a remote POSIX path with
// this host's rules is what a Windows Shell Host did: it rewrote every separator and
// prefixed a root, so every project it was asked to carry came back as invalid.
test('a remote target carries a project its own host would resolve', () => {
  for (const project of ['/Users/fradser/Developer/odk', '/work/中文', '/srv/deep/path']) {
    assert.equal(carriedProject(project, true), true, `a remote project must travel: ${project}`)
  }
  // What the target host could not resolve is refused before the wire: a relative
  // path, a path of another host's syntax, a parent segment, a control character.
  for (const project of ['work/project', 'C:\\Users\\desk\\project', '/work/../else', '/work\n', '', 42]) {
    assert.equal(carriedProject(project, true), false, `a remote project must be refused: ${project}`)
  }
})

test('a local target keeps judging a project with this host path rules', () => {
  assert.equal(carriedProject(local('/work/中文')), true)
  assert.equal(carriedProject(local('/work/../else')), false)
  assert.equal(carriedProject('work/project'), false)
})

// The control helper's answer is one correlated frame, so that frame is the fact —
// not the helper's exit. This matters on a Windows Shell Host, whose OpenSSH client
// neither relays a piped stdin nor closes the session once the remote command has
// finished, so a client that waits for the process would time out on work that is
// already done.
test('a helper that answers and then lingers still completes the request', async t => {
  const helper = await fixture(t, `
const request = require('node:fs').readFileSync(0, 'utf8')
process.stdout.write(JSON.stringify({ version: 1, requestId: JSON.parse(request).requestId, ok: true, tasks: [{ id: 'a' }], truncated: false }) + '\\n')
setInterval(() => {}, 1000)
`)
  const response = await taskRequest(helper, { command: 'list', project: local('/work') }, undefined, 5000)
  assert.equal(response.ok, true)
  assert.deepEqual(response.tasks, [{ id: 'a' }])
})

test('a helper that exits non-zero after a valid response does not undo it', async t => {
  const helper = await fixture(t, `
const request = require('node:fs').readFileSync(0, 'utf8')
process.stdout.write(JSON.stringify({ version: 1, requestId: JSON.parse(request).requestId, ok: true, tasks: [], truncated: false }) + '\\n')
process.exit(3)
`)
  const response = await taskRequest(helper, { command: 'list', project: local('/work') }, undefined, 5000)
  assert.equal(response.ok, true, 'a completed request is the reply, not the exit status')
})

test('a helper that answers nothing is still a timeout with the same reason', async t => {
  const helper = await fixture(t, 'setInterval(() => {}, 1000)\n')
  await assert.rejects(taskRequest(helper, { command: 'list', project: local('/work') }, undefined, 500), /timeout/)
})

test('the request arrives whole, including a non-ASCII project', async t => {
  const helper = await fixture(t, `
const request = require('node:fs').readFileSync(0, 'utf8')
process.stdout.write(JSON.stringify({ version: 1, requestId: JSON.parse(request).requestId, ok: true, received: request, tasks: [], truncated: false }) + '\\n')
`)
  const response = await taskRequest(helper, { command: 'list', project: local('/work/中文') }, undefined, 5000)
  assert.equal(response.ok, true)
  assert.equal(JSON.parse(response.received).project, local('/work/中文'), 'the request must arrive whole')
  assert.equal(response.received.trimEnd().split('\n').length, 1, 'and as the one bounded frame it is')
})

test('remote target configuration rejects POSIX production roots on every desk host', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'task-remote-roots-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }))
  const path = join(dir, 'targets.json')
  for (const root of ['/opt/odk', '/opt/odk/current', '/opt/odk/../odk/current', '//opt/odk/current']) {
    await writeFile(path, JSON.stringify({ targets: [{ ...target, host: 'user@mac.local', roots: [root] }] }))
    await assert.rejects(loadTargets(path), /Invalid task target configuration/)
  }
})


test('internal completion watcher keeps one read-only process and closes it without inventory fallback', {timeout:5000}, async t=>{
 const {watchTaskCompletions}=await import('../src/task-client.mjs')
 const helper=await fixture(t,`const fs=require('node:fs');const r=JSON.parse(fs.readFileSync(0,'utf8'));if(r.command!=='subscribe_completions'||r.projects.length!==1)process.exit(3);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:true,subscription:'completions'}));console.log(JSON.stringify({version:1,requestId:r.requestId,type:'heartbeat'}));console.log(JSON.stringify({version:1,requestId:r.requestId,type:'completion',taskId:'${TASK_ID}',lastTurnId:'${TASK_ID}',project:r.projects[0],outcome:'finished'}));setInterval(()=>{},1000)`)
 let ready;const received=new Promise(resolve=>{ready=resolve}),states=[],hints=[]
 const subscription=watchTaskCompletions(helper,{onCompletion:hint=>{hints.push(hint);if(hints.length===2)ready()},onState:state=>states.push(state)})
 t.after(()=>subscription.close())
 await received
 assert.deepEqual(hints,[undefined,{taskId:TASK_ID,lastTurnId:TASK_ID,project:helper.roots[0],outcome:'finished'}])
 assert.deepEqual(states,['connected']);await subscription.close()
 assert.equal(hints.length,2)
 const unsupported=await fixture(t,`const r=JSON.parse(require('node:fs').readFileSync(0,'utf8'));if(r.command!=='subscribe_completions')process.exit(3);console.log(JSON.stringify({version:1,requestId:r.requestId,ok:false,error:'unsupported'}))`)
 let rejected;const unavailable=new Promise(resolve=>{rejected=resolve}),errors=[];let unexpected=0
 const old=watchTaskCompletions(unsupported,{onCompletion:()=>{unexpected++},onState:state=>{errors.push(state);rejected()}})
 t.after(()=>old.close());await unavailable
 assert.deepEqual(errors,['unavailable']);assert.equal(unexpected,0);await old.close()
})


test('an old helper exiting without an acknowledgement is unavailable without an automatic relaunch timer', {timeout:3000},async t=>{
 const {watchTaskCompletions}=await import('../src/task-client.mjs')
 const scheduled=[],setTimeoutOriginal=globalThis.setTimeout
 t.mock.method(globalThis,'setTimeout',(callback,delay,...args)=>{scheduled.push(delay);return setTimeoutOriginal(callback,delay,...args)})
 const helper=await fixture(t,`require('node:fs').readFileSync(0,'utf8');process.exit(0)`)
 let unavailable=false,reported;const result=new Promise(resolve=>{reported=resolve})
 const subscription=watchTaskCompletions(helper,{onCompletion:()=>assert.fail('No handshake'),onState:()=>{unavailable=true;reported()}})
 t.after(()=>subscription.close())
 await result
 assert.equal(unavailable,true);assert.equal(scheduled.includes(5000),false)
})


test('completion heartbeats reject task payloads and wrong request correlation', {timeout:5000},async t=>{
 const {watchTaskCompletions}=await import('../src/task-client.mjs')
 for(const wrong of ['payload','correlation']){
  const source=`const r=JSON.parse(require('node:fs').readFileSync(0,'utf8'));console.log(JSON.stringify({version:1,requestId:r.requestId,ok:true,subscription:'completions'}));console.log(JSON.stringify({version:1,requestId:${wrong==='correlation'?"'other-request'":'r.requestId'},type:'heartbeat'${wrong==='payload'?",text:'must not become a task report'":''}}));setInterval(()=>{},1000)`
  const helper=await fixture(t,source);let done,hints=0;const rejected=new Promise(resolve=>{done=resolve})
  const subscription=watchTaskCompletions(helper,{onCompletion:()=>{hints++},onState:state=>{if(state==='unavailable')done()}})
  t.after(()=>subscription.close());await rejected;assert.equal(hints,1,'only initial catchup, never heartbeat');await subscription.close()
 }
})
