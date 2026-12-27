import { SessionManager } from '@earendil-works/pi-coding-agent'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPersonalAgent } from '../src/agent.mjs'

import { assistant, fixtureModel, offlineSession, offlineRuntime, until } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'

const repository = fileURLToPath(new URL('../../..', import.meta.url))

for (const profile of ['coding', 'personal']) {
  test(profile + ' production entry enforces selected tools in the real SDK', async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-tool-sdk-')))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await isolateAgentDirectory(t, dir)
    const requests = []
    const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\odk-plant-${process.pid}-${profile}` : join(dir, 'desk.sock')
    const tokenFile = join(dir, 'channel.token')
    await writeFile(tokenFile, 'fixture-channel-token')
    const server = net.createServer(client => {
      let buffer = ''
      client.on('error', () => {})
      client.on('data', chunk => {
        buffer += chunk
        while (buffer.includes('\n')) {
          const end = buffer.indexOf('\n')
          const request = JSON.parse(buffer.slice(0, end))
          buffer = buffer.slice(end + 1)
          if (!request.command) continue // Windows channel authentication frame.
          requests.push(request)
          const value = request.command === 'list'
            ? { readings: [{ id: 'odk.tile.hydra', label: 'Hydra plants', kind: 'tile' }] }
            : { reading: { id: request.readingId, state: 'live', value: { plants: [{ soilPercent: requests.length }] } } }
          client.write(JSON.stringify({ v: 1, id: request.id, ok: true, ...value }) + '\n')
        }
      })
    })
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(endpoint, resolve) })
    t.after(() => new Promise(resolve => server.close(resolve)))
    const savedChannel = { ODK_DATA_SOCKET: process.env.ODK_DATA_SOCKET, ODK_CHANNEL_TOKEN_FILE: process.env.ODK_CHANNEL_TOKEN_FILE }
    process.env.ODK_DATA_SOCKET = endpoint
    process.env.ODK_CHANNEL_TOKEN_FILE = tokenFile
    t.after(() => { for (const [key, value] of Object.entries(savedChannel)) { if (value === undefined) delete process.env[key]; else process.env[key] = value } })
    const savedTargets = process.env.ODK_TASK_TARGETS_FILE
    delete process.env.ODK_TASK_TARGETS_FILE
    t.after(() => { if (savedTargets !== undefined) process.env.ODK_TASK_TARGETS_FILE = savedTargets })
    let selected, guardedTools
    const events = [], states = []
    const agent = await createPersonalAgent({ stateDir: dir, workspace: repository, personal: { profile, skillPaths: [], memoryFile: join(dir, 'memory.json') } }, {
      createToolSelector: () => async input => {
        events.push('select')
        states.push(input)
        return { tools: selected }
      },
      createRuntime: async () => ({ getAvailable: async () => [fixtureModel] }),
      createSession: async options => {
        guardedTools = options.customTools
        assert.equal(new Set(guardedTools.map(tool => tool.name)).size, guardedTools.length, 'each capability must be registered once')
        const legacy = SessionManager.create(options.cwd, options.legacyDirectory)
        legacy.appendMessage({ role: 'user', content: [{ type: 'text', text: '花今天活得怎么样了？' }], timestamp: Date.now() })
        legacy.appendMessage(assistant([{ type: 'toolCall', id: 'historical-direct', name: 'odk_data', arguments: { id: 'odk.tile.hydra' } }], 'toolUse'))
        legacy.appendMessage({ role: 'toolResult', toolCallId: 'historical-direct', toolName: 'odk_data',
          content: [{ type: 'text', text: 'Tool odk_data not found' }], isError: true, timestamp: Date.now() })
        legacy.appendMessage(assistant('之前没有读到花卉数据。'))
        return { session: (await offlineSession(options, async context => {
          events.push('pi')
          assert.doesNotMatch(JSON.stringify(context.messages), /Model-selected workflow|generation quality brief/)
          if (selected.includes('coding_targets')) {
            const targets = guardedTools.find(tool => tool.name === 'coding_targets')
            assert.deepEqual((await targets.execute('test', {})).structuredContent, { targets: [] })
            for (const name of ['coding_task_start', 'coding_task_prompt', 'coding_task_cancel', 'user_app_install']) {
              await assert.rejects(guardedTools.find(tool => tool.name === name).execute('test', {}), /unavailable/)
            }
          }
          if (selected.includes('coding_task_prompt')) await assert.rejects(guardedTools.find(tool => tool.name === 'coding_task_start').execute('test', {}), /unavailable/)
          if (selected.includes('odk_data')) {
            const result = context.messages.findLast(message => message.role === 'toolResult' && message.toolCallId === 'desk-read-' + states.length)
            if (result) {
              assert.equal(result.isError, false)
              assert.match(JSON.stringify(result.content), /soilPercent/)
              assert.match(result.content.filter(part => part.type === 'text').map(part => part.text).join('\n'), new RegExp(`"soilPercent":${requests.length}`))
              await assert.rejects(guardedTools.find(tool => tool.name === 'coding_task_start').execute('test', {}), /unavailable/)
              return assistant('offline routed response')
            }
            return assistant([{ type: 'toolCall', id: 'desk-read-' + states.length, name: 'codemode', arguments: {
              code: 'const listed = await tools.odk_data({}); text(listed); text(await tools.odk_data({id:"odk.tile.hydra"}));',
            } }], 'toolUse')
          }
          return assistant('offline routed response')
        })).session }
      },
    })
    t.after(() => agent.close())
    for (const [names, text] of [
      [['coding_targets'], '现在任务怎样了'], [['coding_task_prompt'], '继续那个 Pi 会话'],
      [['user_apps_list','coding_task_start'], '查看桌面后做个 Widget'], [[], '你好'],
      [['odk_data'], '花今天活得怎么样了？'], [['odk_data'], '再看一下'],
    ]) {
      selected = names
      assert.equal(await agent.prompt(text), 'offline routed response')
      assert.equal(states.at(-1).text, text)
      assert(states.at(-1).tools.some(tool => tool.name === 'coding_task_start'))
      assert(states.at(-1).tools.some(tool => tool.name === 'odk_data' && tool.description))
    }
    assert.equal(events.filter(event => event === 'select').length, 6)
    assert.deepEqual(requests.map(request => request.command), ['list', 'read', 'list', 'read'])
    assert.equal(states[1].history.at(-1).text, '现在任务怎样了')
    await assert.rejects(guardedTools.find(tool => tool.name === 'coding_targets').execute('late', {}), /unavailable/)
  })
}

test('a failed selection never grants a memory mutation or exposes the provider failure', async t => {
  let modelCalls = 0
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-tool-failure-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  const agent = await createPersonalAgent({ stateDir: dir, personal: { profile: 'personal', skillPaths: [], memoryFile: join(dir, 'memory.json') } }, {
    createToolSelector: () => async () => { throw Error('PRIVATE_PROVIDER_DETAIL') },
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel] }),
    createSession: async options => ({ session: (await offlineSession(options, () => { modelCalls++; return assistant('No change.') })).session }),
  })
  t.after(() => agent.close())
  const answer = await agent.prompt('记住 note：不能绕过校验')
  assert.equal(answer, 'No change.')
  assert.doesNotMatch(answer, /PRIVATE_PROVIDER_DETAIL/)
  assert.equal(modelCalls, 1)
  await assert.rejects(readFile(join(dir, 'memory.json')), { code: 'ENOENT' })
})

test('closing the agent aborts pending analysis before a memory action', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-tool-touch-close-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  let release, signal
  const confirmation = '记住 note：closed action'
  const agent = await createPersonalAgent({ stateDir: dir, personal: { profile: 'personal', skillPaths: [], memoryFile: join(dir, 'memory.json') },
    getWatch: () => ({ list: () => [{ id: 'reserved', status: 'executing', presented: true, confirmation }] }),
  }, {
    createToolSelector: () => async input => { signal = input.signal; await new Promise(resolve => { release = resolve }); return { tools: ['memory_update'] } },
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel] }),
    createSession: async options => ({ session: (await offlineSession(options, () => assert.fail('no conversation call'))).session }),
  })
  const action = assert.rejects(agent.prompt(confirmation), /abort|closed/i)
  await until(() => release, 'Analysis never started')
  await agent.close()
  assert.equal(signal.aborted, true)
  release()
  await action
  await assert.rejects(readFile(join(dir, 'memory.json')), { code: 'ENOENT' })
})

test('a hand-written capability can omit description and its pending action receives lifetime cancellation', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-tool-extension-close-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await isolateAgentDirectory(t, dir)
  const { pathToFileURL } = await import('node:url')
  const modulePath = join(dir, 'capability.mjs')
  await writeFile(modulePath, `export let signal;
export default async () => [{ name: 'reviewed_pending', label: 'Reviewed pending',
parameters: { type: 'object', properties: {}, additionalProperties: false },
execute: async (_id, _params, inputSignal) => {
  signal = inputSignal;
  return new Promise((_resolve, reject) => {
    inputSignal.addEventListener('abort', () => reject(Error('Action aborted')), { once: true });
  });
} }];`)
  const agent = await createPersonalAgent({ workspace: repository, stateDir: dir, capabilityPaths: [modulePath] }, {
    createToolSelector: () => async () => ({ tools: ['reviewed_pending'] }),
    createRuntime: async () => offlineRuntime(() => assistant([{ type: 'toolCall', name: 'reviewed_pending',
      id: 'pending-extension', arguments: {} }], 'toolUse')),
  })
  t.after(() => agent.close())
  const action = assert.rejects(agent.prompt('Run the reviewed capability'), /abort|failed|closed|cancel/i)
  const capability = await import(pathToFileURL(modulePath).href)
  await until(() => capability.signal, 'Extension was never called')
  assert.equal(capability.signal.aborted, false)
  await agent.close()
  assert.equal(capability.signal.aborted, true)
  await action
})
