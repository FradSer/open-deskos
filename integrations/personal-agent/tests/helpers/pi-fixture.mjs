import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createDurableAgentSession } from '../../src/durable-agent-session.mjs'

export const fixtureModel = { api: 'openai-responses', provider: 'offline-fixture', id: 'fixture', name: 'Offline fixture',
  baseUrl: 'https://example.invalid', reasoning: false, input: ['text'], contextWindow: 1000000, maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }

export function assistant(content, stopReason = 'stop') {
  return { role: 'assistant', api: fixtureModel.api, provider: fixtureModel.provider, model: fixtureModel.id,
    content: typeof content === 'string' ? [{ type: 'text', text: content }] : content, stopReason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
}

export function offlineRuntime(reply) {
  return { getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel,
    getAuth: async () => ({auth: {apiKey: 'offline-fixture'}}), streamSimple: (_model, context) => {
      const result = Promise.resolve().then(() => reply(context))
      return { async *[Symbol.asyncIterator]() { const message = await result; yield { type: 'done', reason: message.stopReason, message } }, result: () => result }
    } }
}

export function visibleTools(context) {
  const tools = new Map()
  for (const message of context.messages) {
    if (message.role !== 'system') continue
    if (message.replace) tools.clear()
    for (const name of message.toolsRemoved ?? []) tools.delete(typeof name === 'string' ? name : name.name)
    for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool)
  }
  return [...tools.values()]
}

// Use the production Harness, storage and tool pipeline with a local model.
export async function offlineSession(options, reply) {
  const requests = []
  const runtime = offlineRuntime(context => {
    requests.push(context)
    return reply(context, requests.length)
  })
  const { session } = await createDurableAgentSession({ ...options, modelRuntime: runtime, model: fixtureModel })
  return { session, requests, runtime }
}

export async function transcript(session) {
  const watch = await session.runtime.conversation.watch(BACKGROUND_CONTEXT)
  try { return watch.value.entries.flatMap(entry => entry.model ?? []) }
  finally { await watch.stop() }
}

export async function callableNames(session) {
  const agent = await session.runtime.conversation.agent(BACKGROUND_CONTEXT)
  return agent.callable.map(tool => tool.name)
}

export function registeredNames(session) {
  return session.runtime.registry.snapshot().tools().map(({ tool }) => tool.name)
}

export async function until(predicate, message) {
  const deadline = Date.now() + 10_000
  while (!await predicate()) {
    if (Date.now() > deadline) throw Error(message)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
