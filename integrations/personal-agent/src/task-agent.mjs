import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DefaultResourceLoader, defineTool, getAgentDir, loadSkills, ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { privateDirectory, resumeSessionHeader } from './task-store.mjs'
import { boundedText } from './task-service.mjs'
import { createCodingCheckTool } from './candidate-checks.mjs'
import { withOpenDeskOSClient } from './model-client-identity.mjs'
import { readLocalFile } from './local-file.mjs'

import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { AssistantEntry, defineExtension, hook, LiveDoc, ToolTask } from '@earendil-works/pi-durable'
import { CodingTools } from '@earendil-works/pi-durable/tools'
import { createPiExecutionTarget, durableCapability, openDurableRuntime } from './durable-runtime.mjs'
import { selectDurableModel } from './durable-model.mjs'
import { CHECK_ENTRY, openHostedHistory, validateHostedIdentity } from './hosted-history.mjs'
import { GenerationRegistry } from './alma/generation-registry.mjs'
import { HostedSteering } from './alma/hosted-steering.mjs'

export { readHostedHistory, sessionEventsFromEntry } from './hosted-history.mjs'

function createHostedSkillReader(agentDir, settingsManager) {
  const skillName = Type.String({ maxLength: 64, pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' })
  const reply = value => ({
    content: [{ type: /** @type {const} */ ('text'), text: JSON.stringify(value) }],
    details: {}, structuredContent: value,
  })
  return defineTool({
    name: 'coding_skill_read', label: 'Read an installed host Skill',
    description: 'Resolve a Skill by name from the operator’s settings and installed host skills. Return its current entry and location for relative resources.',
    exposure: 'codemode',
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    parameters: Type.Object({ name: skillName }, { additionalProperties: false }),
    outputSchema: Type.Union([
      Type.Object({ state: Type.Literal('available'), name: skillName, path: Type.String(), content: Type.String() }),
      Type.Object({ state: Type.Literal('unavailable'), name: skillName }),
    ]),
    execute: async (_id, { name }, signal) => {
      signal?.throwIfAborted()
      try {
        // Resolve from operator settings, never from the task checkout's skill inventory.
        const skillPaths = [...settingsManager.getSkillPaths(), join(agentDir, 'skills'), join(homedir(), '.agents', 'skills')]
        const { skills } = loadSkills({ cwd: agentDir, agentDir, skillPaths, includeDefaults: false })
        const skill = skills.find(entry => entry.name === name)
        if (skill && !skill.disableModelInvocation) {
          const path = realpathSync(skill.filePath)
          return reply({ state: 'available', name, path, content: readLocalFile(path, 65536) })
        }
      } catch { /* Keep a missing or unreadable entry out of the session. */ }
      return reply({ state: 'unavailable', name })
    },
  })
}

const context = BACKGROUND_CONTEXT

// Ignore the script's printed claims. Only the host can produce this passive
// entry, and Code Mode cannot suppress it by discarding a nested result.
function checkEvidence(call, result) {
  if (call.name !== 'coding_check' || !call.parent) return
  const codingCheck = result.details?.codingCheck
  if (!codingCheck || codingCheck.toolCallId !== call.id || Buffer.byteLength(JSON.stringify(codingCheck)) > 8192) return
  const raw = result.structuredOutput?.output
  const output = typeof raw === 'string' ? boundedText(raw, 8192) : ''
  return { toolCallId: call.id, parentToolCallId: call.parent.callId, isError: result.isError === true, codingCheck, output,
    outputTruncated: output !== raw || result.structuredOutput?.truncated === true }
}

function hostExtension(current, runtime) {
  // abort() enables the scheduler. A recovered run must never borrow the
  // authority of a later submission, including through a nested tool.
  async function authorized(api, execution) {
    const turn = current()
    if (!turn || turn.aborted) return false
    const generation = turn.generation
    const live = await api.snapshot(LiveDoc, api.conversationId, execution)
    for (const id of live?.run?.inputs ?? []) {
      const record = await (await runtime().harness.submission(id))?.status(execution)
      if (record?.type === 'input' && turn.requests.has(record.requestId) && turn === current() && generation === turn.generation) return true
    }
    return false
  }
  return defineExtension({ name: 'odk.hosted', hooks: [
    hook(ToolTask, {
      async beforeTool(_call, api, execution) {
        if (!await authorized(api, execution)) return { block: 'Hosted Pi 请求已结束' }
      },
      async afterTool(call, result, api, execution) {
        const data = checkEvidence(call, result)
        if (data) {
          const record = await runtime().conversation.submit({ type: 'write', requestId: 'check:' + api.taskId,
            entry: { kind: CHECK_ENTRY, data } }, execution)
          await record.wait(execution)
        }
        return undefined
      },
    }),
  ] })
}

async function submissionAnswer(runtime, submission) {
  try {
    // Bind to this input's exact answer, even across a compaction.
    const { id, message, text } = await runtime.answer(submission)
    return { id, text, stopReason: message.stopReason }
  } catch (error) {
    const failure = await submission.status(context)
    if (failure.status !== 'unanswered') throw error
    // Durable does not assign an answer ID to failed generations. Only a
    // terminal assistant message after this input can supply partial text.
    if (failure.entry && failure.reason === 'model_error') {
      const { items } = await runtime.conversation.entries({ minEntryId: failure.entry }, 1, undefined, context)
      const last = items[0]
      const message = last && AssistantEntry.is(last) && last.model?.find(item => item.role === 'assistant')
      if (message && ['error', 'aborted'].includes(message.stopReason)) {
        return { text: message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'), stopReason: message.stopReason }
      }
    }
    return { text: '', stopReason: failure.reason === 'aborted' ? 'aborted' : 'error' }
  }
}

/** @param {{task:{taskId?:string,project:string,sessionFile?:string},generations?:GenerationRegistry,sessionDir:string,model?:string,onEvent?:(event:object)=>void,signal?:AbortSignal,resume?:boolean}} input
 * @param {{createRuntime?:typeof ModelRuntime.create}} [dependencies]
 */
export async function createHostedSession(input, { createRuntime = async options => withOpenDeskOSClient(await ModelRuntime.create(options)) } = {}) {
  const { task, sessionDir, model: selection, resume = false, signal } = input
  const cwd = task.project
  const original = resume ? await resumeSessionHeader(task, sessionDir) : undefined
  if (!resume) await privateDirectory(sessionDir)
  const agentDir = getAgentDir()
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false })
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true })
  await loader.reload()
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(15000)
  const startup = signal ? AbortSignal.any([signal, timeout]) : timeout
  const models = await createRuntime({ signal: startup })
  let steering, closing, runtime, view, source, target
  // A recovered task can wake during abort(). Resolve host resources lazily
  // and fail closed until the owner starts a new turn.
  function requireTurn() {
    if (!steering?.current()) throw Error('Hosted Pi 请求已结束')
  }
  async function close() {
    try { await view?.close() }
    finally {
      try { await runtime?.close() }
      finally {
        try { await target?.close() }
        finally { await models.dispose?.() }
      }
    }
  }
  try {
    const separator = selection?.indexOf('/') ?? -1
    const selected = selection ? models.getModel(selection.slice(0, separator), selection.slice(separator + 1)) : undefined
    if (selection && !selected) throw Error('未找到配置的模型')
    const { model, thinkingLevel } = await selectDurableModel({ modelRuntime: models, settingsManager, model: selected, signal: startup })
    const id = original?.id ?? randomUUID()
    source = resume ? await resumeSessionHeader(task, sessionDir) : {
      id, directory: join(sessionDir, id + '.durable'), durable: false,
      file: join(sessionDir, new Date().toISOString().replaceAll(':', '-') + '_' + id + '.jsonl'),
    }
    if (source.id !== id || resume && source.durable !== original.durable) throw Error('原会话身份不匹配')
    signal?.throwIfAborted()
    target = createPiExecutionTarget({ cwd })
    let previous
    const configured = settingsManager.getDefaultTools()
    const builtins = CodingTools.tools.filter(tool => !configured || configured.includes(tool.name))
    const direct = settingsManager.getSettings().codemode?.mode === 'only' ? [] : builtins
    const tools = [durableCapability(createHostedSkillReader(agentDir, settingsManager))]
    // coding_check executes a shell command. Respect a read-only tool selection.
    if (builtins.some(tool => tool.name === 'bash') || configured?.includes('coding_check')) {
      tools.push(durableCapability(createCodingCheckTool(cwd)))
    }
    const instructions = [loader.getSystemPrompt(), ...loader.getAppendSystemPrompt(),
      ...loader.getAgentsFiles().agentsFiles.map(file => `Project context (${file.path}):\n${file.content}`),
    ].filter(Boolean).join('\n\n')
    runtime = await openDurableRuntime({
      directory: source.directory,
      async validateConversation(conversation) {
        previous = await validateHostedIdentity({ ...source, project: cwd }, conversation)
      },
      models: () => { requireTurn(); return models }, model: { provider: model.provider, modelId: model.id }, thinkingLevel,
      cwd, env: () => { requireTurn(); return target.env }, instructions, tools,
      extensions: [CodingTools, hostExtension(() => steering?.current(), () => runtime)],
      extensionTools: builtins, modelTools: [...direct, { name: 'codemode' }],
      settings: { compaction: settingsManager.getCompactionSettings(model), retry: settingsManager.getRetrySettings(),
        steeringMode: settingsManager.getSteeringMode(), followUpMode: settingsManager.getFollowUpMode(),
        stream: settingsManager.getProviderRetrySettings(), afterFailedRun: 'withdraw' },
    })
    signal?.throwIfAborted()
    view = await openHostedHistory({ ...source, project: cwd, resume, previous }, runtime.conversation, model, input.onEvent)
    if (source.durable) {
      await runtime.conversation.abort(context, { background: true })
      await view.sync()
    }
    signal?.throwIfAborted()
  } catch (error) { await close(); throw error }

  steering = new HostedSteering({ registry: input.generations ?? new GenerationRegistry(),
    threadId: task.taskId ?? source.id, runtime, answer: submissionAnswer, sync: view.sync })
  return {
    get isStreaming() { return steering.busy },
    sessionFile: source.file, boundary: view.boundary, history: view.history,
    async prompt(text, { requestId = randomUUID() } = {}) {
      if (closing) throw Error('Hosted Pi 已结束')
      const answer = await steering.prompt(text, requestId)
      return { text: boundedText(answer.text), stopReason: answer.stopReason }
    },
    async deliver(text, whenBusy, { requestId = randomUUID() } = {}) {
      if (closing) throw Error('Hosted Pi 已结束')
      await steering.deliver(text, whenBusy, requestId)
    },
    abort: () => steering.abort(),
    cancelIgnored: requestId => steering.cancelIgnored(requestId),
    dispose() { return closing ??= steering.abort().finally(close) },
  }
}
