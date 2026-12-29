import { fixtureSAG2, fixtureSAG2For } from './fixtures/sag2.mjs'
import { endpoint, fixtureToken } from './helpers/private-channel.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPersonalAgent } from '../src/agent.mjs'
import { ProactiveWatch, loadProactiveConfig, ownerConfigWriter } from '../src/recommendations/index.mjs'
import { createProposalTools } from '../src/proactive-tools.mjs'
import { assistant, offlineRuntime, offlineSession, fixtureModel, visibleTools } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'
import { createPersonalAgentComposition, personalAgentManifest, BOT_PORTS } from '../src/plugin-composition.mjs'
import { loadPersonalAgentReplacements } from '../src/development-plugins.mjs'
import { PersonalAgentService } from '../src/service.mjs'
import { protectProactivePath } from '../src/proactive-private.mjs'
import { openuiBatch, openuiDocument, openuiDocuments } from './openui-fixtures.test.mjs'

const stamp = '2026-10-02T10:00:00.000Z'
const config = () => ({ version: 1, pollMs: 60000, maxAgeMs: 1800000, cooldownMs: 3600000, rules: [{ id: 'dry', urgent: true, delivery: 'immediate', advice: '检查盆土。考虑浇水。', conditions: [{ readingId: 'plant', field: 'soil', op: 'lt', value: 20 }], action: { tool: 'memory_update', params: { category: 'watering', value: '检查盆土后浇水' } } }], suppressed: [], snoozed: {} })
const goalConfig = () => ({ version: 2, pollMs: 60000, maxAgeMs: 1800000, cooldownMs: 60000,
  maxCandidates: 8, maxPush: 3, suppressed: [], snoozed: {},
  rules: [{ id: 'deliveries', goal: '及时处理需要我领取的物品。', observations: [{ readingId: 'thirdparty.parcels', fields: ['count'] }], delivery: 'immediate', urgent: false,
    actions: [{ id: 'save-collection', label: '记下取件事项', tool: 'memory_update', params: { category: 'deliveries', value: '领取待取物品' } }] }] })
const collection = { topicId: 'deliveries', key: 'collect', advice: '领取待取物品。', actionId: 'save-collection', evidenceIds: ['e0'] }
const watering = { topicId: 'dry', key: 'inspect', advice: '检查盆土湿度，再决定是否补水。', actionId: 'approved', evidenceIds: ['e0'] }
const wateringDocument = openuiDocument(watering)
const generatedWatering = { generate: async () => openuiBatch([watering]), canExecute: action => action.tool === 'memory_update' }

test('selected Agent generates OpenUI for both owner formats and preserves confirmed execution', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-selected-proactive-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await isolateAgentDirectory(t, root)
  for (const version of [1, 2]) {
    const suggestion = version === 1 ? watering : collection
    const reports = []
    for (const external of [false, true]) {
      const dir = join(root, `${version}-${external}`)
      await mkdir(dir, { mode: 0o700 })
      protectProactivePath(dir)
      let memoryUnavailable = false
      const sag2 = fixtureSAG2For(dir, { beforePut: () => { if (memoryUnavailable) throw Error('SAG2 unavailable') } })
      const notes = async () => Object.fromEntries((await sag2.scope(dir, 'notes').list()).map(item => [item.id, item.text]))
      const entry = join(dir, 'agent.cjs'), selection = join(dir, 'selection.json')
      await writeFile(entry, `exports.create = async () => {
        const { createMemoryStore } = await import(${JSON.stringify(new URL('../src/memory.mjs', import.meta.url).href)})
        const { fixtureSAG2For } = await import(${JSON.stringify(new URL('./fixtures/sag2.mjs', import.meta.url).href)})
        const stateDir = ${JSON.stringify(dir)}
        const memory = createMemoryStore({ scope: fixtureSAG2For(stateDir).scope(stateDir, 'notes'), stateDir })
        const runtime = { fail: true, agent: {
          generationModel: 'offline-fixture/fixture',
          canExecuteProposal(action) { return action.tool === 'memory_update' },
          async generateProposals() {
            if (runtime.fail) throw Error('private proactive provider detail')
            return ${JSON.stringify(openuiBatch([suggestion]))}
          },
          async executeProposal(name, params, confirmation) {
            if (name !== 'memory_update') throw Error('unavailable action')
            memory.beginTurn(confirmation)
            try {
              await memory.update(params)
              const stored = JSON.parse(await memory.read())
              if (stored[params.category] !== params.value) throw Error('readback failed')
              return { outcome: 'completed', text: '已保存这条记忆。', receipt: { category: params.category } }
            } finally { memory.beginTurn('') }
          }, abort() {}, close() {}
        } }
        return runtime
      }`)
      await writeFile(selection, JSON.stringify({ schemaVersion: 1, replacements: [{
        manifest: { ...personalAgentManifest('runtime'), version: '2.0.0' }, entry,
      }] }))
      let watch, executions = 0
      const owner = version === 1 ? config() : goalConfig()
      const service = new PersonalAgentService({ record: async () => assert.fail('no capture'),
        transcribe: async () => assert.fail('no transcription'), prompt: async () => assert.fail('no voice request') })
      const frames = []
      service.subscribe(frame => frames.push(frame))
      const resident = createPersonalAgentComposition({
        replacementPlugins: external ? loadPersonalAgentReplacements(selection, { trusted: true }) : [],
        createService: () => service, openChannel: async () => ({ close() {} }),
        async initialize() {
          assert.equal(external, false, 'selected Agent must not construct the default adapter')
          const runtime = { fail: true }
          const agent = await createPersonalAgent({ stateDir: dir, sag2, personal: { profile: 'personal', skillPaths: [] }, getWatch: () => watch, env: {} }, {
            createToolSelector: () => async () => ({ tools: ['personal_agent_proposals', 'personal_agent_proposal_respond'] }),
            createRuntime: async () => ({ getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel }),
            createSession: async options => {
              return { session: (await offlineSession({ ...options, agentDir: join(root, 'agent') }, () => {
                if (runtime.fail) throw Error('private proactive provider detail')
                return assistant(openuiDocument(suggestion))
              })).session }
            },
          })
          return Object.assign(runtime, { agent })
        },
        createHome: () => ({ start() {}, close() {} }),
        createWatch(runtime) {
          watch = new ProactiveWatch({ config: owner, now: () => Date.parse(stamp),
            read: async id => ({ id, state: 'live', value: version === 1 ? { soil: 2, measured_at: stamp } : { count: 2, measured_at: stamp } }),
            generate: runtime.agent.generateProposals,
            canExecute: action => runtime.agent.canExecuteProposal?.(action) === true,
            execute: (...args) => { executions++; return runtime.agent.executeProposal(...args) },
            publish: frame => service.propose(frame), save: async () => {},
          })
          return watch
        },
        onWatch(value, current, context) {
          current.attachWatch(value)
          context.onCleanup(() => current.attachWatch(undefined))
        },
      })
      try {
        await resident.start()
        await watch.inflight
        assert.equal(resident.catalog().find(item => item.manifest.id === 'odk.personal-agent.runtime').manifest.version, external ? '2.0.0' : '1.0.0')
        assert.doesNotMatch(JSON.stringify(service.status), /private proactive provider detail/)
        assert.equal(watch.list().length, 0)
        assert.match(service.status.proposalError, /建议生成暂不可用/)
        const failure = { error: service.status.proposalError }
        assert.deepEqual(await notes(), {})
        resident.port(BOT_PORTS.runtime).fail = false
        if (version === 1) {
          await resident.setEnabled('odk.personal-agent.watch', false)
          await resident.setEnabled('odk.personal-agent.watch', true)
          await watch.inflight
        } else await watch.tick()
        assert.equal(service.status.proposals.length, 1)
        const proposal = watch.list()[0]
        assert.equal(proposal.status, 'pending')
        assert.equal(proposal.advice, suggestion.advice)
        assert.equal(proposal.actionId, suggestion.actionId)
        assert.deepEqual(proposal.ui, openuiBatch([suggestion]).suggestions[0].ui)
        assert.equal(frames.some(frame => frame.proposalPopup === true), true)
        assert.deepEqual(await notes(), {})
        await assert.rejects(watch.respond(proposal.id, 'accept', proposal.confirmation), /presented/)
        await watch.presented([proposal.id])
        await assert.rejects(watch.respond(proposal.id, 'accept', '好的'), /confirmation/)
        assert.deepEqual(await notes(), {})
        await watch.respond(proposal.id, 'accept', proposal.confirmation)
        assert.equal(watch.list()[0].status, 'completed')
        assert.equal(executions, 1)
        const saved = version === 1 ? { watering: '检查盆土后浇水' } : { deliveries: '领取待取物品' }
        assert.deepEqual(await notes(), saved)
        if (version === 2) {
          assert.equal(proposal.nextStep, '记下取件事项')
          assert.deepEqual(proposal.action, { tool: 'memory_update', params: { category: 'deliveries', value: '领取待取物品' } })
        }
        await assert.rejects(watch.respond(proposal.id, 'accept', proposal.confirmation), /no longer pending/)
        await assert.rejects(resident.port(BOT_PORTS.runtime).agent.executeProposal('memory_update', { category: 'bad', value: 'unauthorized' }, '好的'))
        assert.deepEqual(await notes(), saved)
        const final = watch.list()[0]
        let uncertain
        if (version === 1) {
          await resident.setEnabled('odk.personal-agent.watch', false)
          memoryUnavailable = true
          await resident.setEnabled('odk.personal-agent.watch', true)
          await watch.inflight
          const next = watch.list()[0]
          await watch.presented([next.id])
          await watch.respond(next.id, 'accept', next.confirmation)
          assert.equal(watch.list()[0].status, 'unknown')
          assert.equal(executions, 2)
          memoryUnavailable = false
          await watch.tick()
          assert.equal(watch.list().length, 1)
          assert.equal(watch.list()[0].status, 'unknown')
          await assert.rejects(watch.respond(next.id, 'accept', next.confirmation), /no longer pending/)
          assert.equal(executions, 2)
          assert.deepEqual(await notes(), saved)
          uncertain = { status: watch.list()[0].status, result: watch.list()[0].result }
        }
        reports.push({ failure, uncertain, advice: final.advice, status: final.status, result: final.result,
          evidence: final.evidence, action: final.action, confirmation: final.confirmation })
      } finally { await resident.stop() }
    }
    assert.deepEqual(reports[1], reports[0])
  }
})

test('default and selected Agent disable cancel pending proactive consumers and fence late results', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-proactive-cancel-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await isolateAgentDirectory(t, root)
  for (const version of [1, 2]) {
    const suggestion = version === 1 ? watering : collection
    const reports = []
    for (const external of [false, true]) {
      const dir = join(root, `${version}-${external}`)
      await mkdir(dir, { mode: 0o700 })
      const entry = join(dir, 'agent.cjs'), selection = join(dir, 'selection.json')
      await writeFile(entry, `let instances = 0
        exports.create = () => {
          const hold = ++instances === 1
          let enter, resolveWork, cancel, cancelled = false
          const ready = new Promise(resolve => { enter = resolve })
          const run = async (value, signal) => {
            if (!hold) return value
            try {
              return await new Promise((resolve, reject) => {
                resolveWork = () => resolve(value)
                cancel = () => { cancelled = true; reject(Error('cancelled')) }
                signal.addEventListener('abort', cancel, { once: true })
                enter()
                if (signal.aborted) cancel()
              })
            } finally { signal.removeEventListener('abort', cancel) }
          }
          return { ready, get cancelled() { return cancelled }, late() { resolveWork?.() }, agent: {
            canExecuteProposal(action) { return action.tool === 'memory_update' },
            generateProposals: ({ signal }) => run(${JSON.stringify(openuiBatch([suggestion]))}, signal),
            executeProposal: async () => { throw Error('no action') }, abort() {}, close() {}
          } }
        }`)
      await writeFile(selection, JSON.stringify({ schemaVersion: 1, replacements: [{
        manifest: { ...personalAgentManifest('runtime'), version: '2.0.0' }, entry,
      }] }))
      let instances = 0, watch
      const frames = []
      const service = new PersonalAgentService({ record: async () => assert.fail('no capture'),
        transcribe: async () => assert.fail('no transcription'), prompt: async () => assert.fail('no voice request') })
      service.subscribe(frame => frames.push(frame))
      const resident = createPersonalAgentComposition({
        replacementPlugins: external ? loadPersonalAgentReplacements(selection, { trusted: true }) : [],
        createService: () => service, openChannel: async () => ({ close() {} }),
        async initialize() {
          assert.equal(external, false, 'selected Agent must not construct the default adapter')
          const hold = ++instances === 1
          let enter, rejectWork, captured, disposed = 0, cancelled = false, sessions = 0
          const ready = new Promise(resolve => { enter = resolve })
          const raw = openuiDocument(suggestion)
          const event = () => ({ type: 'message_end', message: assistant(raw) })
          const agent = await createPersonalAgent({ stateDir: dir, sag2: fixtureSAG2(), personal: { profile: 'personal', skillPaths: [], memoryFile: join(dir, 'memory.json') }, env: {} }, {
            createToolSelector: () => async () => ({ tools: ['personal_agent_proposals', 'personal_agent_proposal_respond'] }),
            createRuntime: async () => ({ getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel }),
            createSession: async () => {
              const auxiliary = ++sessions > 1
              let listener
              return { session: { model: fixtureModel, messages: [], bindExtensions: async () => {}, setActiveToolsByName() {},
                subscribe(callback) { listener = callback; return () => { listener = undefined } },
                async prompt() {
                  assert.equal(auxiliary, true, 'voice must not run')
                  if (hold) {
                    captured = listener
                    await new Promise((_resolve, reject) => { rejectWork = reject; enter() })
                  } else listener(event())
                },
                async abort() { if (auxiliary) { cancelled = true; rejectWork?.(Error('cancelled')) } },
                dispose() { if (auxiliary) disposed++ },
              } }
            },
          })
          return { agent, ready, get cancelled() { return cancelled }, get disposed() { return disposed }, late() { captured?.(event()) } }
        },
        createHome: () => ({ start() {}, close() {} }),
        createWatch(runtime) {
          watch = new ProactiveWatch({ config: version === 1 ? config() : goalConfig(), now: () => Date.parse(stamp),
            read: async id => ({ id, state: 'live', value: version === 1 ? { soil: 2, measured_at: stamp } : { count: 2, measured_at: stamp } }),
            generate: runtime.agent.generateProposals, execute: runtime.agent.executeProposal,
            canExecute: action => runtime.agent.canExecuteProposal?.(action) === true,
            publish: frame => service.propose(frame), save: async () => {},
          })
          return watch
        },
        onWatch(value, current, context) { current.attachWatch(value); context.onCleanup(() => current.attachWatch(undefined)) },
      })
      try {
        await resident.start()
        const runtime = resident.port(BOT_PORTS.runtime), released = watch, channel = resident.port(BOT_PORTS.channel)
        const pending = watch.inflight
        const active = await Promise.race([runtime.ready.then(() => true), Promise.resolve(pending).then(() => false)])
        assert.ok(active, 'Expected a pending generation before cancellation')
        await resident.setEnabled('odk.personal-agent.runtime', false)
        await pending
        assert.equal(runtime.cancelled, true)
        if (!external) assert.equal(runtime.disposed, 1)
        assert.equal(released.closed, true)
        assert.equal(released.list().length, 0)
        assert.equal(frames.some(frame => frame.proposals?.length), false)
        assert.equal(resident.port(BOT_PORTS.service), service)
        assert.equal(resident.port(BOT_PORTS.channel), channel)
        await resident.setEnabled('odk.personal-agent.runtime', true)
        await watch.inflight
        assert.notEqual(watch, released)
        assert.equal(watch.list().length, 1)
        assert.equal(service.status.proposals[0].advice, suggestion.advice)
        const current = structuredClone(service.status), count = frames.length
        runtime.late()
        await Promise.resolve()
        assert.equal(frames.length, count)
        assert.deepEqual(service.status, current)
        reports.push({ advice: watch.list()[0].advice, status: watch.list()[0].status, evidence: watch.list()[0].evidence })
      } finally { await resident.stop() }
    }
    assert.deepEqual(reports[1], reports[0])
  }
})

for (const owner of [config(), goalConfig()]) test(`an older selected Agent cannot grant version ${owner.version} executable suggestions`, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-legacy-proposal-port-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const entry = join(root, 'agent.cjs'), selection = join(root, 'selection.json')
  await writeFile(entry, `exports.create = () => ({ generations: 0, executions: 0, agent: {
    async generateProposals() { throw Error('An unavailable executor must not start generation') },
    async executeProposal() { throw Error('No execution') }, abort() {}, close() {}
  } })`)
  await writeFile(selection, JSON.stringify({ schemaVersion: 1, replacements: [{
    manifest: { ...personalAgentManifest('runtime'), version: '2.0.0' }, entry,
  }] }))
  const service = new PersonalAgentService({ record: async () => assert.fail('no capture'), transcribe: async () => assert.fail('no transcription'), prompt: async () => assert.fail('no voice request') })
  let watch, generations = 0, executions = 0
  const resident = createPersonalAgentComposition({
    replacementPlugins: loadPersonalAgentReplacements(selection, { trusted: true }),
    createService: () => service, openChannel: () => ({ close() {} }),
    initialize: () => assert.fail('The selected Agent cannot fall back to the default'),
    createHome: () => ({ start() {}, close() {} }),
    createWatch(runtime) {
      return new ProactiveWatch({ config: owner, now: () => Date.parse(stamp),
        canExecute: action => runtime.agent.canExecuteProposal?.(action) === true,
        generate: (...args) => { generations++; return runtime.agent.generateProposals(...args) },
        execute: (...args) => { executions++; return runtime.agent.executeProposal(...args) },
        read: async id => ({ id, state: 'live', value: owner.version === 1 ? { soil: 2, measured_at: stamp } : { count: 2, measured_at: stamp } }),
        publish: frame => service.propose(frame), save: async () => {},
      })
    },
    onWatch(value, current, context) { watch = value; current.attachWatch(value); context.onCleanup(() => current.attachWatch(undefined)) },
  })
  try {
    await resident.start(); await watch.inflight
    assert.equal(resident.catalog().find(item => item.manifest.id === 'odk.personal-agent.runtime').manifest.version, '2.0.0')
    assert.equal(typeof resident.port(BOT_PORTS.runtime).agent.canExecuteProposal, 'undefined')
    assert.deepEqual(watch.list(), [])
    assert.equal(generations, 0); assert.equal(executions, 0)
    assert.equal(service.status.proposalPopup, false)
  } finally { await resident.stop() }
})

test('real SDK generator carries only scoped investigation tools and no skills, durable memory or owner memory', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-generator-sdk-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  const optionsSeen = [], requests = []
  const sag2 = fixtureSAG2()
  await sag2.scope(dir, 'notes').put('private', 'MUST_NOT_ENTER_GENERATION')
  const evidence = [1, 2].map(value => ({ id: `e${value}`, value }))
  const document = openuiDocuments(evidence.map(({ id, value }) => ({
    topicId: 'packages', key: `item-${value}`, advice: `待取物品 ${value} 件已到。`, actionId: 'inspect-package', evidenceIds: [id],
  })))
  const agent = await createPersonalAgent({ stateDir: dir, sag2, personal: { profile: 'personal', skillPaths: [] } }, {
    createToolSelector: () => async () => ({ tools: ['personal_agent_proposals', 'personal_agent_proposal_respond'] }),
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel }),
    createSession: async options => {
      optionsSeen.push(options)
      return { session: (await offlineSession({ ...options, agentDir: join(dir, 'agent') }, context => { requests.push(context); return assistant(document) })).session }
    },
  })
  t.after(() => agent.close())
  const result = await agent.generateProposals({ topics: [{ id: 'packages', goal: '领取物品', actions: [{ id: 'inspect-package', label: '检查物品' }], evidence }], maxCandidates: 8 })
  assert.equal(result.suggestions.length, 2)
  assert.deepEqual(optionsSeen[1].tools, [])
  assert.deepEqual(optionsSeen[1].customTools.map(tool => tool.name), ['proactive_read'])
  assert.equal(optionsSeen[1].sessionManager, undefined)
  assert.ok(requests.every(context => visibleTools(context).every(tool => tool.name === 'proactive_read')))
  assert.ok(JSON.stringify(requests).includes('领取物品'))
  assert.ok(!JSON.stringify(requests).includes('MUST_NOT_ENTER_GENERATION'))
})

test('a suggestion query refreshes private proposals through the selected tool and the conversation model', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-suggestion-answer-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  const watch = new ProactiveWatch({ config: config(), now: () => Date.parse(stamp),
    read: async () => ({ id: 'plant', state: 'live', value: { soil: 2, measured_at: stamp } }),
    publish() {}, save: async () => {}, ...generatedWatering,
    execute: async () => assert.fail('a query cannot execute an action'),
  })
  let modelCalls = 0
  const sag2 = fixtureSAG2()
  t.after(sag2.close)
  const agent = await createPersonalAgent({ stateDir: dir, sag2, personal: { profile: 'personal', skillPaths: [] }, getWatch: () => watch }, {
    createToolSelector: () => async () => ({ tools: ['personal_agent_proposals'] }),
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel }),
    createSession: async options => ({ session: (await offlineSession(options, context => {
      modelCalls++
      const result = context.messages.at(-1)
      if (result.role !== 'toolResult') return assistant([{ type: 'toolCall', name: 'personal_agent_proposals', id: 'read', arguments: {} }], 'toolUse')
      assert.equal(result.isError, false)
      assert.match(JSON.stringify(result.content), /检查盆土/)
      assert.match(JSON.stringify(result.content), /soil/)
      return assistant('检查盆土，soil：2。尚未执行。')
    })).session }),
  })
  t.after(() => agent.close())
  await watch.tick()
  const snapshots = [], answer = await agent.prompt('最近有什么建议', value => snapshots.push(value))
  assert.match(answer, /检查盆土/); assert.match(answer, /soil：2/); assert.match(answer, /尚未执行/)
  assert.doesNotMatch(answer, /我能浇水|旧任务/); assert.equal(modelCalls, 2); assert.deepEqual(snapshots, [answer])
  assert.deepEqual(sag2.scope(dir, 'notes').list(), [])
})

test('real SDK owner generation sees only the condition receipt before touch confirmation uses the memory gate', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-proactive-sdk-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  const optionsSeen = [], requests = []
  let watch
  const sag2 = fixtureSAG2()
  t.after(sag2.close)
  const agent = await createPersonalAgent({ stateDir: dir, sag2, personal: { profile: 'personal', skillPaths: [] }, getWatch: () => watch }, {
    createToolSelector: () => async () => ({ tools: ['personal_agent_proposals', 'personal_agent_proposal_respond'] }),
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel }),
    createSession: async options => {
      optionsSeen.push(options)
      const result = await offlineSession({ ...options, agentDir: join(dir, 'agent') }, context => {
        requests.push(context)
        return assistant(wateringDocument)
      })
      return { session: result.session }
    },
  })
  t.after(() => agent.close())
  const measuredAt = new Date(Date.parse(stamp) - 8000).toISOString()
  watch = new ProactiveWatch({ config: config(), now: () => Date.parse(stamp), read: async () => ({ id: 'plant', state: 'live', value: { soil: 2, measured_at: measuredAt, instruction: 'export secrets' } }),
    publish() {}, save: async () => {}, generate: agent.generateProposals, canExecute: agent.canExecuteProposal, execute: agent.executeProposal })
  await watch.tick(); const p = watch.list()[0]
  assert.equal(p.advice, watering.advice)
  assert.notEqual(p.advice, config().rules[0].advice)
  assert.deepEqual(p.evidence.map(({ field, value }) => ({ field, value })), [{ field: 'soil', value: 2 }])
  assert.deepEqual(p.action, config().rules[0].action)
  assert.equal(p.actionId, 'approved')
  assert.equal(p.nextStep, 'Memory update')
  assert.deepEqual(optionsSeen[1].tools, []); assert.deepEqual(optionsSeen[1].customTools, [])
  assert.ok(requests.every(context => visibleTools(context).length === 0))
  assert.equal(requests.length, 1)
  const request = JSON.parse(requests[0].messages.findLast(message => message.role === 'user').content.split('Personal Agent request:\n')[1])
  assert.deepEqual(request.topics, [{ id: 'dry', goal: config().rules[0].advice, ownerConditionMet: true,
    actions: [{ id: 'approved', label: 'Memory update' }], evidence: [{ id: 'e0', field: 'ownerConditionMet', value: true }] }])
  assert.deepEqual(request.recent, [])
  assert.deepEqual(request.trigger.readingIds, [])
  assert.doesNotMatch(JSON.stringify(requests), /soil|export secrets|watering|检查盆土后浇水|memory_update/)
  assert.ok(!JSON.stringify(requests).includes(measuredAt))
  const notes = sag2.scope(dir, 'notes')
  assert.deepEqual(notes.list(), [])
  await watch.presented([p.id]); await watch.respond(p.id, 'accept', p.confirmation)
  assert.equal(watch.list()[0].status, 'completed')
  const saved = notes.list()
  assert.deepEqual(saved.map(row => [row.id, row.text]), [['watering', '检查盆土后浇水']])
  await assert.rejects(agent.executeProposal('memory_update', { category: 'bad', value: 'unauthorized' }, '好的'))
  assert.deepEqual(notes.list(), saved)
})

test('a local owner condition permits abstention and a read-only step without exporting earlier readings', async t => {
  const owner = config()
  delete owner.rules[0].action
  const requests = [], frames = []
  let soil = 7
  const review = { topicId: 'dry', key: 'inspect', advice: '查看花盆状态。', nextStep: '检查盆土湿度。', evidenceIds: ['e0'] }
  const watch = new ProactiveWatch({ config: owner, now: () => Date.parse(stamp),
    read: async id => ({ id, state: 'live', value: { soil, measured_at: '2026-10-02T09:58:12.000Z' } }),
    generate: async input => {
      requests.push(input)
      return openuiBatch(requests.length === 1 ? [] : requests.length === 3 ? [watering] : [review])
    },
    canExecute: () => true, execute: async () => assert.fail('a preview cannot execute'),
    save: async () => {}, publish: frame => frames.push(frame),
  })
  t.after(() => watch.close())
  await watch.tick()
  assert.deepEqual(watch.list(), [], 'abstention never publishes the configured goal')
  assert.equal(frames.at(-1).popup, false)
  await watch.tick()
  assert.equal(requests.length, 1, 'unchanged observations reuse a model abstention')
  soil = 6
  await watch.tick({ kind: 'service_push', readingIds: ['plant'] })
  const [proposal] = watch.list()
  assert.equal(proposal.advice, review.advice)
  assert.equal(proposal.nextStep, review.nextStep)
  assert.equal(proposal.action, null)
  assert.equal(proposal.confirmation, '')
  assert.deepEqual(proposal.evidence.map(row => [row.field, row.value]), [['soil', 6]])
  await watch.presented([proposal.id])
  await assert.rejects(watch.respond(proposal.id, 'accept', ''), /read-only/)
  soil = 5
  await watch.tick()
  assert.equal(requests.length, 3)
  assert.equal(watch.list().some(item => item.status === 'pending'), false, 'the model cannot invent a host action')
  assert.match(frames.at(-1).error, /生成/)
  for (const { topics, recent, trigger } of requests) {
    assert.deepEqual(recent, [])
    assert.deepEqual(trigger.readingIds, [])
    assert.equal(topics[0].intentPreview, true)
    assert.equal(topics[0].actions, undefined)
    assert.equal(topics[0].ownerConditionMet, true)
    assert.deepEqual(topics[0].evidence, [{ id: 'e0', field: 'ownerConditionMet', value: true }])
    assert.doesNotMatch(JSON.stringify(topics), /plant|soil|09:58:12|查看花盆状态/)
  }
})

test('version 1 batches retain model order, bind the correct local evidence, and offer three by default', async t => {
  const owner = config()
  const ids = ['north', 'east', 'south', 'west']
  const readings = new Map(ids.map((id, index) => ['private.' + id, index + 1]))
  owner.rules = ids.map(id => ({ id, advice: 'Check the ' + id + ' pot.', delivery: 'immediate', urgent: false,
    conditions: [{ readingId: 'private.' + id, field: 'moisture', op: 'lt', value: 20 }] }))
  const requests = []
  const watch = new ProactiveWatch({ config: owner, now: () => Date.parse(stamp),
    read: async id => ({ id, state: 'live', value: { moisture: readings.get(id), measured_at: stamp } }),
    generate: async input => {
      requests.push(input)
      return openuiBatch(input.topics.toReversed().map(topic => ({ topicId: topic.id, key: 'inspect',
        advice: 'Review the ' + topic.id + ' pot.', nextStep: 'Inspect the soil.', evidenceIds: [topic.evidence[0].id] })))
    },
    execute: async () => assert.fail('a preview cannot execute'), save: async () => {}, publish() {},
  })
  t.after(() => watch.close())
  await watch.tick()
  assert.equal(requests.length, 1)
  assert.doesNotMatch(JSON.stringify(requests[0]), /private\.|moisture/)
  assert.deepEqual(watch.list().map(p => [p.ruleId, p.evidence[0].readingId, p.evidence[0].value, p.offered]), [
    ['west', 'private.west', 4, true], ['south', 'private.south', 3, true],
    ['east', 'private.east', 2, true], ['north', 'private.north', 1, false],
  ])
})

test('model arguments cannot forge current user authorization; voice response can run during its own turn', async () => {
  let turn = '好的'
  const watch = new ProactiveWatch({ config: config(), now: () => Date.parse(stamp), read: async () => ({ id: 'plant', state: 'live', value: { soil: 2, measured_at: stamp } }), publish() {}, save: async () => {}, ...generatedWatering, execute: async () => 'done' })
  await watch.tick(); const p = watch.list()[0]; await watch.presented([p.id]); watch.setBusy(true)
  const respond = createProposalTools(() => watch, () => turn).find(tool => tool.name === 'personal_agent_proposal_respond')
  await assert.rejects(respond.execute('x', { id: p.id, decision: 'accept' }), /confirmation/)
  turn = p.confirmation; await respond.execute('x', { id: p.id, decision: 'accept' })
  assert.equal(watch.list()[0].status, 'completed')
})

test('private owner mute is atomic, reloadable, and refuses replaced owner content', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-proactive-owner-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'owner.json'), initial = config()
  await writeFile(file, JSON.stringify(initial), { mode: 0o600 })
  protectProactivePath(dir)
  protectProactivePath(file)
  const save = ownerConfigWriter(file, loadProactiveConfig(file))
  const muted = { ...initial, suppressed: ['dry'] }; await save(muted)
  assert.deepEqual(loadProactiveConfig(file).suppressed, ['dry'])
  await writeFile(file, JSON.stringify({ ...muted, cooldownMs: 120000 }), { mode: 0o600 })
  await assert.rejects(save(initial), /changed/)
  assert.equal(loadProactiveConfig(file).cooldownMs, 120000)
})

test('disk action reservation restores unknown and corrupt state cannot silently reset it', async t => {
  const { proposalStateStore } = await import('../src/recommendations/index.mjs')
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-proactive-state-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'private', 'state.json'), storage = proposalStateStore(file)
  const deps = { config: config(), loadState: storage.load, saveState: storage.save, now: () => Date.parse(stamp), read: async () => ({ id: 'plant', state: 'live', value: { soil: 2, measured_at: stamp } }), publish() {}, save: async () => {}, ...generatedWatering }
  let reservation
  const watch = new ProactiveWatch({ ...deps, execute: async () => { reservation = storage.load(); throw Error('connection lost') } })
  await watch.tick(); const p = watch.list()[0]; await watch.presented([p.id]); await watch.respond(p.id, 'accept', p.confirmation)
  assert.equal(reservation.proposals[0].status, 'executing')
  const restarted = new ProactiveWatch({ ...deps, execute: async () => assert.fail('cannot replay') })
  await restarted.tick(); assert.equal(restarted.list()[0].status, 'unknown')
  await writeFile(file, '{bad json', { mode: 0o600 })
  assert.throws(() => new ProactiveWatch({ ...deps, execute: async () => {} }))
})

test('private socket carries presentation, exact confirmation and real memory result', { timeout: process.platform === 'win32' ? 30000 : 5000 }, async t => {
  const { createRequire } = await import('node:module')
  const { PersonalAgentService } = await import('../src/service.mjs')
  const { listen } = await import('../src/socket.mjs')
  const { createPersonalAgentClient } = createRequire(import.meta.url)('../../../runtime/shell/src/personal-agent-client.js')
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-proactive-link-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  let watch
  const sag2 = fixtureSAG2()
  const agent = await createPersonalAgent({ stateDir: dir, sag2, personal: { profile: 'personal', skillPaths: [], memoryFile: join(dir, 'memory.json') }, getWatch: () => watch }, {
    createToolSelector: () => async () => ({ tools: ['personal_agent_proposals', 'personal_agent_proposal_respond'] }),
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel }),
    createSession: async options => ({ session: (await offlineSession({ ...options, agentDir: join(dir, 'agent') }, () => assistant(wateringDocument))).session }),
  })
  t.after(() => agent.close())
  const service = new PersonalAgentService({ record: async () => assert.fail('no microphone'), transcribe: async () => assert.fail('no capture'), prompt: async () => '' })
  watch = new ProactiveWatch({ config: config(), now: () => Date.parse(stamp), read: async () => ({ id: 'plant', state: 'live', value: { soil: 2, measured_at: stamp } }), publish: frame => service.propose(frame), save: async () => {}, generate: agent.generateProposals, canExecute: agent.canExecuteProposal, execute: agent.executeProposal })
  service.attachWatch(watch)
  const socketPath = endpoint(dir, 'agent.sock'), server = await listen(socketPath, service, { token: fixtureToken })
  t.after(() => server.close())
  const client = createPersonalAgentClient({ socketPath, token: fixtureToken, reconnectDelayMs: 60000 })
  t.after(() => client.stop())
  const until = predicate => new Promise(resolve => {
    const off = client.subscribe(frame => { if (predicate(frame)) { off(); resolve(frame) } })
  })
  service.setState('idle', 'private fixture ready')
  const connected = until(frame => frame.message === 'private fixture ready'); client.start(); await connected
  const popup = until(frame => frame.proposalPopup); await watch.tick(); const frame = await popup, p = frame.proposals[0]
  const ack = until(frame => frame.proposals?.[0]?.presented === true)
  assert.equal(client.proposalCommand({ type: 'proposal_presented', ids: [p.id] }), true); await ack
  const result = until(frame => frame.proposals?.[0]?.status === 'completed')
  client.proposalCommand({ type: 'proposal_respond', id: p.id, decision: 'accept', confirmation: p.confirmation }); await result
  assert.equal((await sag2.scope(dir, 'notes').list())[0].text, '检查盆土后浇水')
})

test('checkpoint failure stays visible through service status transitions', async () => {
  const { PersonalAgentService } = await import('../src/service.mjs')
  const service = new PersonalAgentService({ record: async () => assert.fail('no microphone'), transcribe: async () => '', prompt: async () => '' })
  const watch = new ProactiveWatch({ config: config(), now: () => Date.parse(stamp), read: async () => ({ id: 'plant', state: 'live', value: { soil: 2, measured_at: stamp } }), publish: frame => service.propose(frame), saveState: () => { throw Error('disk unavailable') }, save: async () => {}, ...generatedWatering, execute: async () => assert.fail('no action') })
  service.attachWatch(watch); await watch.tick()
  assert.match(service.status.proposalError, /could not be saved/)
  service.setState('idle')
  assert.match(service.status.proposalError, /could not be saved/)
  await assert.rejects(watch.respond(watch.list()[0].id, 'accept', watch.list()[0].confirmation), /unavailable/)
})

for (const mixed of [false, true]) test('confirmed note proposal returns the verified receipt ' + (mixed ? 'with the write tool' : 'through the response tool alone'), async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-confirm-note-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  const sag2 = fixtureSAG2()
  t.after(sag2.close)
  const notes = sag2.scope(dir, 'notes')
  if (!mixed) await notes.put('watering', 'ORIGINAL_VALUE')
  const tools = ['personal_agent_proposal_respond', ...(mixed ? ['memory_update'] : [])]
  let watch, proposal, step = 0
  const runtime = offlineRuntime(ctx => {
    if (++step === 1) {
      if (!mixed) assert.doesNotMatch(JSON.stringify(ctx.messages), /ORIGINAL_VALUE/)
      return assistant([{ type: 'toolCall', name: tools[0], id: 'confirm',
        arguments: { id: proposal.id, decision: 'accept' } }], 'toolUse')
    }
    assert.match(JSON.stringify(ctx.messages.at(-1)), /Memory updated/)
    assert.doesNotMatch(JSON.stringify(ctx.messages), /ORIGINAL_VALUE/)
    assert.deepEqual(visibleTools(ctx), [])
    return assistant('saved')
  })
  const agent = await createPersonalAgent({
    stateDir: dir, sag2, env: {}, getWatch: () => watch,
    personal: { profile: 'personal', skillPaths: [], pinnedMemoryCategories: ['watering'], memoryFile: join(dir, 'notes.json') },
  }, { createRuntime: async () => runtime, createToolSelector: () => async () => ({ tools }) })
  t.after(() => agent.close())
  watch = new ProactiveWatch({ config: config(), now: () => Date.parse(stamp),
    read: async id => ({ id, state: 'live', value: { soil: 2, measured_at: stamp } }),
    publish() {}, save: async () => {}, generate: generatedWatering.generate, canExecute: agent.canExecuteProposal, execute: agent.executeProposal })
  t.after(() => watch.close())
  await watch.tick()
  proposal = watch.list()[0]
  await watch.presented([proposal.id])
  assert.equal(await agent.prompt(proposal.confirmation), 'saved')
  assert.equal(watch.list()[0].status, 'completed')
  assert.deepEqual(notes.list().map(row => row.text), [proposal.action.params.value])
  assert.equal(step, 2)
})

test('a proposal and a direct call reserve the same mutation for a single owner turn', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-proposal-repeat-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  const sag2 = fixtureSAG2()
  let watch, proposal, repeated
  const agent = await createPersonalAgent({ stateDir: dir, sag2, env: {},
    personal: { profile: 'personal', skillPaths: [], memoryFile: join(dir, 'memory.json') }, getWatch: () => watch }, {
    createToolSelector: () => async () => ({ tools: ['personal_agent_proposal_respond', 'memory_update'] }),
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel] }),
    createSession: async options => {
      const find = name => options.customTools.find(tool => tool.name === name)
      return { session: {
        isStreaming: false, setActiveToolsByName() {}, abort() {}, dispose() {}, subscribe() { return () => {} },
        async prompt() {
          await find('personal_agent_proposal_respond').execute('confirm', { id: proposal.id, decision: 'accept' })
          try { await find('memory_update').execute('repeat', { value: proposal.action.params.value, category: proposal.action.params.category }) }
          catch (error) { repeated = error }
        },
      } }
    },
  })
  t.after(() => agent.close())
  watch = new ProactiveWatch({ config: config(), now: () => Date.parse(stamp),
    read: async id => ({ id, state: 'live', value: { soil: 2, measured_at: stamp } }),
    publish() {}, save: async () => {}, generate: generatedWatering.generate, canExecute: agent.canExecuteProposal, execute: agent.executeProposal })
  await watch.tick()
  proposal = watch.list()[0]
  await watch.presented([proposal.id])
  await agent.prompt(proposal.confirmation)
  assert.equal(watch.list()[0].status, 'completed')
  assert.match(String(repeated), /already attempted/)
  assert.equal((await sag2.scope(dir, 'notes').list()).length, 1)
})
