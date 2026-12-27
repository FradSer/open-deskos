import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { createPersonalAgent } from '../../src/agent.mjs'
import { PersonalAgentService } from '../../src/service.mjs'
import { listen } from '../../src/socket.mjs'
import { assistant, offlineRuntime, visibleTools } from './pi-fixture.mjs'

// This process receives only a private test environment. No operator model configuration is used.
const [directory, endpoint] = process.argv.slice(2)
const emit = value => process.stdout.write(`${JSON.stringify(value)}\n`)
await mkdir(process.env.PI_CODING_AGENT_DIR, { recursive: true, mode: 0o700 })
await writeFile(join(process.env.PI_CODING_AGENT_DIR, 'settings.json'), JSON.stringify({
  retry: { enabled: false }, compaction: { enabled: false }, cacheWarming: 'off',
}), { mode: 0o600 })
let bot, service, server, release
const runtime = offlineRuntime(async context => {
  const message = context.messages.findLast(value => value.role === 'user')
  if (JSON.stringify(context.messages).includes('one member of a private discussion')) {
    const history = JSON.stringify(context.messages)
    assert.deepEqual(visibleTools(context), [])
    assert.doesNotMatch(history, /Direct answer|Direct question|three supplied synthetic measurements/)
    if (history.includes('Discuss the review')) {
      return assistant(history.includes('Reporter 中文') ? 'Reporter room answer.' : 'Reader room answer.')
    }
    throw Error('Unexpected room question')
  }
  const text = typeof message?.content === 'string' ? message.content : message?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? ''
  if (JSON.stringify(context.messages).includes('The owner selected this bot') && text.includes('Direct question')) {
    const messages = JSON.stringify(context.messages)
    assert(!messages.includes('three supplied synthetic measurements'), 'Direct messages cannot inherit delegated work')
    if (text.includes('follow up')) {
      assert(messages.includes('Direct answer one.'), 'A direct conversation must retain the previous answer')
      assert(!messages.includes('Three synthetic measurements checked.'), 'The assignment reference must expire after one turn')
      return assistant('Direct answer two.')
    }
    assert(text.includes('Three synthetic measurements checked.'), 'The last displayed assignment answer must be available for this question')
    return assistant('Direct answer one.')
  }
  if (JSON.stringify(context.messages).includes('The parent delegated this request.')) {
    assert(!JSON.stringify(context.messages).includes('Direct question'), 'Delegated work cannot read the direct conversation')
    const gate = Promise.withResolvers()
    release = gate.resolve
    emit({ type: 'child_started' })
    await gate.promise
    return assistant('Three synthetic measurements checked.')
  }
  if (context.messages.at(-1).role !== 'toolResult') return assistant([{ type: 'toolCall', id: `start-${randomUUID()}`, name: 'agent_start',
    arguments: { request: 'Read the three supplied synthetic measurements.', identityId: 'reporter', run_in_background: true },
  }], 'toolUse')
  assert.equal(context.messages.at(-1).isError, false)
  return assistant('Reporter accepted the task. Its result is pending.')
})
const config = { stateDir: join(directory, 'state'), env: {}, onAgentUpdate: tasks => service.publishAgents(tasks), personal: {
  profile: 'personal', skillPaths: [], memoryFile: join(directory, 'notes.json'), agentPlugins: { enabled: ['subagents'] },
} }
const dependencies = { createRuntime: async () => runtime, createToolSelector: () => async () => ({ tools: ['agent_start'] }) }
async function connect() {
  server = await listen(endpoint, service, { tokenFile: join(directory, 'channel.token') })
}
async function start() {
  service = new PersonalAgentService({ getAgentTasks: () => bot?.agentTasks, record: async () => { throw Error('Capture is unavailable in this fixture') },
    transcribe: async () => { throw Error('Transcription is unavailable in this fixture') }, prompt: (text, onSnapshot) => bot.prompt(text, onSnapshot),
  })
  bot = await createPersonalAgent(config, dependencies)
  if (process.argv.includes('--resume')) {
    assert(bot.agentTasks.identities().some(identity => identity.id === 'reporter'), 'Saved reporter is missing after restart')
    assert(bot.agentTasks.list().tasks.some(task => task.identity?.id === 'reporter' && task.state === 'finished'), 'Saved task history is missing after restart')
  } else {
    assert.equal(bot.agentTasks.identities().length, 0, 'Initial fixture storage must be empty')
    bot.agentTasks.saveIdentity({ id: 'reporter', name: 'Reporter 中文', avatar: 'book', role: 'Check only supplied synthetic measurements.' })
    bot.agentTasks.saveIdentity({ id: 'reader', name: 'Reader', avatar: 'agent', role: 'Read the summary.' })
  }
  service.publishAgents(bot.agentTasks.activity())
  await connect()
  emit({ type: 'ready', pid: process.pid, identity: bot.agentTasks.identities()[0], tasks: bot.agentTasks.list().tasks })
}
async function stop() {
  release?.()
  await server?.close(); server = undefined
  await bot?.close(); bot = undefined
  await service?.close(); service = undefined
}
try {
  await start()
  for await (const line of createInterface({ input: process.stdin })) {
    const command = JSON.parse(line)
    if (command.type === 'release' || command.type === 'cancel') {
      const [task] = bot.agentTasks.activity()
      assert(task, 'An active child is required')
      if (command.type === 'cancel') { bot.agentTasks.cancel(task.taskId); emit({ type: 'cancelling', taskId: task.taskId }); continue }
      release()
      emit({ type: 'child_finished', task: await bot.agentTasks.wait(task.taskId) })
    } else if (command.type === 'disconnect') {
      await server.close(); server = undefined
      emit({ type: 'disconnected' })
    } else if (command.type === 'connect') {
      await connect(); emit({ type: 'connected' })
    } else if (command.type === 'close') {
      if (process.argv.includes('--stall-close')) { process.on('SIGTERM', () => {}); await new Promise(() => {}) }
      break
    }
    else throw Error('Unknown fixture command')
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally { await stop() }
