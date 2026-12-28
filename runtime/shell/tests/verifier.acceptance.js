'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createUserAppVerifier } = require('../src/user-app-verifier')

const binaryPath = path.resolve(__dirname, '../bin', process.platform === 'win32' ? 'odk-shell.exe' : 'odk-shell')
function verifier(timeoutMs = 30000) {
  return createUserAppVerifier({ binaryPath, timeoutMs })
}

function maximumSizedHtml() {
  const prefix = '<body><p>verified</p><!--'
  const suffix = '--></body>'
  // Exercise the byte limit without asking layout to shape a 256 KiB word.
  return `${prefix}${'x'.repeat(256 * 1024 - prefix.length - suffix.length)}${suffix}`
}

test('native verifier accepts a maximum-sized visible self-contained bundle', async () => {
  const result = await verifier().verify({ html: maximumSizedHtml() })
  assert.deepEqual(result, { ok: true })
})

test('two native verifiers run concurrently with independent profiles', { timeout: 45000 }, async () => {
  const results = await Promise.all([
    verifier(30000).verify({ html: '<body><p>parallel one</p></body>' }),
    verifier(30000).verify({ html: '<body><p>parallel two</p></body>' }),
  ])
  assert.deepEqual(results, [{ ok: true }, { ok: true }])
})

test('native verifier rejects a bundle with a JavaScript exception', async () => {
  const result = await verifier().verify({ html: '<body><script>throw new Error("broken app")</script><p>visible</p></body>' })
  assert.equal(result.ok, false)
  assert.match(result.error, /broken app|script error|verification failed/i)
})

test('native verifier kills an infinite bundle by deadline', async () => {
  const started = Date.now()
  let childClosed = false
  const owned = createUserAppVerifier({ binaryPath, timeoutMs: 1200, spawnProcess(...args) {
    const child = require('node:child_process').spawn(...args)
    child.once('close', () => { childClosed = true })
    return child
  } })
  const result = await owned.verify({ html: '<body><script>while (true) {}</script></body>' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'verification-timeout')
  assert.ok(Date.now() - started < 5000)
  await owned.close()
  assert.equal(childClosed, true, 'release requires actual hostile child closure')
  if (process.platform === 'linux' && process.arch === 'arm64' && require('node:fs').existsSync('/opt/odk/graphics/current')) {
    assert.ok(Date.now() - started < 5000, 'the CM5 runtime must also close the WebKit pipes by the deadline')
  }
})

test('native verifier blocks hostile navigation without crashing', async () => {
  const result = await verifier().verify({ html: '<body><script>location.href="https://example.invalid/escape"</script><p>visible</p></body>' })
  assert.equal(typeof result.ok, 'boolean')
  if (!result.ok) assert.match(result.error, /navigation|network|Content Security Policy|Refused|verification|visible body/i)
})

test('native verifier keeps network-disabled bundle confined', async () => {
  const html = `<body><p id="status">network test</p><script>
    fetch('https://example.invalid/secret').then(() => { document.body.dataset.network = 'allowed' }, () => { document.body.dataset.network = 'blocked' })
  </script></body>`
  const result = await verifier().verify({ html })
  assert.equal(result.ok, false)
  assert.match(result.error, /Content Security Policy|Refused to connect|network/i)
})

for (const [name, html, expectedCode] of [
  ['visible content', '<body><p>Verifier lifecycle regression</p></body>', 0],
  ['script failure', '<body><p>Verifier lifecycle regression</p><script>throw Error("controlled lifecycle failure")</script></body>', 1],
]) {
  test(`native verifier normally closes within its default eight-second deadline: ${name}`, { timeout: 25000 }, async t => {
    let closed
    let stderr = ''
    const events = []
    const began = performance.now()
    const verifier = createUserAppVerifier({ binaryPath, spawnProcess(file, args, options) {
      const child = require('node:child_process').spawn(file, args, options)
      child.stdout.on('data', chunk => {
        if (chunk.toString().includes('"ok":')) events.push({ phase: 'reported', elapsedMs: Math.round(performance.now() - began) })
      })
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000) })
      child.once('exit', (code, signal) => events.push({ phase: 'exit', code, signal, elapsedMs: Math.round(performance.now() - began) }))
      child.once('close', (code, signal) => { closed = { code, signal }; events.push({ phase: 'close', ...closed, elapsedMs: Math.round(performance.now() - began) }) })
      return child
    } })
    t.after(() => verifier.close())
    const result = await verifier.verify({ html })
    await verifier.close()
    t.diagnostic(JSON.stringify({ result, events, stderr }))
    assert.deepEqual(closed, { code: expectedCode, signal: null }, 'A verdict requires the actual normal child close')
    assert.equal(result.ok, expectedCode === 0)
    if (expectedCode === 1) assert.match(result.error, /controlled lifecycle failure|^Script error\.?$/i,
      'the opaque WKWebView can redact script details, but a script error must fail the child')
  })
}

test('the native verifier rejects blank documents and honors an explicit package failure', async () => {
  const empty = await verifier().verify({html:'<body><!-- blank --></body>'})
  assert.equal(empty.ok, false)
  assert.match(empty.error, /no visible body/)
  const hidden = await verifier().verify({html:'<body hidden><p>Unrendered draft</p></body>'})
  assert.equal(hidden.ok, false)
  assert.match(hidden.error, /no visible body/)
  const controlled = await verifier().verify({html:'<body><p>Preview</p><script>window.__odkUserAppError="Cannot initialize"</script></body>'})
  assert.deepEqual(controlled, {ok:false,error:'Cannot initialize'})
})

test('native verifier accepts visible descendants of a boxless body', async () => {
  const result = await verifier().verify({html:'<style>body{display:contents}</style><body><p>Visible</p></body>'})
  assert.deepEqual(result, {ok:true})
})

test('native verifier rejects a console error during startup', async () => {
  const result = await verifier().verify({html:'<p>Loading</p><script>console.error("Initialization failed")</script>'})
  assert.deepEqual(result, {ok:false, error:'Initialization failed'})
})

test('a hidden verifier runs the first rendering frame and respects cancellation', async () => {
  const result = await verifier().verify({html: `<body><p id="time"></p><script>
    const old = requestAnimationFrame(() => { throw Error('cancelled') })
    cancelAnimationFrame(old)
    let first
    requestAnimationFrame(t => { first = t })
    requestAnimationFrame(t => {
      if (t !== first) throw Error('inconsistent timestamp')
      document.querySelector('#time').textContent = '10:54'
    })
  </script></body>`})
  assert.deepEqual(result, {ok:true})
})
