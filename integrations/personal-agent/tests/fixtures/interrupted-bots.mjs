import { openAgentTasks } from '../../src/agent-tasks/runtime.mjs'

const directory = process.argv[2]
let started = 0
const runtime = await openAgentTasks({
  directory,
  async createWorker() {
    return {
      async prompt() {
        if (++started === 4) process.send({ id, delegated })
        return new Promise(() => {})
      },
      async abort() {}, async close() {},
    }
  },
})
const members = ['first', 'second']
for (const id of [...members, 'third']) runtime.saveIdentity({ id, name: id, role: 'PRIVATE', avatar: 'agent' })
const command = (action, fields) => runtime.botCommand({ action, ...fields })
const { id } = command('room_create', { members, name: 'Interrupted' })
const { taskId: delegated } = runtime.start({ request: 'PRIVATE assignment' })
const { bot } = command('read', { id: 'third' })
command('send', { id: bot.id, cursor: bot.cursor, revision: bot.revision, text: 'PRIVATE direct' })
const { room } = command('room_read', { id })
command('room_send', { id, cursor: room.cursor, text: 'PRIVATE discussion' })
// The test terminates this process without giving the scheduler a chance to drain.
process.on('message', () => {})
