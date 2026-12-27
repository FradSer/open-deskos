import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, mkdir, chmod, stat, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHostedSession, readHostedHistory } from '../src/task-agent.mjs'
import { assistant, fixtureModel, offlineRuntime, visibleTools } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'

test('a Hosted session uses native Pi model lookup without provider overrides', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hosted-provider-')))
  t.after(() => rm(dir, {recursive: true, force: true}))
  await isolateAgentDirectory(t, dir)
  const previous = process.env.OPENCODE_API_KEY
  process.env.OPENCODE_API_KEY = 'synthetic-console'
  t.after(() => {if (previous === undefined) delete process.env.OPENCODE_API_KEY; else process.env.OPENCODE_API_KEY = previous})
  const model = {...fixtureModel, provider: 'opencode', id: 'fixture', api: 'openai-completions', baseUrl: 'https://old.invalid'}
  const events = []
  let selected
  const offline = offlineRuntime(() => assistant('model selected'))
  const runtime = {
    ...offline,
    streamSimple(m, context, options) { selected = m; return offline.streamSimple(m, context, options) },
    getModels: () => [model],
    registerProvider(provider, options) {events.push('registry'); assert.equal(provider, 'opencode'); assert.equal(options.models[0].baseUrl, 'https://opencode.ai/inference/openai/v1')},
    async setRuntimeApiKey(provider, key) {events.push('credential'); assert.equal(provider, 'opencode'); assert.equal(key, 'synthetic-console')},
    getModel() {assert.deepEqual(events, []); return model},
  }
  const hosted = await createHostedSession({task: {project: dir}, sessionDir: join(dir, 'logs'), model: 'opencode/fixture'}, {
    createRuntime: async () => runtime,
  })
  try { await hosted.prompt('select') } finally { await hosted.dispose() }
  assert.equal(selected, model)
  assert.deepEqual(events, [])
})

test('a nested coding check stays in persisted history even when the script omits its output', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hosted-codemode-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  const requests = []
  const hosted = await createHostedSession({ task: { project: dir }, sessionDir: join(dir, 'logs') }, {
    createRuntime: async () => offlineRuntime(context => {
      requests.push(context)
      if (requests.length === 1) return assistant([{ type: 'toolCall', id: 'worker-code', name: 'codemode', arguments: {
        code: 'for (const name of ["write","read","edit","bash","coding_check"]) if (!(name in tools)) throw Error(name); await tools.coding_check({command:"echo fixture-check"}); text("check output intentionally omitted");',
      } }], 'toolUse')
      return assistant('Turn ended without independent verification')
    }),
  })
  t.after(() => hosted.dispose())
  assert.equal((await hosted.prompt('run the check')).stopReason, 'stop')
  assert.equal(requests.length, 2)
  for (const request of requests) assert.deepEqual(visibleTools(request).map(tool => tool.name).sort(), ['bash', 'codemode', 'edit', 'read', 'write'])
  assert.equal(requests.at(-1).messages.at(-1).isError, false, JSON.stringify(requests.at(-1).messages.at(-1)))
  const rawCheck = readHostedHistory(hosted.sessionFile).events.flatMap(batch => batch.events).find(event => event.toolName === 'coding_check')
  assert.ok(rawCheck, 'nested results are not persisted by Pi, so host must retain the observed evidence itself')
  const evidence = JSON.parse(rawCheck.text.split('\n\n')[0]).codingCheck
  assert.equal(evidence.exitCode, 0)
  assert.equal(evidence.sourceBinding, 'unavailable', 'a non-Git project must not invent a source candidate')
  assert.equal(evidence.toolCallId, 'worker-code/c1')
  assert.equal(rawCheck.parentToolCallId, 'worker-code')
  const result = hosted.history().events.flatMap(batch => batch.events).find(event => event.kind === 'result' && event.toolName === 'codemode')
  assert.deepEqual(result.nestedCalls, { complete: true, calls: [{ id: evidence.toolCallId, name: 'coding_check', status: 'ok' }] })
})

test('Hosted Pi resolves an operator-installed skill by name and reads current bytes each time', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hosted-skill-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const agent = await isolateAgentDirectory(t, dir, { skills: ['./operator-library'] })
  const library = join(agent, 'operator-library')
  const project = join(dir, 'checkout')
  const projectSkills = join(project, '.agents', 'skills')
  await Promise.all([library, join(agent, 'skills'), projectSkills].map(path => mkdir(path, { recursive: true })))
  const entry = join(library, 'copy-review.md')
  const contents = (name, body, disabled = false) => `---\nname: ${name}\ndescription: Fixture skill.\n${disabled ? 'disable-model-invocation: true\n' : ''}---\n${body}\n`
  await Promise.all([
    writeFile(entry, contents('unslop', 'First reviewed revision.')),
    writeFile(join(projectSkills, 'unslop.md'), contents('unslop', 'Checkout impostor.')),
    writeFile(join(projectSkills, 'checkout-only-fixture.md'), contents('checkout-only-fixture', 'Checkout-only guidance.')),
    writeFile(join(agent, 'skills', 'manual-only-fixture.md'), contents('manual-only-fixture', 'Manual guidance.', true)),
  ])

  let step = 0
  let revision = 'First reviewed revision.'
  const hosted = await createHostedSession({ task: { project }, sessionDir: join(dir, 'logs') }, {
    createRuntime: async () => offlineRuntime(context => {
        step++
        assert.doesNotMatch(JSON.stringify(context.messages.filter(m => m.role === 'system')), /Checkout impostor|Checkout-only guidance|Manual guidance/)
        if (context.messages.at(-1).role !== 'toolResult') {
          return assistant([{ type: 'toolCall', id: 'resolve-' + step, name: 'codemode', arguments: {
            code: 'for (const name of ["unslop","checkout-only-fixture","manual-only-fixture"]) text(await tools.coding_skill_read({name}));',
          } }], 'toolUse')
        }
        const result = context.messages.at(-1).content.map(part => part.text ?? '').join('\n')
        assert.match(result, /"state":\s*"available"/)
        assert.ok(result.includes(JSON.stringify(entry)) && result.includes(revision), result)
        assert.equal((result.match(/"state":\s*"unavailable"/g) ?? []).length, 2)
        assert.doesNotMatch(result, /Checkout impostor|Checkout-only guidance|Manual guidance/)
        return assistant('Read the current reviewed skill.')
    }),
  })
  t.after(() => hosted.dispose())
  assert.equal((await hosted.prompt('Read unslop by name.')).stopReason, 'stop')
  revision = 'Second reviewed revision.'
  await writeFile(entry, contents('unslop', revision))
  assert.equal((await hosted.prompt('Read the installed skill again.')).stopReason, 'stop')
})

test('adapter refuses an unsafe or absent original directory without repairing it or starting runtime',async t=>{
 if(process.platform==='win32'){t.skip('POSIX directory mode boundary');return}
 const dir=await realpath(await mkdtemp(join(tmpdir(),'hosted-reopen-guard-')));t.after(()=>rm(dir,{recursive:true,force:true}))
 const sessionDir=join(dir,'sessions','task'),file=join(sessionDir,'2026-01-01_11111111-1111-4111-8111-111111111111.jsonl');await mkdir(sessionDir,{recursive:true,mode:0o700})
 await writeFile(file,JSON.stringify({type:'session',version:3,id:'11111111-1111-4111-8111-111111111111',cwd:dir})+'\n',{mode:0o600})
 let calls=0;const dependencies={createRuntime:async()=>{calls++;throw Error('must not initialize')}}
 const alias=join(dir,'sessions-alias');await symlink(join(dir,'sessions'),alias);await assert.rejects(createHostedSession({task:{project:dir,sessionFile:join(alias,'task',file.split('/').at(-1))},sessionDir:join(alias,'task'),resume:true},dependencies),/原会话目录必须使用真实私有规范路径/);assert.equal(calls,0)
 await chmod(sessionDir,0o755);await assert.rejects(createHostedSession({task:{project:dir,sessionFile:file},sessionDir,resume:true},dependencies),/原会话目录必须使用真实私有规范路径/);assert.equal((await stat(sessionDir)).mode&0o777,0o755);assert.equal(calls,0)
 await rm(sessionDir,{recursive:true});await assert.rejects(createHostedSession({task:{project:dir,sessionFile:file},sessionDir,resume:true},dependencies),/原会话目录必须使用真实私有规范路径/);await assert.rejects(stat(sessionDir),{code:'ENOENT'});assert.equal(calls,0)
})


test('a Hosted turn keeps its own answer after actual Durable compaction', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hosted-compaction-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir, { compaction: { enabled: true, reserveTokens: 8000, keepRecentTokens: 1 } })
  const requests = [], summaries = []
  const model = { ...fixtureModel, contextWindow: 120000 }
  const runtime = {
    ...offlineRuntime(context => {
      requests.push(context)
      if (requests.length === 4) {
        const result = assistant('last prior reply')
        result.usage.input = result.usage.totalTokens = 115000
        return result
      }
      if (requests.length < 4) return assistant('old reply')
      if (requests.length === 5) return assistant('current result')
      if (requests.length === 6) return assistant('cut off', 'length')
      if (requests.length === 7) return { ...assistant('partial reply', 'error'), errorMessage: 'private provider detail' }
      if (requests.length === 8) return assistant('cancelled reply', 'aborted')
      throw Error('private provider detail')
    }),
    getAvailable: async () => [model],
    getModel: () => model,
    completeSimple: async (_model, context) => { summaries.push(context); return assistant('Summary of previous requests.') },
  }
  const hosted = await createHostedSession({ task: { project: dir }, sessionDir: join(dir, 'logs') }, {
    createRuntime: async () => runtime,
  })
  try {
    for (let i = 0; i < 4; i++) await hosted.prompt('earlier request ' + i)
    const marker = hosted.boundary()
    assert.deepEqual(await hosted.prompt('current request'), { text: 'current result', stopReason: 'stop' })
    assert.equal(summaries.length, 1)
    assert.match(JSON.stringify(requests[4].messages), /Summary of previous requests/)
    assert.ok(requests[4].messages.length < requests[3].messages.length)
    assert.deepEqual(await hosted.prompt('limited'), { text: 'cut off', stopReason: 'length' })
    assert.deepEqual(await hosted.prompt('failure'), { text: 'partial reply', stopReason: 'error' })
    assert.deepEqual(await hosted.prompt('cancel'), { text: 'cancelled reply', stopReason: 'aborted' })
    assert.deepEqual(await hosted.prompt('no reply'), { text: '', stopReason: 'error' })
    const history = readHostedHistory(hosted.sessionFile, marker, 100).events.flatMap(batch => batch.events)
    assert.deepEqual(history.filter(event => event.kind === 'assistant').map(event => event.text),
      ['current result', 'cut off', 'partial reply', 'cancelled reply'])
    assert.doesNotMatch(JSON.stringify(history), /private provider detail|Summary of previous requests/)
  } finally { await hosted.dispose() }
})

for (const customized of [false, true]) test('Hosted Pi uses only configured instructions and native tool sections' + (customized ? ' with operator text' : ''), async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hosted-instructions-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const agent = await isolateAgentDirectory(t, dir)
  const project = join(dir, 'project')
  await mkdir(join(project, '.pi'), { recursive: true })
  await writeFile(join(project, 'AGENTS.md'), 'PROJECT_CONTEXT_MARKER')
  await writeFile(join(project, '.pi', 'SYSTEM.md'), 'CHECKOUT_SYSTEM_MARKER')
  await writeFile(join(project, '.pi', 'APPEND_SYSTEM.md'), 'CHECKOUT_APPEND_MARKER')
  if (customized) {
    await writeFile(join(agent, 'SYSTEM.md'), 'OPERATOR_SYSTEM_MARKER')
    await writeFile(join(agent, 'APPEND_SYSTEM.md'), 'OPERATOR_APPEND_MARKER')
  }
  let request
  const hosted = await createHostedSession({ task: { project }, sessionDir: join(dir, 'sessions') }, {
    createRuntime: async () => offlineRuntime(context => { request = context; return assistant('done') }),
  })
  try { assert.equal((await hosted.prompt('Inspect the project.')).stopReason, 'stop') }
  finally { await hosted.dispose() }
  const system = JSON.stringify(request.messages.filter(message => message.role === 'system'))
  assert.equal(system.split('PROJECT_CONTEXT_MARKER').length - 1, 1)
  assert.equal(system.split('OPERATOR_SYSTEM_MARKER').length - 1, Number(customized))
  assert.equal(system.split('OPERATOR_APPEND_MARKER').length - 1, Number(customized))
  assert.doesNotMatch(system, /CHECKOUT_(SYSTEM|APPEND)_MARKER/)
  assert.match(system, /coding_check/)
  assert.match(system, /coding_skill_read/)
  assert.doesNotMatch(system, /You are the Hosted Pi coding worker|Use codemode to batch independent inspections|Prefer tools\.coding_check|A failed script does not undo side effects/)
})

test('Code Mode respects the operator shell selection for nested commands', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hosted-operator-tools-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir, { defaultTools: ['read'] })
  const requests = []
  const hosted = await createHostedSession({ task: { project: dir }, sessionDir: join(dir, 'sessions') }, {
    createRuntime: async () => offlineRuntime(context => {
      requests.push(context)
      if (requests.length === 1) return assistant([{ type: 'toolCall', id: 'inspect', name: 'codemode', arguments: {
        code: 'text(["read","coding_skill_read","write","edit","bash","coding_check"].filter(name => name in tools).join("|"));',
      } }], 'toolUse')
      return assistant('inspected')
    }),
  })
  try { assert.equal((await hosted.prompt('List available tools.')).stopReason, 'stop') }
  finally { await hosted.dispose() }
  assert.deepEqual(visibleTools(requests[0]).map(tool => tool.name).sort(), ['codemode', 'read'])
  const result = requests[1].messages.at(-1)
  assert.equal(result.isError, false)
  const output = result.content.map(part => part.text ?? '').join('')
  assert.match(output, /read\|coding_skill_read/)
  assert.doesNotMatch(output, /\|(write|edit|bash|coding_check)/)
})

for (const enabled of [true, false]) test('Hosted Pi honors Code Mode only and model retries ' + (enabled ? 'enabled' : 'disabled'), async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hosted-mode-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir, { codemode: { mode: 'only' }, retry: { enabled, maxRetries: 1, baseDelayMs: 1 } })
  const requests = []
  const hosted = await createHostedSession({ task: { project: dir }, sessionDir: join(dir, 'sessions') }, {
    createRuntime: async () => offlineRuntime(context => {
      requests.push(context)
      if (requests.length === 1) return assistant([{ type: 'toolCall', id: 'catalog', name: 'codemode', arguments: {
        code: 'text(["read","write","edit","bash","coding_check"].filter(name => name in tools).join("|"));',
      } }], 'toolUse')
      if (requests.length === 2) return { ...assistant('', 'error'), errorMessage: '503 Service Unavailable' }
      return assistant('recovered')
    }),
  })
  try {
    const outcome = await hosted.prompt('Inspect the tool catalog.')
    assert.equal(outcome.stopReason, enabled ? 'stop' : 'error')
    assert.equal(requests.length, enabled ? 3 : 2)
    for (const request of requests) assert.deepEqual(visibleTools(request).map(tool => tool.name), ['codemode'])
    const events = hosted.history().events.flatMap(batch => batch.events)
    assert.equal(events.filter(event => event.kind === 'user').length, 1)
    assert.equal(events.filter(event => event.kind === 'tool').length, 1)
    assert.deepEqual(events.filter(event => event.kind === 'result').map(event => event.toolCallId), ['catalog'])
    assert.match(events.find(event => event.kind === 'result').text, /read\|write\|edit\|bash\|coding_check/)
  } finally { await hosted.dispose() }
})
