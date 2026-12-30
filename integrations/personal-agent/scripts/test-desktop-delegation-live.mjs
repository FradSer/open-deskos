#!/usr/bin/env node
import { readFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { openDurableRuntime, durableCapability } from '../src/durable-runtime.mjs'
import { createReviewedCapabilities } from '../src/reviewed-capabilities.mjs'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createToolSelector, createToolTurn, guardTurnTools } from '../src/turn-tools.mjs'
import { toolAnalysisDeadlineMs } from '../src/alma/tool-analysis.mjs'

import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentTools } from '@earendil-works/pi-ai'
import { Check } from 'typebox/value'
import { projectModelMethods } from '../src/durable-model.mjs'

// Only the explicit device fixture uses Pi's test provider. It exercises the same
// selector, Code Mode runtime and socket tools as a provider-backed delegation.
function fixtureCoordinator(tool, request) {
  const fixture = fauxProvider({ provider: 'synthetic-desktop-coordinator' })
  const models = createModels()
  models.setProvider(fixture.provider)
  fixture.setResponses([
    fauxAssistantMessage(JSON.stringify({ tools: [tool] })),
    fauxAssistantMessage(fauxToolCall('codemode', {
      code: `text(await tools.${tool}(${JSON.stringify(request)}));`,
    }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('Fixture receipt received.'),
  ])
  return { models, model: fixture.getModel() }
}

// Use the resident port of Alma electron/tool-analysis.ts and turn-tool-gate.ts.
// The owner authorizes one phase and an exact request, not an arbitrary mutation.
export async function runDesktopDelegation({ socket, directory, request, phase = 'start', coordinator, synthetic = false, signal }) {
  signal?.throwIfAborted()
  const analysisTimeoutMs = toolAnalysisDeadlineMs(process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS)
  if (typeof synthetic !== 'boolean' || synthetic === Boolean(coordinator)) throw Error('Choose one desktop coordinator')
  if (typeof phase !== 'string' || !/^[a-z]{1,32}$/.test(phase) || !request || typeof request !== 'object' || Array.isArray(request)) throw Error('Invalid desktop harness phase or request')
  if (Buffer.byteLength(JSON.stringify(request)) > 65536) throw Error('Desktop harness request exceeds limit')
  request = structuredClone(request)
  if (typeof directory !== 'string' || !directory) throw Error('A private harness directory is required')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const runDirectory = join(resolve(directory), `pi-${phase}-${randomUUID()}`)
  const capabilities = await createReviewedCapabilities({ declarations: { desktop: { socketPath: socket } }, stateDir: runDirectory, signal })
  let runtime, receipt, turn, nestedExecutions = 0, modelFacingTools = []
  const cancel = () => { void runtime?.abort().catch(() => {}) }
  try {
    const toolName = `desktop_task_${phase}`
    const installed = capabilities.tools.find(tool => tool.name === toolName)
    if (!installed) throw Error('Invalid desktop harness phase')
    if (!Check(installed.parameters, request)) throw Error('Invalid desktop harness arguments')
    const source = synthetic ? fixtureCoordinator(toolName, request) : coordinator
    const { model, thinkingLevel } = source
    // The acceptance budget covers discovery, inspection, execution and
    // reporting. Only one nested invocation may reach the socket.
    const maxTurns = 4
    const requests = []
    const models = projectModelMethods(source.models, (name, stream) => {
      if (name !== 'streamSimple') return
      return (model, context, options) => {
        signal?.throwIfAborted()
        if (requests.length >= 1 + maxTurns) throw Error('Desktop harness request limit exceeded')
        for (const message of context.messages) {
          if (Array.isArray(message.content) && message.content.some(part => part.type === 'image')) throw Error('Coordinator received image content')
        }
        const stage = requests.length === 0 ? 'selection' : 'generation'
        if (stage === 'generation') {
          modelFacingTools = getCurrentTools(context.messages).map(tool => tool.name)
          if (modelFacingTools.length !== 1 || modelFacingTools[0] !== 'codemode') throw Error('Unexpected model-facing tool surface')
        }
        const entry = { stage }
        requests.push(entry)
        const response = stream(model, context, options)
        void response.result().then(({ stopReason, usage }) => {
          Object.assign(entry, { stopReason, inputTokens: usage?.input, outputTokens: usage?.output })
        }).catch(() => {})
        return response
      }
    })
    const text = 'I authorize this operation on the isolated desktop. Use Code Mode with the exact arguments once. Report the service receipt.\n' +
      JSON.stringify({ operation: phase, arguments: request })
    turn = createToolTurn({
      analysisTimeoutMs,
      catalog: () => capabilities.tools,
      select: createToolSelector({ models, model: () => model, getThinkingLevel: () => thinkingLevel }),
      canActivate: name => name === toolName,
    })
    await turn.prepare(text, signal)
    if (!turn.getSelected()?.has(toolName)) throw Error('The model did not select the authorized desktop tool')
    const guarded = guardTurnTools([installed], turn.getSelected, turn.getTurn)
    const tools = guarded.map(tool => ({ ...tool, execute: async (...args) => {
      signal?.throwIfAborted()
      if (++nestedExecutions !== 1 || !isDeepStrictEqual(args[1], request)) throw Error('Unexpected desktop harness call')
      const result = await tool.execute(...args)
      receipt = result.structuredContent
      return result
    } }))
    runtime = await openDurableRuntime({ directory: runDirectory, ephemeral: true, cwd: runDirectory, models,
      model: { provider: model.provider, modelId: model.id }, thinkingLevel,
      maxTurns, settings: { stream: { maxRetries: 0, timeoutMs: 55000, cacheRetention: 'none' } },
      tools: tools.map(tool => durableCapability(tool)),
      activeTools: new Set(['codemode', ...turn.getSelected()]) })
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cancel, { once: true })
    const agent = await runtime.conversation.agent(BACKGROUND_CONTEXT)
    const callable = agent.callable.map(tool => tool.name)
    if (callable.length !== 1 || callable[0] !== toolName) throw Error('Unexpected desktop tool selection')
    signal?.throwIfAborted()
    const answer = await runtime.prompt(text, { requestId: randomUUID() })
    signal?.throwIfAborted()
    if (nestedExecutions !== 1 || !receipt || requests.at(-1)?.stopReason !== 'stop') throw Error('Desktop harness execution was incomplete')
    return { phase, runDirectory, coordinator: { synthetic, callable, analysisTimeoutMs, model: model.provider + '/' + model.id,
      requests, ...(synthetic ? { paidModelCalls: 0 } : {}) },
      workerInference: 'Owned by the independent socket service; verify the worker journal separately.',
      modelCalls: requests.length, nestedExecutions, modelFacingTools, receipt, answer }
  } finally {
    signal?.removeEventListener('abort', cancel)
    turn?.clear()
    try { await runtime?.close() } finally { await capabilities.close() }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { synthetic: { type: 'boolean', default: false }, socket: { type: 'string' }, directory: { type: 'string' }, request: { type: 'string' }, phase: { type: 'string', default: 'start' } }, strict: true })
    if (!values.request) throw Error('A request JSON file is required')
    const bytes = await readFile(values.request)
    if (bytes.length > 65536) throw Error('Request JSON exceeds limit')
    const report = await runDesktopDelegation({ ...values, request: JSON.parse(bytes.toString('utf8')) })
    process.stdout.write(JSON.stringify(report) + '\n')
  } catch {
    process.stderr.write('Desktop delegation harness failed; inspect the isolated harness directory and service status. No mutation was retried.\n')
    process.exitCode = 1
  }
}
