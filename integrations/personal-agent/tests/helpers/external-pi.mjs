import { createAgentSession, SettingsManager } from '@earendil-works/pi-coding-agent'
import { fixtureModel } from './pi-fixture.mjs'

// This fixture is a separate Pi CLI under test. Only its extension owns the live session.
export async function externalPiSession(options, reply, settings = {}) {
  const requests = []
  const runtime = {
    getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel],
    getModel: () => fixtureModel, getModels: () => [fixtureModel], getError: () => undefined,
    hasConfiguredAuth: () => true, isUsingOAuth: () => false, checkAuth: async () => ({}),
    getAuth: async () => ({ auth: { apiKey: 'offline-fixture' }, env: {} }),
    streamSimple: (_model, context) => {
      requests.push(context)
      const result = Promise.resolve(reply(context, requests.length))
      return { async *[Symbol.asyncIterator]() { const message = await result; yield { type: 'done', reason: message.stopReason, message } }, result: () => result }
    },
  }
  const { session } = await createAgentSession({ ...options, modelRuntime: runtime, model: fixtureModel,
    settingsManager: options.settingsManager ?? SettingsManager.inMemory({
      compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: 'off', ...settings,
    }) })
  await session.bindExtensions({})
  return { session, requests, runtime }
}
