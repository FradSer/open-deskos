import { runPrivateTask } from './durable-private-task.mjs'
import { capAnalysis } from './alma/pre-turn.mjs'
import { qwenAsrBody, openaiCompatibleForm, outputText } from './alma/speech.mjs'
import { readFile, stat } from 'node:fs/promises'
import { AudioLimitError } from './errors.mjs'

/**
 * @typedef {object} TranscriptionConfig
 * @property {string} url The endpoint the declared provider expects.
 * @property {string} [provider] `openai` for the multipart upload, `aliyun` for the cloud JSON request.
 * @property {string} model The provider's own model name.
 * @property {string} [keyFile] Credential file; the `aliyun` provider reads its bearer from the environment instead.
 * @property {string} [language] A provider language code, or `auto` to ask the provider to identify it.
 * @property {string} [prompt] Transcription context; empty omits it.
 * @property {number} [maxAudioBytes] Upload bound, checked before the credential or the audio is read.
 * @property {number} [timeoutMs]
 */
// The one cloud request shape Aliyun/Qwen accepts on both dashscope.aliyuncs.com and the MaaS
// proxy: a multimodal generation call whose only user content is the recording. `/chat/completions`
// and a top-level `messages` field are rejected by those endpoints, so the model is declared by the
// desk and the audio is inlined as a WAV data URI because these endpoints do not read local paths.
const cloudModel = 'qwen3-asr-flash'

/** @param {string} [prompt] */
export function transcriptionPrompt(prompt = '') {
  if (prompt.length > 1024) throw Error('Invalid transcription prompt')
  return prompt
}

/** @param {string} [port] */
export function transcriptionBridge(port) {
  if (port === undefined) return undefined
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw Error('Invalid transcription port')
  return `http://127.0.0.1:${port}/inference`
}

/** @param {URL} url */
export function isLoopbackUrl(url) {
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host === 'localhost.' || host === '[::1]') return true
  const octets = host.split('.')
  return octets.length === 4 && octets[0] === '127' && octets.every(octet => /^\d{1,3}$/.test(octet) && Number(octet) < 256)
}

/**
 * The device-local transcription contract: the whisper.cpp inference path on loopback, which ignores
 * a bearer and therefore needs no cloud credential. The provisioned bridge is plain HTTP; an https
 * loopback endpoint at the same path is treated identically because it is still the desk's own
 * service. Nothing outside that path and interface is device-local, so every other endpoint keeps
 * its credential and its cloud request fields.
 * @param {URL} url
 */
export function isDeviceLocalStt(url) {
  return ['http:', 'https:'].includes(url.protocol) && isLoopbackUrl(url) && url.pathname === '/inference'
}

/**
 * The declared transcription transport. `openai` is the multipart contract, `aliyun` the verified
 * cloud JSON contract; a desk without a local model declares `aliyun` explicitly rather than
 * letting the endpoint imply it. Anything else is refused before the recording or the credential
 * is touched, and the configured value never appears in the error.
 * @param {string} [provider]
 */
export function transcriptionProvider(provider = 'openai') {
  if (provider !== 'openai' && provider !== 'aliyun') throw Error('Invalid transcription provider')
  return provider
}

/** @param {string} [language] */
export function transcriptionLanguage(language = 'auto') {
  if (language !== 'auto' && !/^[a-z]{2,3}$/.test(language)) {
    throw Error('Invalid transcription language')
  }
  return language
}

/** @param {string} [keyFile] */
async function credential(keyFile) {
  if (!keyFile) throw Error('Missing transcription credential')
  const key = (await readFile(keyFile, 'utf8')).trim()
  if (!key) throw Error('Missing transcription credential')
  return key
}

/** The cloud bearer comes from the environment, so a desk can transcribe without a credential file. */
function cloudCredential(environment) {
  const key = typeof environment.ALIYUNCS_TOKEN === 'string' ? environment.ALIYUNCS_TOKEN.trim() : ''
  if (!key) throw Error('Missing transcription credential')
  return key
}

/**
 * This transport sends the recorded audio and a bearer to a third party, so it applies the endpoint
 * rule Open DeskOS startup applies: no credentials in the URL, HTTPS, and plain HTTP only for a
 * declared loopback proxy.
 * @param {URL} url
 */
export function isTranscriptionEndpoint(url) {
  return !url.username && !url.password && url.port !== '0'
    && (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackUrl(url)))
}

/** @param {string} path @param {number} [maxAudioBytes] */
async function assertRecordingSize(path, maxAudioBytes) {
  const limit = maxAudioBytes ?? 25_000_000
  if ((await stat(path)).size > limit) throw new AudioLimitError(limit)
}

class OversizeResponse extends Error {}
class EmptyTranscript extends Error {}

/** @param {Response} response @param {AbortSignal} signal */
async function readResponse(response, signal) {
  if (!response.body) throw Error('Missing response')
  const reader = response.body.getReader()
  const stop = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const chunks = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > 65_536) {
        stop()
        throw new OversizeResponse('Response too large')
      }
      chunks.push(value)
    }
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!result || typeof result !== 'object') throw Error('Invalid response')
    return result
  } finally {
    signal.removeEventListener('abort', stop)
    reader.releaseLock()
  }
}

/** @param {string} path
 * @param {TranscriptionConfig} config
 * @param {AbortSignal} [signal]
 * @param {typeof fetch} [fetcher]
 * @param {NodeJS.ProcessEnv} [environment]
 */
export async function transcribe(path, config, signal, fetcher = fetch, environment = process.env) {
  const cloud = transcriptionProvider(config.provider) === 'aliyun'
  const language = transcriptionLanguage(config.language)
  const prompt = transcriptionPrompt(config.prompt)
  const url = new URL(config.url)
  if (!isTranscriptionEndpoint(url)) throw Error('Invalid transcription URL')
  await assertRecordingSize(path, config.maxAudioBytes)
  const deviceLocal = !cloud && isDeviceLocalStt(url)
  // Authorize the selected transport before reading audio. A loopback
  // inference server needs no key. DashScope never opens the key file.
  const headers = {}
  if (!deviceLocal) {
    const key = cloud ? cloudCredential(environment) : await credential(config.keyFile)
    headers.Authorization = `Bearer ${key}`
  }
  if (cloud) headers['Content-Type'] = 'application/json'
  const audio = await readFile(path)
  const body = cloud
    ? qwenAsrBody({ model: config.model || cloudModel, audio, language, prompt })
    : openaiCompatibleForm({ model: config.model, audio, language, prompt, deviceLocal })
  try {
    return await runPrivateTask({ name: 'odk.transcription', signal }, active =>
      capAnalysis(async (live, requestSignal) => {
        const response = await fetcher(url.href, { method: 'POST', headers, body, signal: requestSignal, redirect: 'error' })
        if (!response.ok || !live()) {
          await response.body?.cancel()
          throw Error('Transcription failed')
        }
        const result = await readResponse(response, requestSignal)
        const text = cloud ? outputText(result) : result.text
        if (typeof text !== 'string' || !text.trim()) throw new EmptyTranscript('Empty transcript')
        return text.trim()
      }, config.timeoutMs ?? 45_000, active))
  } catch (error) {
    if (error instanceof EmptyTranscript || (!cloud && error instanceof OversizeResponse)) throw error
    throw Error('Transcription failed')
  }
}
