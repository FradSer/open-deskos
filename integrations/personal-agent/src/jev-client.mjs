import { capAnalysis } from './alma/pre-turn.mjs'
import { runPrivateTask } from './durable-private-task.mjs'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { withOpenDeskOSClient } from './model-client-identity.mjs'

const isJevModel = value => typeof value === 'string' && /^jev-[a-zA-Z0-9_.-]{1,60}$/.test(value)

// Only fixed codes cross the resident status boundary. Keep upstream bodies and credentials private.
class JevRequestError extends Error {
  constructor(code, message = code === 'missing_credential' ? 'Jev credential missing or unavailable' : 'Jev unavailable or invalid response') {
    super(message)
    this.code = code
  }
}

/** Bound bytes before Pi parses successful or failed classifier responses. */
async function boundedResponse(response, signal, onFailure) {
  const limit = 32768
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {})
    onFailure(); throw new JevRequestError('invalid_response')
  }
  if (!response.body) throw new JevRequestError('invalid_response')
  let size = 0
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > limit) { onFailure(); throw new JevRequestError('invalid_response') }
      controller.enqueue(chunk)
    },
  }), { signal })
  return new Response(body, {status: response.status, statusText: response.statusText, headers: response.headers})
}

/** Native Pi classifier adapter. Host judgments retain their existing Noul contract. */
export function createJevClient({ env = process.env, fetchImpl = fetch, runtime = undefined } = {}) {
  const rawProvider = env.ODK_JEV_PROVIDER || 'typesafe'
  const provider = ['opencode-zen', 'zen'].includes(rawProvider) ? 'opencode' : rawProvider
  if (!['typesafe', 'opencode'].includes(provider)) throw new JevRequestError('configuration', 'Invalid Jev provider configuration')
  let model = env.ODK_JEV_MODEL || (provider === 'opencode' ? 'jev-1.13' : 'jev-latest')
  if (['jev-free', 'free'].includes(model)) model = 'jev-1.13-free'
  const timeout = Number(env.ODK_JEV_TIMEOUT_MS ?? 10000)
  if (!isJevModel(model) || !Number.isInteger(timeout) || timeout < 1000 || timeout > 30000) throw new JevRequestError('configuration', 'Invalid Jev configuration')

  /** @param {import('@earendil-works/pi-ai').Models} models */
  async function classify(models, requestSignal, state, questions) {
    let status, received = false, transportError, responseError
    const configured = models.getModelOfType('classifier', provider, model)
    if (!configured) throw new JevRequestError('configuration')
    const selected = env.ODK_JEV_BASE_URL ? { ...configured, baseUrl: env.ODK_JEV_BASE_URL.replace(/\/+$/, '').replace(/\/systemone$/, '') } : configured
    if (env.ODK_JEV_BASE_URL) {
      let url
      try { url = new URL(selected.baseUrl) } catch { throw new JevRequestError('configuration') }
      if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:'
        || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new JevRequestError('configuration')
    }
    const auth = await models.getAuth(selected, {signal: requestSignal, env})
    if (!auth) throw new JevRequestError('missing_credential')
    if (env.ODK_JEV_BASE_URL && auth.auth.baseUrl && auth.auth.baseUrl.replace(/\/+$/, '') !== selected.baseUrl) throw new JevRequestError('configuration')
    requestSignal.throwIfAborted()
    const nativeQuestions = Object.fromEntries(Object.entries(questions).map(([id, question]) => [id, {
      ...question, type: question.type === 'noul' ? 'bool' : question.type,
      instructions: typeof question.instructions === 'string' ? question.instructions : JSON.stringify(question.instructions),
    }]))
    const result = await models.classify(selected, {state, questions: nativeQuestions}, {
      signal: requestSignal, env, maxRetries: 0, timeoutMs: timeout,
      // Pi constructs, authenticates and parses the request. Keep the host's redirect policy
      // and capture only failure categories, never upstream bodies or credential details.
      fetch: async (url, options) => {
        try {
          const response = await fetchImpl(url, {...options, redirect: 'error'})
          received = true; status = response.status
          return await boundedResponse(response, requestSignal, () => { responseError = 'invalid_response' })
        } catch (error) { transportError = error?.name; throw error }
      },
    })
    requestSignal.throwIfAborted()
    if (result.stopReason !== 'stop') throw new JevRequestError(
      responseError ?? (status === 401 || status === 403 ? 'auth_rejected' : status === 429 ? 'rate_limited'
        : status >= 500 ? 'upstream' : status >= 400 ? 'request_rejected'
          : transportError === 'TimeoutError' ? 'timeout' : received ? 'invalid_response' : 'network'))
    if (!isJevModel(result.model) || !result.answers || Array.isArray(result.answers)
      || Object.keys(result.answers).length !== Object.keys(questions).length) throw new JevRequestError('invalid_response')
    const answers = Object.fromEntries(Object.entries(questions).map(([id, question]) => {
      const answer = result.answers[id]
      if (!answer || answer.type !== nativeQuestions[id].type) throw new JevRequestError('invalid_response')
      if (question.type === 'noul') {
        if (answer.type !== 'bool' || !Number.isFinite(answer.probability) || answer.probability < 0 || answer.probability > 1) throw new JevRequestError('invalid_response')
        return [id, {type: 'noul', noul: answer.probability}]
      }
      return [id, answer]
    }))
    return {model: result.model, answers}
  }

  return async ({ state, questions, signal = undefined }) => {
    // Both stages consume the same budget. Bound the actual classifier
    // inside its task so cancellation can drain and close the Harness.
    const until = Date.now() + timeout
    let owned
    try {
      signal?.throwIfAborted()
      if (!questions || !Object.keys(questions).length || Object.keys(questions).length > 256
        || Buffer.byteLength(JSON.stringify({ state, questions })) > 96000) throw new JevRequestError('configuration')
      const current = await capAnalysis(async (live, active) => {
        if (runtime) return typeof runtime === 'function' ? runtime() : runtime
        const created = await ModelRuntime.create({ signal: active, allowModelNetwork: false, refreshOnCreate: false })
        if (live()) owned = created
        else await created.dispose()
        return created
      }, until - Date.now(), signal)
      signal?.throwIfAborted()
      return await runPrivateTask({ name: 'odk.jev-classifier', models: withOpenDeskOSClient(current), signal }, (active, models) =>
        capAnalysis((_live, requestSignal) => classify(models, requestSignal, state, questions), until - Date.now(), active))
    } catch (error) {
      signal?.throwIfAborted()
      if (error?.name === 'TimeoutError') throw new JevRequestError('timeout')
      if (error instanceof JevRequestError) throw error
      throw new JevRequestError('network')
    } finally {
      try { await owned?.dispose() }
      catch { throw new JevRequestError('network') }
      finally { signal?.throwIfAborted() }
    }
  }
}


/** Use a public sample to verify startup access and the typed response shape. */
export async function checkJevAuthentication({ env = process.env, fetchImpl = fetch, signal = undefined, runtime = undefined } = {}) {
  signal?.throwIfAborted()
  if (env.ODK_JEV_PROVIDER === 'disabled') return { status: 'disabled' }
  try {
    const request = createJevClient({ env, fetchImpl, runtime })
    const result = await request({ signal,
      state: { purpose: 'Open DeskOS startup authentication check', sample: 'The desk is checking its Jev connection.' },
      questions: { startup: { type: 'noul', instructions: 'Does the supplied sample say that the desk is checking its Jev connection?',
        criteria: { true: 'The sample describes the connection check.', false: 'The sample does not describe the connection check.' } } },
    })
    const answer = result.answers.startup
    if (answer?.type !== 'noul' || !Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1) throw new JevRequestError('invalid_response')
    return { status: 'verified' }
  } catch (error) {
    signal?.throwIfAborted()
    const code = error instanceof JevRequestError ? error.code : 'configuration'
    return ['missing_credential', 'auth_rejected'].includes(code) ? { status: code } : { status: 'unavailable', reason: code }
  }
}
