import { ACTIVE, now, object, authorOf, revision, text, validateIdentity } from './records.mjs'

const no = reason => ({ ok: false, reason })
const summary = ({ taskId, turn, state, updatedAt, verification }) => ({ taskId, turn, state, updatedAt, verification })

// Direct messages are an owner operation. They have no tool in the parent or child catalog.
export function createBotChats({ store, registry, saveIdentity, admissionError, launch, stop, publish, preview }) {
  const histories = new Map()
  function history(id) {
    if (!histories.has(id)) {
      try { histories.set(id, store.history(id)) }
      catch { histories.set(id, null) }
    }
    return histories.get(id)
  }

  function persist(id, turns) {
    try { histories.set(id, store.saveHistory(id, turns)) }
    catch (error) { histories.set(id, null); throw error }
  }

  function conversation(identity) {
    const direct = history(identity.id)
    if (!direct) return undefined
    const delegated = registry().tasks.filter(item => item.identity?.id === identity.id)
    const turns = [
      ...delegated.map(({ taskId, turn, state, updatedAt, verification, request, response, identity }) => ({
        taskId, turn, state, updatedAt, verification: verification.status, request, response: state === 'finished' ? response : '',
        identity, source: 'delegated',
      })),
      ...direct.map(item => {
        const draft = item.state === 'running' ? preview(item.taskId) : undefined
        return { ...item, source: 'direct', ...(draft ? { preview: draft } : {}) }
      }),
    ].sort((a, b) => Number(ACTIVE.has(a.state)) - Number(ACTIVE.has(b.state)) || Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
    const latest = turns.length ? summary(turns.at(-1)) : undefined
    // A later admission invalidates an old send even if that bot is idle again.
    const cursor = revision([identity.id, direct.at(-1)?.turn ?? 0, delegated.map(item => [item.taskId, item.turn, item.state]), latest])
    const total = delegated.reduce((count, item) => count + item.turn, direct.at(-1)?.turn ?? 0)
    return { direct, turns, latest, cursor, total }
  }

  function read(bot, view) {
    const { cursor, turns, total } = view
    const result = { ok: true, bot: { ...bot, cursor }, turns: [], omittedCount: total }
    let budget = 112 * 1024 - Buffer.byteLength(JSON.stringify(result))
    for (let i = turns.length - 1; i >= 0 && result.turns.length < 32; i--) {
      budget -= Buffer.byteLength(JSON.stringify(turns[i])) + 1
      if (budget < 0) break
      result.turns.unshift(turns[i])
      result.omittedCount--
    }
    return structuredClone(result)
  }

  function send(bot, view, command) {
    if (!object(command, ['action', 'id', 'revision', 'cursor', 'text']) || !text(command.text, 3000)) return no('invalid')
    if (bot.revision !== command.revision || view.cursor !== command.cursor) return no('stale')
    const reason = admissionError(bot.id)
    if (reason) return no(reason)
    const last = view.direct.at(-1)
    const taskId = store.threadId(bot.id), turn = (last?.turn ?? 0) + 1
    const previous = view.turns.at(-1)
    const previousAnswer = previous?.source === 'delegated' && previous.state === 'finished'
      ? { text: previous.response, verification: previous.verification } : undefined
    const item = { taskId, turn, identity: authorOf(bot), state: 'starting', updatedAt: now(previous?.updatedAt),
      request: command.text, response: '', verification: 'needs_review' }
    persist(bot.id, [...view.direct, item])
    launch({ ...item, role: bot.role, previousAnswer }, changes => {
      const turns = history(bot.id)
      const current = turns?.at(-1)
      if (current?.taskId !== taskId || current.turn !== turn) throw Error('Bot turn is unavailable')
      const next = { ...current, state: changes.state, updatedAt: now(current.updatedAt), response: changes.state === 'finished' ? changes.response : '',
        verification: changes.verification?.status ?? 'needs_review' }
      persist(bot.id, [...turns.slice(0, -1), next])
      publish()
    })
    publish()
    return { ok: true, taskId, turn }
  }

  function commandForOwner(command) {
    const { identities } = registry()
    if (command?.action === 'list' && object(command, ['action'])) {
      const bots = identities.map(bot => {
        const view = conversation(bot)
        return { ...authorOf(bot), cursor: view?.cursor ?? revision([bot.id, 'unavailable']),
          ...(!view ? { unavailable: true } : view.latest ? { latest: view.latest } : {}) }
      })
      return { ok: true, bots }
    }
    const bot = identities.find(item => item.id === command?.id)
    if (command?.action === 'save') {
      const { action: _action, ...value } = command
      try { validateIdentity(value) } catch { return no('invalid') }
      if (value.expectedRevision !== bot?.revision) return no('stale')
      if (!bot && identities.length >= 64) return no('capacity')
      return { ok: true, id: saveIdentity(value).id }
    }
    if (!bot) return no('invalid')
    const view = conversation(bot)
    if (!view) return no('unavailable')
    if (command.action === 'read' && object(command, ['action', 'id'])) return read(bot, view)
    if (command.action === 'send') return send(bot, view, command)
    if (command.action === 'cancel' && object(command, ['action', 'id', 'taskId', 'turn'])) {
      const { taskId, turn } = command
      const last = view.latest
      if (!last || last.taskId !== taskId || last.turn !== turn || !['starting', 'running'].includes(last.state)) return no('stale')
      stop(taskId)
      return { ok: true, taskId, turn }
    }
    return no('invalid')
  }

  return {
    commandForOwner,
    admissionTime: identity => now(identity ? conversation(identity)?.latest?.updatedAt : undefined),
  }
}
