// Ported from yetone/alma electron/server.ts and server-go/internal/genreg
// at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
// A Durable submission takes the place of streamTurn. The host keeps its
// owner and tool checks through publication.
import { randomUUID } from 'node:crypto'
import { getFinalResponseText } from './assistant-output.mjs'
import { GenerationRegistry } from './generation-registry.mjs'
import { composeOwnerPrompt, retainedOwnerPrompt } from './turn-context.mjs'
import { OWNER_HISTORY_ENTRY } from '../history-evidence.mjs'

// A session can have several adapters. Claims span all of them and owner cleanup.
const sessionGenerations = new WeakMap()

/** @typedef {Awaited<ReturnType<typeof import('../durable-agent-session.mjs').createDurableAgentSession>>['session']} ResidentSession
 * @param {Pick<ResidentSession, 'isStreaming'|'subscribe'|'abort'|'dispose'|'prompt'> &
 * Partial<Pick<ResidentSession, 'scheduledRequestId'|'recover'|'hasBufferedConnectorCompletion'|'validateConnectorPublication'>>} session
 * @param {{stopThreadSubagents?: () => void, beginTurn: (text: string, owner?: import('../session-replies.mjs').OwnerTurn, signal?: AbortSignal) => void | Promise<void>, ownerHistory?: () => {analysis?: boolean | string, historyQuery: boolean, historyEligible: boolean, historyUserOnly: boolean}, forwardReply?: (text: string, reply: import('../session-replies.mjs').BoundSessionReply, owner: import('../session-replies.mjs').OwnerTurn | undefined, signal: AbortSignal) => Promise<string>, context?: () => Promise<string>, memory?: () => import('../durable-agent-session.mjs').OwnerMemoryProjection | undefined, prepareTurn?: (text: string, signal: AbortSignal, reply?: import('../session-replies.mjs').BoundSessionReply, owner?: import('../session-replies.mjs').OwnerTurn) => Promise<{context?: string}>, streamResponse?: () => boolean, afterTurn?: (text: string, answer: string, signal: AbortSignal) => Promise<string>}} hooks */
export function sessionAdapter(session, hooks = { beginTurn: (_text) => {} }) {
  const generations = sessionGenerations.get(session) ?? new GenerationRegistry()
  sessionGenerations.set(session, generations)
  const thread = 'root'
  let activeController, stoppable
  let closing, stopping
  function abort() {
    if (!activeController || activeController.signal.aborted) return stopping ?? Promise.resolve()
    stoppable = undefined
    activeController.abort()
    // Stop the stream before a queued provider completion can win the race.
    try { stopping = Promise.resolve(session.abort()) }
    catch (error) { stopping = Promise.reject(error) }
    return stopping
  }
  return {
    /** @param {string} text @param {(snapshot: string) => void} [onResponseSnapshot] @param {import('../session-replies.mjs').BoundSessionReply} [reply] @param {import('../session-replies.mjs').OwnerTurn} [owner] */
    prompt: async (text, onResponseSnapshot, reply = undefined, owner = undefined) => {
      if (closing) throw Error('Personal Agent is closed')
      const requestId = session.scheduledRequestId ?? owner?.id ?? randomUUID()
      if (session.isStreaming || !generations.claimIdle(thread, requestId)) throw Error('Agent request already in progress')
      const controller = activeController = new AbortController()
      if (!reply && !owner?.readOnly && requestId === owner?.id) stoppable = requestId
      let generation
      const current = () => !controller.signal.aborted && generations.isCurrent(generation)
      const publish = snapshot => {
        if (current() && !session.hasBufferedConnectorCompletion?.() && hooks.streamResponse?.() !== false) onResponseSnapshot?.(snapshot)
      }
      async function attempt(input, turnOptions, report) {
        const owner = generation
        const response = responseSnapshots(report)
        let receiving = true
        const unsubscribe = session.subscribe(event => {
          if (receiving && !controller.signal.aborted && generations.isCurrent(owner)) response.accept(event)
        })
        try {
          await session.prompt(input, { requestId: owner.turnId, ...turnOptions })
          controller.signal.throwIfAborted()
          return response.result()
        } finally {
          receiving = false
          unsubscribe()
        }
      }
      try {
        if (reply && hooks.forwardReply) {
          const answer = await hooks.forwardReply(text, reply, owner, controller.signal)
          controller.signal.throwIfAborted()
          onResponseSnapshot?.(answer)
          return answer
        }
        const prepared = await hooks.prepareTurn?.(text, controller.signal, reply, owner)
        controller.signal.throwIfAborted()
        await session.recover?.(controller.signal)
        controller.signal.throwIfAborted()
        generation = generations.own(thread, requestId, requestId)
        if (!generation) throw Error('Agent request lost its claim')
        await hooks.beginTurn(text, owner, controller.signal)
        controller.signal.throwIfAborted()
        const context = hooks.context ? await hooks.context() : ''
        controller.signal.throwIfAborted()
        const memory = hooks.memory?.()
        const input = composeOwnerPrompt({ referenceContext: context, toolContext: prepared?.context ?? '', request: text })
        const journalInput = retainedOwnerPrompt(context, text)
        const entry = hooks.ownerHistory ? { kind: OWNER_HISTORY_ENTRY,
          data: { ownerOffset: journalInput.length - text.length, ...hooks.ownerHistory() } } : undefined
        const draft = await attempt(input, { ...(input === journalInput ? {} : { journalInput }), ...(memory ? { memory } : {}), ...(entry ? { entry } : {}) }, publish)
        const result = hooks.afterTurn ? await hooks.afterTurn(text, draft, controller.signal) : draft
        controller.signal.throwIfAborted()
        await session.validateConnectorPublication?.()
        controller.signal.throwIfAborted()
        if (session.hasBufferedConnectorCompletion?.()) onResponseSnapshot?.(result)
        else if (result !== draft) publish(result)
        return result
      } finally {
        // Alma turns/finwindow.go closes the stop gate before final cleanup.
        // Withdraw the display action at that same boundary. Keep the claim.
        stoppable = undefined
        try {
          try { owner?.finishGeneration?.() }
          finally { await hooks.beginTurn('') }
        } finally {
          if (stopping) await stopping.catch(() => {})
          if (generation) generations.end(thread, requestId, generation.gid)
          else generations.release(requestId)
          activeController = undefined
          stopping = undefined
        }
      }
    },
    abort,
    // Adapted from yetone/alma server-go/internal/threads/{genctl,localstop}.go
    // at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7. Only an explicit owner
    // stop also cancels delegations. Keep the claim until Durable releases it.
    stopTurn(ownerTurnId) {
      if (!ownerTurnId || ownerTurnId !== stoppable || closing) return false
      void abort().catch(() => {})
      try { hooks.stopThreadSubagents?.() }
      catch { console.warn(JSON.stringify({ event: 'delegation_stop_failed' })) }
      return true
    },
    close() {
      if (closing) return closing
      if (!activeController && generations.busy(thread)) return closing = Promise.resolve()
      activeController?.abort()
      return closing = Promise.resolve(session.dispose())
    },
  }
}

function responseSnapshots(onSnapshot) {
  const completed = []
  let committed = ''
  let failed = false
  let published = ''
  const publish = (snapshot = committed) => {
    if (snapshot !== published) { published = snapshot; onSnapshot?.(snapshot) }
  }
  return {
    /** @param {{type: 'message_update'|'message_end', message: import('@earendil-works/pi-ai').AssistantMessage,
     * assistantMessageEvent?: {type: string}, parentToolCallId?: string}} event */
    accept(event) {
      if (event.parentToolCallId !== undefined || event.message?.role !== 'assistant') return
      if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
        publish(getFinalResponseText(event.message) || committed)
      } else if (event.type === 'message_end') {
        failed = ['error', 'aborted', 'length'].includes(event.message.stopReason)
        if (!failed) {
          // Pi ends each tool step with a separate assistant message. A final
          // reply replaces all of its progress, including text after a call.
          if (event.message.stopReason === 'stop' && getFinalResponseText(event.message).trim()) completed.length = 0
          // Never retain thinking, arguments or the contents of a tool result.
          for (const part of event.message.content) {
            if (part.type === 'text') completed.push({ type: 'text', text: part.text, textSignature: part.textSignature })
            else if (part.type === 'toolCall') completed.push({ type: 'toolCall' })
          }
          committed = getFinalResponseText({ content: completed })
        }
        publish()
      }
    },
    result() {
      if (failed) throw Error('Agent request failed')
      return committed
    },
  }
}
