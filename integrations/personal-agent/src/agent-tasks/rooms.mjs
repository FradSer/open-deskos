import { randomUUID } from 'node:crypto'
import { ACTIVE, STATES, TASK, VERIFICATION, authorOf, now, object, revision, text, validSnapshot } from './records.mjs'
import { roomRecipients } from './mentions.mjs'

const no = reason => ({ ok: false, reason })
const validName = name => text(name, 120) && !/[\x00-\x1f]/.test(name)
const active = round => round.replies.some(item => ACTIVE.has(item.state))
const lane = (room, bot) => [room.id, bot.id].join('/')

function summary({ taskId, turn, updatedAt, replies }) {
  const states = replies.map(item => item.state)
  const state = ['cancelling', 'running', 'starting', 'interrupted', 'failed', 'cancelled', 'finished'].find(item => states.includes(item))
  return { taskId, turn, state, updatedAt, verification: state === 'finished' ? 'not_run' : 'needs_review' }
}

function checkRound(room, round) {
  if (!object(round, ['taskId', 'turn', 'updatedAt', 'request', 'replies']) || round.taskId !== room.id
    || !Number.isSafeInteger(round.turn) || round.turn < 1 || !text(round.request, 3000)
    || !Number.isFinite(Date.parse(round.updatedAt)) || !Array.isArray(round.replies)
    || !round.replies.length || round.replies.length > room.members.length) throw Error('Invalid room round')
  const seen = new Set()
  for (const reply of round.replies) {
    if (!object(reply, ['identity', 'state', 'response', 'verification', 'updatedAt']) || !validSnapshot(reply.identity)
      || !room.members.includes(reply.identity.id) || seen.has(reply.identity.id) || !STATES.includes(reply.state)
      || !text(reply.response, 8192, true) || !Number.isFinite(Date.parse(reply.updatedAt))
      || !VERIFICATION.includes(reply.verification) || (reply.state === 'finished' ? !reply.response.trim() : reply.response !== '')) {
      throw Error('Invalid room reply')
    }
    seen.add(reply.identity.id)
  }
}

// Adapted from roomDelta, roomLineFull and roomLineLabelFor in yetone/alma
// server-go/internal/bots/{room_lanes,room_quotes}.go at
// 3bf6b2f674418c2fb5240bb81598e7f439d32ed7. See ALMA-LICENSE.
function roomLine(value, width = 2000) {
  const runes = [...value]
  return runes.length > width ? runes.slice(0, width).join('') + '…' : value
}

// All speakers see the same cutoff. Reserve one self marker per round before
// labeling each member's copy, even when that member did not speak.
function publicHistory(rounds) {
  const history = []
  let budget = 32768 - Buffer.byteLength(JSON.stringify({ room: [] }))
  for (const { request, replies } of rounds.slice(-8).reverse()) {
    const completed = replies.filter(item => item.state === 'finished')
    if (!completed.length) continue
    const turn = { request: roomLine(request), answers: completed.map(({ identity }) => ({
      id: identity.id, name: identity.name, response: '',
    })) }
    budget -= Buffer.byteLength(JSON.stringify(turn)) + Buffer.byteLength(',"you":true') + (history.length ? 1 : 0)
    // Four long Unicode answers can exceed the host's context limit. Keep
    // every speaker in the latest round, at up to four bytes per code point.
    const width = history.length ? 2000 : Math.min(2000, Math.floor(budget / completed.length / 4) - 1)
    for (const [index, reply] of completed.entries()) {
      const response = roomLine(reply.response, width)
      turn.answers[index].response = response
      budget -= Buffer.byteLength(JSON.stringify(response)) - 2
    }
    if (budget < 0) break
    history.unshift(turn)
  }
  return botId => history.map(({ request, answers }) => ({
    request, answers: answers.map(answer => answer.id === botId ? { ...answer, you: true } : { ...answer }),
  }))
}

function displayText(response) {
  const bytes = Buffer.from(response)
  if (bytes.length <= 8192) return response
  return bytes.subarray(0, 8189).toString('utf8').replace(/\uFFFD$/, '') + '…'
}

// A room belongs to the authenticated display. No model-facing tool can
// create rooms, address a room, or see its membership or speech.
export function createBotRooms({ store, registry, admissionError, launch, publish, preview, stop }) {
  const rooms = new Map(store.rooms.map(room => [room.id, room]))
  const histories = new Map()
  function members(room) {
    const profiles = room.members.map(id => registry().identities.find(item => item.id === id))
    if (!TASK.test(room.id) || !validName(room.name) || profiles.length < 2 || profiles.length > 4
      || profiles.includes(undefined) || new Set(room.members).size !== profiles.length) throw Error('Invalid room')
    return profiles
  }
  function history(room) {
    const cached = histories.get(room.id)
    if (cached === null) throw Error('Room history is unavailable')
    if (cached) return cached
    const rounds = store.rounds(room.id)
    for (const [index, round] of rounds.entries()) {
      checkRound(room, round)
      if (round.turn !== rounds[0].turn + index || (active(round) && index !== rounds.length - 1)) throw Error('Invalid room history')
    }
    const last = rounds.at(-1)
    if (last && active(last)) {
      last.updatedAt = now(last.updatedAt)
      for (const item of last.replies) {
        if (ACTIVE.has(item.state)) Object.assign(item, { state: 'interrupted', updatedAt: last.updatedAt, verification: 'needs_review' })
      }
      store.saveRound(last, rounds[0].turn)
    }
    histories.set(room.id, rounds)
    return rounds
  }
  function stopMembers(room, round) {
    return round.replies.filter(reply => ACTIVE.has(reply.state) && stop(lane(room, reply.identity), round.turn))
  }
  function save(room, round) {
    checkRound(room, round)
    const prior = history(room)
    const rounds = [...prior.filter(item => item.turn !== round.turn), round].slice(-32)
    try { store.saveRound(round, rounds[0].turn) }
    catch (error) {
      // Once a write fails, no cached state can certify a member's result.
      // Stop the entire live round. Restart reconciles it from the registry.
      histories.set(room.id, null)
      const current = prior.at(-1)
      if (current) stopMembers(room, current)
      publish()
      throw error
    }
    histories.set(room.id, rounds)
  }
  function describe(room) {
    const last = history(room).at(-1)
    const cursor = revision([room.id, members(room).map(item => item.revision), last?.turn, last?.updatedAt])
    return { ...room, cursor, ...(last ? { latest: summary(last) } : {}) }
  }
  function read(room) {
    const rounds = history(room)
    const result = { ok: true, room: describe(room), turns: [], omittedCount: rounds.at(-1)?.turn ?? 0 }
    let budget = 112 * 1024 - Buffer.byteLength(JSON.stringify(result))
    for (const { taskId, turn, request, replies } of rounds.slice().reverse()) {
      const rows = replies.map(reply => {
        const draft = reply.state === 'running' ? preview(lane(room, reply.identity)) : undefined
        return { taskId, turn, request, ...reply, source: 'room', ...(draft ? { preview: draft } : {}) }
      })
      budget -= Buffer.byteLength(JSON.stringify(rows))
      if (budget < 0 || result.turns.length + rows.length > 32) break
      result.turns.unshift(...rows)
      result.omittedCount--
    }
    return structuredClone(result)
  }
  function update(room, turn, id, changes) {
    const current = history(room).at(-1)
    if (current?.turn !== turn) return
    const reply = current.replies.find(item => item.identity.id === id)
    if (!reply || !ACTIVE.has(reply.state)) return
    const updatedAt = now(current.updatedAt)
    const state = reply.state === 'cancelling' ? 'cancelled' : changes.state
    const next = { identity: reply.identity, state, updatedAt,
      response: state === 'finished' ? displayText(changes.response) : '', verification: state === 'finished' ? 'not_run' : 'needs_review' }
    save(room, { ...current, updatedAt, replies: current.replies.map(item => item === reply ? next : item) })
    publish()
  }
  function send(room, command) {
    if (!object(command, ['action', 'id', 'cursor', 'text']) || !text(command.text, 3000)) return no('invalid')
    if (command.cursor !== describe(room).cursor) return no('stale')
    const previous = history(room)
    const last = previous.at(-1)
    if (last && active(last)) return no('busy')
    const selected = roomRecipients(command.text, members(room))
    if (!selected.length) return no('invalid')
    for (const bot of selected) {
      const error = admissionError(bot.id, selected.length)
      if (error) return no(error)
    }
    const turn = (last?.turn ?? 0) + 1, updatedAt = now(last?.updatedAt)
    const replies = selected.map(authorOf).map(identity => ({ identity, state: 'starting', updatedAt, response: '', verification: 'needs_review' }))
    save(room, { taskId: room.id, turn, request: command.text, updatedAt, replies })
    const historyFor = publicHistory(previous)
    for (const bot of selected) {
      launch({ taskId: room.id, turn, identity: authorOf(bot), role: bot.role, request: command.text },
        changes => update(room, turn, bot.id, changes), { id: room.id, history: historyFor(bot.id) })
    }
    publish()
    return { ok: true, taskId: room.id, turn }
  }
  function cancel(room, command) {
    if (!object(command, ['action', 'id', 'taskId', 'turn'])) return no('invalid')
    const current = history(room).at(-1)
    if (!current || room.id !== command.taskId || current.turn !== command.turn) return no('stale')
    const pending = stopMembers(room, current)
    if (!pending.length) return no('stale')
    const updatedAt = now(current.updatedAt)
    const replies = current.replies.map(item => pending.includes(item) ? { ...item, state: 'cancelling', updatedAt } : item)
    save(room, { ...current, updatedAt, replies })
    publish()
    return { ok: true, taskId: room.id, turn: current.turn }
  }
  return {
    list() {
      const list = []
      for (const room of rooms.values()) {
        try { members(room) } catch { continue }
        try { list.push(describe(room)) }
        catch { list.push({ ...room, cursor: revision([room.id, 'unavailable']), unavailable: true }) }
      }
      return structuredClone(list)
    },
    commandForOwner(command) {
      if (command.action === 'room_create') {
        if (!object(command, ['action', 'name', 'members']) || !validName(command.name)
          || !Array.isArray(command.members) || command.members.length < 2 || command.members.length > 4
          || new Set(command.members).size !== command.members.length
          || command.members.some(id => !registry().identities.some(bot => bot.id === id))) return no('invalid')
        if (rooms.size >= 16) return no('capacity')
        const room = { id: randomUUID(), name: command.name.trim(), members: [...command.members] }
        store.createRoom(room)
        rooms.set(room.id, room)
        publish()
        return { ok: true, id: room.id }
      }
      const room = rooms.get(command.id)
      if (!room) return no('invalid')
      members(room)
      if (command.action === 'room_read' && object(command, ['action', 'id'])) return read(room)
      if (command.action === 'room_send') return send(room, command)
      if (command.action === 'room_cancel') return cancel(room, command)
      return no('invalid')
    },
  }
}
