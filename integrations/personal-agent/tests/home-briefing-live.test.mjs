import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

// The real SDK uses a synthetic stream. No provider or device is contacted.
const preload = 'data:text/javascript,' + encodeURIComponent(`
globalThis.fetch = async (url, options) => {
  if (String(url) !== 'https://example.invalid/v1/chat/completions') throw Error('Unexpected endpoint')
  const body = JSON.parse(options.body)
  if (body.model !== 'group/synthetic' || body.tools?.length) throw Error('Unexpected model or tools')
  const message = body.messages.findLast(message => message.role === 'user')
  const text = typeof message.content === 'string' ? message.content : message.content.map(part => part.text).join('')
  const request = JSON.parse(text.slice(text.indexOf('{')))
  const weather = request.variables.length === 2 && request.variables.every(fact => fact.icon === 'weather')
  const items = process.env.BAD_SELECTION ? [{ sources: [99999] }] : weather ? [{ sources: [1] }] : []
  const chunk = { id: 'overview', object: 'chat.completion.chunk', created: 0, model: body.model,
    choices: [{ index: 0, delta: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }] }
  return new Response('data: ' + JSON.stringify(chunk) + '\\n\\ndata: [DONE]\\n\\n', { headers: { 'Content-Type': 'text/event-stream' } })
}
`)

test('the Overview verifier honors native reasoning, valid abstention and distinct owner requirements', {
  skip: process.platform === 'win32', timeout: 30000,
}, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ov-')))
  const socketPath = join(dir, 'data.sock')
  const readings = ['pinned', 'optional', 'excluded'].map((id, index) => ({
    id, label: id, kind: 'app', serviceId: 'desk-weather', state: 'live', updatedAt: Date.now(),
    value: { temperatureC: 19 + index }, home: { mode: 'optional', priority: 1, icon: 'weather', fields: ['temperatureC'] },
  }))
  const reads = []
  const channel = createServer(socket => {
    socket.setEncoding('utf8')
    let data = ''
    socket.on('data', chunk => {
      data += chunk
      if (!data.includes('\n')) return
      const { command, id, readingId } = JSON.parse(data)
      if (readingId) reads.push(readingId)
      socket.end(JSON.stringify({ v: 1, ok: true, id, ...(command === 'list' ? { readings } : { reading: readings.find(row => row.id === readingId) }) }) + '\n')
    })
  })
  t.after(async () => {
    await new Promise(resolve => channel.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  await new Promise((resolve, reject) => channel.once('error', reject).listen(socketPath, resolve))
  await writeFile(join(dir, 'settings.json'), JSON.stringify({ defaultProvider: 'magpie', defaultModel: 'group/synthetic',
    defaultThinkingLevel: 'high', retry: { enabled: false }, compaction: { enabled: false } }))
  await writeFile(join(dir, 'models.json'), JSON.stringify({ providers: { magpie: {
    api: 'openai-completions', baseUrl: 'https://example.invalid/v1', apiKey: 'offline-only',
    models: [{ id: 'group/synthetic', reasoning: true, maxTokens: 8192 }],
  } } }))
  await writeFile(join(dir, 'overview-preferences.json'), JSON.stringify({ version: 1, mustShow: ['pinned'], privateSources: [], excludedSources: ['excluded'] }))
  const run = (output, extra = {}, ...args) => promisify(execFile)(process.execPath, ['--import', preload, 'scripts/test-home-briefing-live.mjs', '--run', ...args], {
    cwd: new URL('../', import.meta.url), timeout: 14000, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PI_OFFLINE: '1', PI_CODING_AGENT_DIR: dir,
      ODK_DATA_SOCKET: socketPath, ODK_OVERVIEW_LIVE_OUTPUT: join(dir, output), ODK_OVERVIEW_PREFERENCES_MD: join(dir, 'absent.md'), ...extra },
  })
  await run('valid')
  const report = JSON.parse(await readFile(join(dir, 'valid', 'report.json'), 'utf8'))
  assert.equal(report.passed, true)
  assert.equal(report.model, 'magpie/group/synthetic')
  assert.equal(report.thinkingLevel, 'high')
  assert(report.scenarios.length >= 6)
  assert(report.scenarios.filter(row => row.synthetic).every(row => row.state === 'empty' && !row.items.length && row.requests > 0))
  const connected = report.scenarios.find(row => !row.synthetic)
  assert.deepEqual(connected.consideredSources, ['optional', 'pinned'])
  assert.deepEqual(connected.items.flatMap(item => item.sources.map(source => source.id)).sort(), ['optional', 'pinned'])
  assert.equal(connected.selectedServices.length, 2)
  assert.equal(new Set(connected.selectedServices).size, 1)
  assert(reads.includes('optional') && !reads.includes('excluded'))
  assert.doesNotMatch(JSON.stringify(report), /offline-only/)
  await assert.rejects(run('invalid', { BAD_SELECTION: '1' }), error => error.code === 1)
  const invalid = JSON.parse(await readFile(join(dir, 'invalid', 'report.json'), 'utf8'))
  assert.equal(invalid.passed, false)
  assert(invalid.scenarios.some(row => row.failures.length))
  reads.length = 0
  await assert.rejects(run('typo', {}, '--syntethic-only'), error => error.code === 1)
  assert.deepEqual(reads, [])
  await run('isolated', {}, '--synthetic-only')
  assert.deepEqual(reads, [])
  const isolated = JSON.parse(await readFile(join(dir, 'isolated', 'report.json'), 'utf8'))
  assert.equal(isolated.passed, true)
  assert.equal(isolated.model, 'magpie/group/synthetic')
  assert.ok(isolated.scenarios.every(row => row.synthetic && row.requests > 0 && !Object.hasOwn(row, 'items')))
  assert.equal(isolated.scenarios.find(row => row.name === 'required-measurement').currentValueConfirmed, true)
  assert.equal(isolated.scenarios.find(row => row.name === 'required-book-progress')?.currentValueConfirmed, true)
  assert.doesNotMatch(JSON.stringify(isolated), /offline-only|pinned|Release audit/)
})
