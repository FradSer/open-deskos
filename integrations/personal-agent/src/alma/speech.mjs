// Ported from yetone/alma electron/speech/{wav,dashscope,dashscope-ws,openai-compatible}.ts
// at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
// The host streams mono PCM to disk. Encode only the header of encodeWav
// so the capture and the remote validator use the same wire format.
export function pcm16Header(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > 0xffffffff - 36) throw Error('WAV size limit exceeded')
  const channels = 1, bitsPerSample = 16, sampleRate = 16000
  const blockAlign = channels * bitsPerSample / 8
  const out = Buffer.alloc(44)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(36 + bytes, 4)
  out.write('WAVE', 8, 'ascii')
  out.write('fmt ', 12, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(channels, 22)
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * blockAlign, 28)
  out.writeUInt16LE(blockAlign, 32)
  out.writeUInt16LE(bitsPerSample, 34)
  out.write('data', 36, 'ascii')
  out.writeUInt32LE(bytes, 40)
  return out
}

const CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/

export function joinSentences(parts) {
  let out = ''
  for (const p of parts.map(s => s.trim()).filter(Boolean)) {
    out += out && !CJK.test(out.slice(-1)) && !CJK.test(p[0]) ? ' ' + p : p
  }
  return out
}

// Reject missing or malformed transcripts before they can become a command.
function fragments(parts) {
  if (!parts.length || parts.some(p => typeof p?.text !== 'string')) throw Error('Transcription failed')
  return parts.map(p => p.text)
}

export function outputText(json) {
  const o = json.output
  const choice = o?.choices?.[0]
  if (choice?.finish_reason !== undefined && choice.finish_reason !== 'stop') throw Error('Transcription failed')
  const content = choice?.message?.content
  if (Array.isArray(content)) return fragments(content).join('')
  if (typeof o?.text === 'string') return o.text
  const s = o?.sentence
  if (Array.isArray(s)) return joinSentences(fragments(s))
  if (typeof s?.text === 'string') return s.text
  throw Error('Transcription failed')
}

// The resident declares Qwen ASR, accepts optional host vocabulary and retains
// the WAV media type required by both of its supported DashScope endpoints.
export function qwenAsrBody({ model, audio, language, prompt }) {
  const asrOptions = language === 'auto' ? { enable_itn: false, enable_lid: true } : { enable_itn: false, language }
  const messages = []
  if (prompt) messages.push({ role: 'system', content: [{ text: prompt }] })
  messages.push({ role: 'user', content: [{ audio: 'data:audio/wav;x-pcm-16bit;base64,' + audio.toString('base64') }] })
  return JSON.stringify({ model, input: { messages }, parameters: { result_format: 'message', asr_options: asrOptions } })
}

export function openaiCompatibleForm({ model, audio, language, prompt, deviceLocal }) {
  const form = new FormData()
  form.append('file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav')
  form.append('model', model)
  if (language !== 'auto' || deviceLocal) form.append('language', language)
  if (deviceLocal) form.append('translate', 'false')
  if (prompt) form.append('prompt', prompt)
  return form
}
