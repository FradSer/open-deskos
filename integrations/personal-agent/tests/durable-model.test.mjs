import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SettingsManager } from '@earendil-works/pi-coding-agent'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { selectDurableModel } from '../src/durable-model.mjs'
import { openDurableRuntime } from '../src/durable-runtime.mjs'
import { assistant, fixtureModel, offlineRuntime } from './helpers/pi-fixture.mjs'

const first = { ...fixtureModel, provider: 'one', id: 'first', reasoning: true }
const other = { ...first, provider: 'two', id: 'other' }
const recommended = { ...other, id: 'recommended' }
const catalog = [first, other, recommended]
const settings = values => SettingsManager.inMemory(values)
const snapshot = {
  getAvailable: async () => assert.fail('Do not refetch the supplied catalog'),
  getProvider: id => ({ getDefaultModelId: () => id === 'one' ? 'not-authorized' : recommended.id }),
}
const select = (values, options = {}) => selectDurableModel({
  modelRuntime: snapshot, settingsManager: settings(values), available: catalog, ...options,
})

test('Pi scopes choose the saved model in scope or the first enabled match, including native thinking suffixes', async () => {
  const user = {
    enabledModels: ['two/*:low', 'one/first:high'], defaultProvider: first.provider, defaultModel: first.id,
    modelThinkingLevels: { 'one/first': 'minimal' }, defaultThinkingLevel: 'medium',
  }
  assert.deepEqual(await select(user), { model: first, thinkingLevel: 'high' })
  assert.deepEqual(await select(user, { thinkingLevel: 'off' }), { model: first, thinkingLevel: 'off' })
  assert.deepEqual(await select({ ...user, enabledModels: ['two/*:low'] }), { model: other, thinkingLevel: 'low' })
  const literal = { ...other, id: 'nested/model:high', reasoning: true }
  assert.deepEqual(await select({ enabledModels: ['two/nested/model:high'], defaultThinkingLevel: 'minimal' },
    { available: [first, literal] }), { model: literal, thinkingLevel: 'minimal' })
})

test('Pi recommendations can come from any authenticated provider, with catalog order as fallback', async () => {
  assert.deepEqual(await select({}), { model: recommended, thinkingLevel: undefined })
  assert.equal((await select({}, { available: [first, other] })).model, first)
  const preferred = { defaultProvider: other.provider, defaultModel: other.id }
  assert.equal((await select(preferred)).model, other)
  const opaque = { ...other, id: 'user-defined/model:version' }
  assert.equal((await select({ ...preferred, defaultModel: opaque.id }, { available: [first, opaque] })).model, opaque)
})

test('explicit model and level win, with Pi clamping per-model and global settings to supported levels', async () => {
  const user = { defaultThinkingLevel: 'low', modelThinkingLevels: { 'two/recommended': 'high' }, enabledModels: ['one/*'] }
  const choose = (model, thinkingLevel) => selectDurableModel({ model, modelRuntime: snapshot, settingsManager: settings(user), thinkingLevel })
  assert.deepEqual(await choose(recommended, 'minimal'), { model: recommended, thinkingLevel: 'minimal' })
  assert.deepEqual(await choose(recommended), { model: recommended, thinkingLevel: 'high' })
  assert.deepEqual(await choose(other), { model: other, thinkingLevel: 'low' })
  assert.deepEqual(await choose(fixtureModel, 'high'), { model: fixtureModel, thinkingLevel: 'off' })
})

test('a Durable conversation receives no reasoning override when Pi has no configured level', async () => {
  const selected = await select({}, { model: first })
  assert.equal(selected.thinkingLevel, undefined)
  const requests = []
  const offline = offlineRuntime(() => assistant('done'))
  const models = { ...offline, getModel: () => first, streamSimple(model, context, options) {
    requests.push(options)
    return offline.streamSimple(model, context, options)
  } }
  const runtime = await openDurableRuntime({ ephemeral: true, codeMode: false, models,
    model: { provider: first.provider, modelId: first.id }, thinkingLevel: selected.thinkingLevel })
  try {
    const resolved = await runtime.conversation.agent(BACKGROUND_CONTEXT)
    assert.equal(resolved.thinkingLevel, 'off')
    await runtime.prompt('one request')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].reasoning, undefined)
  } finally { await runtime.close() }
})

test('model selection respects cancellation and reads an authenticated catalog only once', async () => {
  const controller = new AbortController()
  let reads = 0
  const input = { settingsManager: settings({ enabledModels: ['two/*:minimal'] }), signal: controller.signal,
    modelRuntime: { async getAvailable(provider, { signal }) {
      assert.equal(provider, undefined)
      assert.equal(signal, controller.signal)
      reads++
      return catalog
    } } }
  assert.equal((await selectDurableModel(input)).model, other)
  assert.equal(reads, 1)
  controller.abort()
  await assert.rejects(selectDurableModel(input), /abort/i)
  assert.equal(reads, 1)
  const pending = new AbortController()
  await assert.rejects(selectDurableModel({ ...input, signal: pending.signal, modelRuntime: {
    async getAvailable() { pending.abort(); return catalog },
  } }), /abort/i)
  await assert.rejects(select({}, { available: [] }), /authentication/i)
})

test('an unavailable Pi scope or saved model cannot redirect owner input to another provider', async () => {
  const missing = { defaultProvider: 'unavailable', defaultModel: 'only/owner' }
  await assert.rejects(select(missing), /Configured Pi model unavailable/)
  const restricted = { ...missing, enabledModels: ['unavailable/only/*'] }
  await assert.rejects(select(restricted), /No enabled Pi model/)
  await assert.rejects(select({ ...restricted, defaultProvider: first.provider, defaultModel: first.id }), /No enabled Pi model/)
  assert.equal((await select(restricted, { model: other })).model, other)
  assert.equal((await select({ ...missing, enabledModels: ['two/*'] })).model, other)
})


test('automatic choice honors Pi built-in defaults if a provider recommendation fails', async () => {
  const { defaultModelPerProvider } = await import(new URL('./core/model-resolver.js', import.meta.resolve('@earendil-works/pi-coding-agent')).href)
  const preferred = { ...first, provider: 'openai', id: defaultModelPerProvider.openai }
  const modelRuntime = { ...snapshot, getProvider() { throw Error('Catalog offline') },
    getProviders: () => assert.fail('Do not attempt discovery'), refresh: () => assert.fail('Do not refresh') }
  const available = [{ ...preferred, id: 'another' }, preferred]
  assert.deepEqual(await select({}, { available, modelRuntime }), { model: preferred, thinkingLevel: undefined })
})
