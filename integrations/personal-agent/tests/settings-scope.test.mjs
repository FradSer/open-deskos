import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPersonalAgent } from '../src/agent.mjs'
import { SettingsManager } from '@earendil-works/pi-coding-agent'
import { createHostedSession } from '../src/task-agent.mjs'
import { assistant, fixtureModel, offlineRuntime, offlineSession, callableNames, registeredNames, visibleTools } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory, operatorSettingsBytes } from './helpers/agent-directory.mjs'

const repository = fileURLToPath(new URL('../../..', import.meta.url))

for (const profile of ['coding', 'personal']) {
  test(profile + ' production startup keeps codemode and its reviewed callable surface', async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'voice-settings-scope-')))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const agentDir = await isolateAgentDirectory(t, dir)
    const previousTargets = process.env.ODK_TASK_TARGETS_FILE
    delete process.env.ODK_TASK_TARGETS_FILE
    t.after(() => {
      if (previousTargets !== undefined) process.env.ODK_TASK_TARGETS_FILE = previousTargets
    })
    const before = await operatorSettingsBytes(agentDir)
    let sdk
    const voice = await createPersonalAgent({
      stateDir: join(dir, 'state'), workspace: repository, capabilityPaths: [],
      personal: { profile, memoryFile: join(dir, 'MEMORY.json'), skillPaths: [] },
    }, {
      createToolSelector: () => async () => ({ tools: [] }),
    createRuntime: async () => ({ getAvailable: async () => [fixtureModel] }),
      createSession: async options => {
        sdk = await offlineSession(options, () => assistant('fixture startup'))
        return { session: sdk.session }
      },
    })
    t.after(() => voice.close())
    const active = ['codemode']
    assert.deepEqual(sdk.session.getActiveToolNames().sort(), active)
    const callable = (await callableNames(sdk.session))
    const registered = registeredNames(sdk.session)
    for (const name of profile === 'personal' ? ['memory_read', 'memory_update', 'skill_read'] : ['odk_data', 'coding_targets', 'coding_task_start']) {
      assert.ok(registered.includes(name), name + ' must remain registered after the loader reloads')
      assert.ok(!callable.includes(name), name + ' requires current selection before activation')
    }
    for (const name of ['bash', 'powershell', 'edit', 'write']) assert.ok(!callable.includes(name))
    assert.equal(await voice.prompt('fixture startup'), 'fixture startup')
    for (const request of sdk.requests) assert.deepEqual(visibleTools(request).map(tool => tool.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer'].sort())
    assert.equal(await operatorSettingsBytes(agentDir), before, 'startup must not rewrite operator settings')
  })
}

for (const profile of ['coding', 'personal', 'hosted']) {
  test(profile + ' startup honors global cache warming without a persistent override', async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'voice-warming-scope-')))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const agentDir = await isolateAgentDirectory(t, dir, { cacheWarming: 'streaming' })
    const before = await operatorSettingsBytes(agentDir)
    let sdk
    const createSession = async options => {
      assert.equal(options.settingsManager.getCacheWarmingMode(), 'streaming')
      sdk = await offlineSession(options, () => assistant('no prompt in this test'))
      return { session: sdk.session }
    }
    if (profile === 'hosted') {
      const create = SettingsManager.create
      t.mock.method(SettingsManager, 'create', function (...args) {
        sdk = create.apply(this, args)
        return sdk
      })
      const hosted = await createHostedSession({ task: { project: dir }, sessionDir: join(dir, 'logs') }, {
        createRuntime: async () => offlineRuntime(() => assert.fail('Opening a session must not call a provider')),
      })
      await hosted.dispose()
      assert.equal(sdk.getCacheWarmingMode(), 'streaming')
    } else {
      const previousTargets = process.env.ODK_TASK_TARGETS_FILE
      delete process.env.ODK_TASK_TARGETS_FILE
      t.after(() => { if (previousTargets !== undefined) process.env.ODK_TASK_TARGETS_FILE = previousTargets })
      const voice = await createPersonalAgent({
        stateDir: join(dir, 'state'), workspace: repository, capabilityPaths: [],
        personal: { profile, memoryFile: join(dir, 'MEMORY.json'), skillPaths: [] },
      }, { createToolSelector: () => async () => ({ tools: [] }), createRuntime: async () => ({ getAvailable: async () => [fixtureModel] }), createSession })
      await voice.close()
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(sdk)
    assert.equal(await operatorSettingsBytes(agentDir), before)
  })
}
