import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai'
import { runDesktopDelegation } from '../scripts/test-desktop-delegation-live.mjs'
import { endpoint } from './helpers/private-channel.mjs'

test('Given real Durable and Code Mode When the synthetic coordinator delegates Then the socket agent owns all worker execution', { timeout: 30000 }, async t => {
  const directory=await realpath(await mkdtemp(join(tmpdir(),'odk-desktop-harness-')))
  const socketPath=endpoint(directory,'rpc.sock')
  const requestId='12345678-1234-4234-8234-123456789abc'
  const calls=[]
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part
    calls.push(JSON.parse(raw))
    res.end(JSON.stringify({ok:true,result:{taskId:requestId,requestId,status:calls.at(-1).method==='submit'?'running':'completed',revision:2,mutationOutcome:'known',verification:{passed:false,checks:[],summary:'Agent report only'},evidenceRefs:['evidence/final.png']}}))
  })
  await new Promise(resolve=>server.listen(socketPath,resolve))
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true})})
  for(const [phase,request] of [['start',{requestId,desktopId:'anonymous-chrome',goal:'Find a cable'}],['result',{taskId:requestId}]]){
    const result=await runDesktopDelegation({socket:socketPath,directory:join(directory,'harness'),phase,request,synthetic:true})
    assert.equal(result.coordinator.synthetic,true)
    assert.equal(result.coordinator.paidModelCalls,0)
    assert.deepEqual(result.coordinator.callable,[`desktop_task_${phase}`])
    assert.equal(result.modelCalls,3)
    assert.equal(result.nestedExecutions,1)
    assert.deepEqual(result.modelFacingTools,['codemode'])
    assert.equal(result.receipt.admissionOnly,phase==='start')
    assert.equal(result.receipt.reportedOnly,true)
    assert.equal(result.receipt.result.verification.passed,false)
  }
  for(const phase of ['delete','toString','../start']) {
    await assert.rejects(runDesktopDelegation({socket:socketPath,directory:join(directory,'harness'),phase,request:{},synthetic:true}),/Invalid desktop harness phase/)
  }
  assert.deepEqual(calls.map(c=>c.method),['submit','result'])
  assert.equal(calls[0].params.goal,'Find a cable')
})

test('the provider selects the tool and Code Mode cannot change the operator request', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-delegate-')))
  const socket = endpoint(directory, 'agent.sock')
  const request = { taskId: '12345678-1234-4234-8234-123456789abc' }
  const sent = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    sent.push(JSON.parse(raw))
    res.end(JSON.stringify({ ok: true, result: { ...request, status: 'running' } }))
  })
  await new Promise(resolve => server.listen(socket, resolve))
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }) })
  const scope = { socket, directory, phase: 'status', request }
  const fake = fauxProvider()
  const models = createModels()
  models.setProvider(fake.provider)
  const coordinator = { models, model: fake.getModel() }
  const pick = fauxAssistantMessage('{"tools":["desktop_task_status"]}')
  const operation = args => 'text(await tools.desktop_task_status(' + JSON.stringify(args) + '));'
  const call = code => fauxAssistantMessage(fauxToolCall('codemode', { code }), { stopReason: 'toolUse' })
  const answer = fauxAssistantMessage('The service reports that the task is running.')
  await assert.rejects(runDesktopDelegation(scope), /coordinator/)
  await assert.rejects(runDesktopDelegation({ ...scope, coordinator, synthetic: true }), /coordinator/)
  await assert.rejects(runDesktopDelegation({ ...scope, coordinator, signal: AbortSignal.abort() }), { name: 'AbortError' })
  const previous = process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS
  t.after(() => {
    if (previous === undefined) delete process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS
    else process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS = previous
  })
  process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS = '180001'
  await assert.rejects(runDesktopDelegation({ ...scope, coordinator }), /Invalid tool analysis timeout/)
  assert.equal(fake.state.callCount, 0)
  process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS = '45000'
  fake.setResponses([fauxAssistantMessage('{"tools":["desktop_task_cancel"]}')])
  await assert.rejects(runDesktopDelegation({ ...scope, coordinator }), /select/i)
  assert.equal(fake.state.callCount, 1)
  fake.setResponses([pick, call(operation({ taskId: '22222222-2222-4222-8222-222222222222' })), answer])
  await assert.rejects(runDesktopDelegation({ ...scope, coordinator }))
  assert.deepEqual(sent, [])
  fake.setResponses([pick, call(operation(request) + operation(request)), answer])
  await assert.rejects(runDesktopDelegation({ ...scope, coordinator }))
  assert.equal(sent.length, 1)
  fake.setResponses([pick, call('return await api({query:"status"})'),
    call('return await api("desktop_task_status")'), call(operation(request)), answer])
  const discovered = await runDesktopDelegation({ ...scope, coordinator })
  assert.equal(discovered.modelCalls, 5)
  assert.equal(discovered.nestedExecutions, 1)
  assert.equal(sent.length, 2)
  let instructions
  fake.setResponses([pick, context => {
    instructions = JSON.stringify(context.messages.filter(message => message.role === 'system'))
    return call(operation(request))
  }, answer])
  const report = await runDesktopDelegation({ ...scope, coordinator })
  assert.equal(instructions.includes('declare const tools'), true)
  assert.equal(instructions.includes('desktop_task_status(args:'), true)
  assert.equal(instructions.includes('desktop_task_cancel'), false)
  assert.equal(report.coordinator.synthetic, false)
  assert.equal(report.coordinator.analysisTimeoutMs, 45000)
  assert.equal(report.modelCalls, 3)
  assert.deepEqual(report.modelFacingTools, ['codemode'])
  assert.deepEqual(report.coordinator.callable, ['desktop_task_status'])
  assert.deepEqual(report.coordinator.requests.map(item => item.stopReason), ['stop', 'toolUse', 'stop'])
  assert.equal(report.nestedExecutions, 1)
  assert.equal(report.receipt.result.status, 'running')
  assert.deepEqual(sent, Array(3).fill({ method: 'status', params: request }))
})
