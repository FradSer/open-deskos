import { once } from 'node:events'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'

const sampleRate = 16_000
const maxBytes = 2 * 1024 * 1024

// Accept the resident's mono PCM and WAV files with extra chunks from audio converters.
function waveform(wav) {
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE'
      || wav.readUInt32LE(4) + 8 !== wav.length) return
  let pcm = false, data
  for (let offset = 12; offset < wav.length;) {
    if (offset + 8 > wav.length) return
    const id = wav.toString('latin1', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    offset += 8
    if (offset + size + (size % 2) > wav.length) return
    if (id === 'fmt ') {
      if (pcm || size < 16 || wav.readUInt16LE(offset) !== 1 || wav.readUInt16LE(offset + 2) !== 1
          || wav.readUInt32LE(offset + 4) !== sampleRate || wav.readUInt32LE(offset + 8) !== sampleRate * 2
          || wav.readUInt16LE(offset + 12) !== 2 || wav.readUInt16LE(offset + 14) !== 16) return
      pcm = true
    }
    if (id === 'data') {
      if (data || !pcm || !size || size % 2 || size > 60 * sampleRate * 2) return
      data = wav.subarray(offset, offset + size)
    }
    offset += size + (size % 2)
  }
  if (!data) return
  const samples = new Float32Array(data.length / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(2 * i) / 32768
  return samples
}

export function createBridge(recognize) {
  const limit = 4
  let accepted = 0, pending = Promise.resolve()
  const server = createServer({ requestTimeout: 10_000 }, async (req, res) => {
    const reply = (status, data) => {
      if (res.destroyed) return
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.method === 'GET' && req.url === '/health') return reply(200, { status: 'ok' })
    if (req.method !== 'POST' || req.url !== '/inference') return reply(404)
    if (!req.headers['content-length']) return reply(411)
    if (Number(req.headers['content-length']) > maxBytes) return reply(413)
    const type = req.headers['content-type']
    if (!/^multipart\/form-data;/i.test(type)) return reply(400)
    // Disconnected clients release their sockets before their queued work can finish.
    if (accepted >= limit) return reply(503)
    ++accepted
    try {
      const form = await new Response(req, { headers: { 'Content-Type': type } }).formData()
      const file = form.get('file')
      const language = form.get('language') ?? 'auto'
      if (['file', 'language', 'prompt', 'translate'].some(key => form.getAll(key).length > 1)
          || !(file instanceof Blob) || form.get('prompt') || !['auto', 'zh', 'en', 'ja', 'ko', 'yue'].includes(language)
          || (form.get('translate') ?? 'false') !== 'false') return reply(400)
      const samples = waveform(Buffer.from(await file.arrayBuffer()))
      if (!samples) return reply(400)
      const closed = () => res.destroyed
      const result = pending.then(() => closed() ? undefined : recognize(samples, language, closed))
      pending = result.then(() => {}, () => {})
      reply(200, { text: await result })
    } catch {
      reply(400)
    } finally {
      --accepted
    }
  })
  server.maxConnections = limit
  return server
}

if (import.meta.main && parentPort) {
  const { model, language } = workerData
  const { default: sherpa } = await import('sherpa-onnx-node')
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate, featureDim: 80 },
    modelConfig: {
      senseVoice: { model, language, useInverseTextNormalization: 0 },
      tokens: join(dirname(model), 'tokens.txt'), numThreads: 4, provider: 'cpu',
    },
  })
  parentPort.on('message', samples => {
    const stream = recognizer.createStream()
    stream.acceptWaveform({ samples, sampleRate })
    recognizer.decode(stream)
    parentPort.postMessage(recognizer.getResult(stream).text)
  })
  parentPort.postMessage('ready')
} else if (import.meta.main) {
  const { values } = parseArgs({ options: {
    m: { type: 'string' }, host: { type: 'string' }, port: { type: 'string' },
  } })
  const port = Number(values.port)
  if (values.host !== '127.0.0.1' || !/^\d{1,5}$/.test(values.port) || port < 1 || port > 65535) {
    throw Error('Invalid loopback endpoint')
  }
  // sherpa-onnx 2.0.4 setConfig resets the model's audio feature settings.
  // Terminate the old worker before loading the next language to bound native memory.
  let worker, active
  const fail = () => process.exit(1)
  async function load(language) {
    if (active === language) return
    if (worker) await worker.off('exit', fail).terminate()
    worker = new Worker(new URL(import.meta.url), { workerData: { model: values.m, language } })
    worker.once('exit', fail)
    await once(worker, 'message')
    active = language
  }
  await load('auto')
  createBridge(async (samples, language, closed) => {
    await load(language)
    if (closed()) return
    const response = once(worker, 'message')
    worker.postMessage(samples, [samples.buffer])
    return (await response)[0]
  }).listen(port, values.host)
}
