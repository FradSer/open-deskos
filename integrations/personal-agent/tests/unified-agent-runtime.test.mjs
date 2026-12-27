import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPersonalAgent, sessionAdapter } from '../src/agent.mjs'
import { assistant, fixtureModel } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'

test('Given rejected external analysis When prompted Then no recovery or turn authority starts', async () => {
  const events = []
  const adapter = sessionAdapter({ isStreaming: false, recover: async () => events.push('recover'),
    subscribe: () => () => {}, prompt: async () => events.push('prompt'), abort() {}, dispose() {} }, {
    prepareTurn: async () => { events.push('select'); throw Error('analysis unavailable') },
    beginTurn: text => events.push(text ? 'grant' : 'clear'), context: async () => { events.push('memory'); return '' },
  })
  await assert.rejects(adapter.prompt('external request'), /analysis unavailable/)
  assert.deepEqual(events, ['select', 'clear'])
})

test('Given accepted analysis When prompted Then recovery follows judgment and cleanup clears authority', async () => {
  const events = []
  const adapter = sessionAdapter({ isStreaming: false, recover: async () => events.push('recover'),
    subscribe: () => () => {}, prompt: async () => events.push('prompt'), abort() {}, dispose() {} }, {
    prepareTurn: async () => { events.push('select'); return { context: 'selected' } },
    beginTurn: text => events.push(text ? 'grant' : 'clear'), context: async () => { events.push('memory'); return '' },
  })
  await adapter.prompt('external request')
  assert.deepEqual(events, ['select', 'recover', 'grant', 'memory', 'prompt', 'clear'])
})

test('Given canonical or legacy browser declaration When composed Then tools and bundled Skill activate together', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-unified-runtime-')))
  await isolateAgentDirectory(t, root)
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const source of ['absent', 'canonical', 'legacy']) {
    const browser = { executablePath: '/nonexistent/odk-test-browser' }
    let options
    const active = []
    const bot = await createPersonalAgent({ stateDir: join(root, source), env: {}, personal: {
      profile: 'personal', memoryFile: join(root, `${source}.json`), skillPaths: [],
      ...(source === 'canonical' ? { capabilities: { browser } } : source === 'legacy' ? { browser } : {}),
    } }, {
      createRuntime: async () => ({ getAvailable: async () => [fixtureModel] }),
      createToolSelector: () => async () => ({ tools: ['browser_read', 'browser_open'] }),
      createSession: async value => { options = value; return { session: { model: fixtureModel, isStreaming: false,
        setActiveToolsByName: names => active.push(names), subscribe: () => () => {}, prompt: async () => {}, abort() {}, dispose() {} } } },
    })
    try {
      const expected = source === 'absent' ? 0 : 7
      assert.equal(options.customTools.filter(tool => tool.name.startsWith('browser_')).length, expected)
      assert.equal(options.resourceLoader.getSkills().skills.filter(skill => skill.name === 'browser').length, expected ? 1 : 0)
      await bot.prompt('Read a public page.')
      assert.equal(active.some(names => names.includes('browser_read')), expected > 0)
      assert.deepEqual(active.at(-1), ['codemode'])
    } finally { await bot.close() }
  }
})

test('Given host admission When children start Then no child selector is created and each gets a private capability runtime', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-unified-child-')))
  await isolateAgentDirectory(t, root)
  let bot
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  let routers = 0
  const sessions = []
  bot = await createPersonalAgent({ stateDir: join(root, 'state'), env: {}, personal: {
    profile: 'personal', memoryFile: join(root, 'notes.json'), skillPaths: [],
    capabilities: { browser: { executablePath: '/nonexistent/odk-test-browser' } }, agentPlugins: { enabled: ['subagents'] },
  } }, {
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel] }),
    createToolSelector: () => { routers++; return async () => assert.fail('host-admitted children do not classify owner input') },
    createSession: async options => {
      const prompts = []
      let listener
      sessions.push({ options, prompts })
      return { session: { model: fixtureModel, isStreaming: false, setActiveToolsByName() {}, subscribe: receive => { listener = receive; return () => { listener = undefined } },
        prompt: async text => { prompts.push(text); listener?.({ type: 'message_end', message: assistant('Inspected the supplied report.') }) }, abort() {}, dispose() {} } }
    },
  })
  const first = bot.agentTasks.start({ request: 'Inspect supplied report A.' })
  const second = bot.agentTasks.start({ request: 'Inspect supplied report B.' })
  assert.equal((await bot.agentTasks.wait(first.taskId)).state, 'finished')
  assert.equal((await bot.agentTasks.wait(second.taskId)).state, 'finished')
  assert.equal(routers, 1)
  assert.equal(sessions.length, 3)
  assert.equal(new Set(sessions.map(({ options }) => options.cwd)).size, 3)
  for (const { options, prompts } of sessions.slice(1)) {
    assert.equal(options.customTools.filter(tool => tool.name.startsWith('browser_')).length, 7)
    assert(!options.customTools.some(tool => tool.name.startsWith('didi_') || tool.name === 'agent_start'))
    assert.match(prompts[0], /Available tools for this turn:/)
  }
})

test('preparation and legacy answer hooks cannot shortcut the owner generation', async () => {
  let receive
  const adapter = sessionAdapter({
    subscribe(cb) { receive = cb; return () => {} },
    async prompt() { receive({ type: 'message_end', message: assistant('Model response.') }) },
  }, {
    beginTurn() {},
    prepareTurn: async () => ({ context: 'Current analysis', answer: 'Legacy shortcut' }),
    answer: async () => 'Legacy answer',
  })
  assert.equal(await adapter.prompt('Current request'), 'Model response.')
})
