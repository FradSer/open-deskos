// Adapted from yetone/alma electron/network.ts (createAbortController) and
// electron/pre-turn-analysis.ts (capAnalysis) at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7.
// See ../agent-tasks/ALMA-LICENSE. The host deadline includes Durable startup and cleanup.
import { judgmentFailureRecord, reportJudgmentDiagnostic } from '../errors.mjs'

export function generationDeadlineMs(value = 90000, operation = 'proactive generation') {
  const ms = Number(value)
  if (!Number.isInteger(ms) || ms < 1000 || ms > 180000) throw Error(`Invalid ${operation} timeout`)
  return ms
}

function generationScope(signal, duration, abort) {
  const controller = new AbortController()
  let rejectDeadline
  const deadline = new Promise((_, reject) => { rejectDeadline = reject })
  const stop = timedOut => {
    if (controller.signal.aborted) return
    const reason = timedOut
      ? Object.assign(Error('Suggestion generation timed out'), { code: 'generation_timeout' })
      : Object.assign(Error('Suggestion generation cancelled'), { code: 'generation_cancelled' })
    rejectDeadline(reason)
    controller.abort(reason)
    // A provider can fail to stop. Disposal and the original deadline still apply.
    try { Promise.resolve(abort()).catch(() => {}) } catch {}
  }
  const timer = setTimeout(() => stop(true), duration)
  const onAbort = () => stop(false)
  if (signal?.aborted) onAbort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    wait: work => Promise.race([deadline, work]),
    close() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

function observeLateCleanup(disposal) {
  void disposal.catch(() => { console.error('Isolated generation cleanup failed'); process.exitCode = 1 })
}

export async function generateWithinDeadline({
  create, prompt, validate = undefined, signal, timeoutMs, onDiagnostic = undefined,
  serialize = JSON.stringify, parse = JSON.parse,
  formatCorrection = /** @type {string | null | ((error: unknown) => string)} */ (null),
}, input) {
  const reportFailure = (phase, error, options) => {
    if (typeof onDiagnostic !== 'function') return
    try { reportJudgmentDiagnostic(onDiagnostic, judgmentFailureRecord(phase, error, options)) } catch { /* Diagnostics are optional. */ }
  }
  let duration
  try { duration = generationDeadlineMs(timeoutMs) }
  catch (error) { reportFailure('configuration', error, { cleanup: 'not_started', attempt: 0 }); throw error }

  let session, phase = 'create', attempt = 0
  const scope = generationScope(signal, duration, () => session?.abort())
  const active = scope.signal
  const dispose = worker => Promise.resolve().then(() => worker.dispose())
  async function run() {
    active.throwIfAborted()
    const worker = await create(active)
    if (active.aborted) {
      observeLateCleanup(dispose(worker))
      active.throwIfAborted()
    }
    session = worker
    let request = input
    for (attempt = 1; ; attempt++) {
      phase = 'prompt'
      const text = serialize(request)
      active.throwIfAborted()
      const raw = await prompt(session, text)
      active.throwIfAborted()
      phase = 'parse'
      if (typeof raw !== 'string' || Buffer.byteLength(raw) > 16384) throw Error('Generated output too large')
      try {
        const content = raw.trim().replace(/^```(?:json)?\s*\n/, '').replace(/\n```$/, '')
        const result = parse(content)
        active.throwIfAborted()
        phase = 'validate'
        validate?.(result)
        active.throwIfAborted()
        return result
      } catch (error) {
        if (attempt === 2 || formatCorrection === null || active.aborted) throw error
        phase = 'correction'
        const correction = typeof formatCorrection === 'function' ? formatCorrection(error) : formatCorrection
        active.throwIfAborted()
        request = { ...input, formatCorrection: correction }
      }
    }
  }

  try {
    let answer, failure
    try { answer = await scope.wait(run()) }
    catch (error) { failure = { phase, error } }
    const disposal = session && dispose(session)
    if (disposal && !active.aborted) {
      try { await scope.wait(disposal) }
      catch (error) {
        if (!active.aborted) {
          reportFailure(failure?.phase ?? 'dispose', failure ? failure.error : error, { cleanup: 'failed', attempt, cleanupError: error })
          throw error
        }
      }
    }
    if (active.aborted) {
      if (disposal) observeLateCleanup(disposal)
      const timedOut = active.reason.code === 'generation_timeout'
      reportFailure(failure?.phase ?? 'dispose', failure ? failure.error : active.reason,
        { cleanup: 'pending', attempt, timedOut, cancelled: !timedOut })
      throw active.reason
    }
    if (failure) {
      reportFailure(failure.phase, failure.error, { cleanup: session ? 'completed' : 'not_started', attempt })
      throw failure.error
    }
    return answer
  } finally { scope.close() }
}
