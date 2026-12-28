'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { findRepositoryRoot } = require('./helpers/repo-root')
const { buildUserAppDocument, USER_APP_CSP } = require('../src/user-app-content')
const { createUserAppVerifier } = require('../src/user-app-verifier')

const feature = fs.readFileSync(path.join(__dirname, 'features', 'user-app-runtime.feature'), 'utf8')

function verifier(timeoutMs = 30000) {
  return createUserAppVerifier({ timeoutMs })
}

test('BDD feature specifies opaque sandbox runtime guarantees and no CPU promise', () => {
  assert.match(feature, /Feature: Sandboxed self-contained user applications/)
  assert.match(feature, /Startup does not create resources after quit/)
  assert.match(feature, /a control listener that finishes after quit closes immediately/i)
  assert.match(feature, /independent native verification process exceeds its deadline/)
  assert.match(feature, /Retry cleanup after a verifier releases its profile lock/)
  assert.match(feature, /Runtime iframe CPU scheduling is not an isolation guarantee/)
  assert.doesNotMatch(feature, /unsafe-inline on the shell/i)
})

test('buildUserAppDocument injects token readiness without srcdoc', () => {
  const html = buildUserAppDocument('<body><p>ready</p></body>', { token: 'secret-token' })
  assert.match(html, /odk-user-app-ready/)
  assert.match(html, /secret-token/)
  assert.doesNotMatch(html, /srcdoc/i)
  assert.match(USER_APP_CSP, /connect-src 'none'/)
  assert.match(USER_APP_CSP, /frame-ancestors 'self' file:/)
})

test('verifier rejects oversized input before spawning a child', async () => {
  const result = await verifier().verify({ html: 'x'.repeat(256 * 1024 + 1) })
  assert.deepEqual(result, { ok: false, error: 'html-too-large' })
})

test('verifier hands the bundle over as a file and reads the result from one', async () => {
  const seen = []
  const spawnProcess = (command, args, options) => {
    const bundlePath = args[1]
    const resultPath = args[3]
    assert.equal(args[0], '--verify-package')
    assert.equal(args[2], '--result')
    const profilePath = options.env.WEBVIEW2_USER_DATA_FOLDER
    seen.push({ command, bundlePath, resultPath, profilePath, options, bundle: fs.readFileSync(bundlePath, 'utf8') })
    fs.writeFileSync(resultPath, `${JSON.stringify({ ok: true })}\n`, 'utf8')
    return fakeChild()
  }
  const html = maximumSizedHtml()
  const result = await createUserAppVerifier({ binaryPath: 'fixture-binary', spawnProcess }).verify({ html, manifestBytes: Buffer.alloc(500000), htmlBytes: Buffer.alloc(500000) })

  assert.deepEqual(result, { ok: true })
  assert.equal(seen.length, 1)
  const job = JSON.parse(seen[0].bundle)
  assert.ok(job.html.endsWith(html))
  assert.equal(typeof job.inspector, 'string')
  assert.ok(!job.inspector.includes(html), 'the inspector must load before the candidate')
  assert.ok(!job.html.includes('verifyDocument'), 'inspection is independent of candidate scripts')
  assert.ok(job.html.indexOf('Content-Security-Policy') < job.html.indexOf(html))
  assert.match(job.token, /^[a-f0-9-]{36}$/)
  assert.equal(job.theme, 'system')
  assert.equal('htmlBytes' in job || 'manifestBytes' in job, false)
  assert.equal(seen[0].options.env.ODK_WORKSPACE, undefined)
  assert.ok(path.isAbsolute(seen[0].bundlePath), 'the runner needs a path it can open')
  assert.ok(path.isAbsolute(seen[0].resultPath))
  assert.ok(path.isAbsolute(seen[0].profilePath))
  assert.equal(path.dirname(seen[0].profilePath), path.dirname(seen[0].bundlePath))
  assert.equal(seen[0].options.env.HOME, process.env.HOME, 'the runner uses a private WebView session')
  assert.equal(fs.existsSync(path.dirname(seen[0].bundlePath)), false, 'bundle, result and profile are cleaned after success')
})

function fakeChild({ close = true, onKill } = {}) {
  const { EventEmitter } = require('node:events')
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => { onKill?.() }
  child.pid = 4242
  if (close) setImmediate(() => child.emit('close', 0))
  return child
}

function maximumSizedHtml() {
  const prefix = '<body><p>verified</p><!--'
  const suffix = '--></body>'
  // Exercise the byte limit without asking layout to shape a 256 KiB word.
  return `${prefix}${'x'.repeat(256 * 1024 - prefix.length - suffix.length)}${suffix}`
}

test('verifier restarts bounded cleanup after the child closes and releases its profile lock', { timeout: 10000 }, async () => {
  const pending = []
  let child
  let closeObserved = false
  let lockReleased = false
  let rmAttempts = 0
  let killed = false
  let cleaned
  const cleanupCompleted = new Promise(resolve => { cleaned = resolve })
  const originalRmSync = fs.rmSync
  const originalProcessKill = process.kill
  fs.rmSync = (target, options) => {
    const directory = pending[0] && path.dirname(pending[0][1])
    if (directory && target === directory && !lockReleased) {
      rmAttempts++
      if (killed && rmAttempts === 41) queueMicrotask(() => { closeObserved = true; child.emit('close', 0) })
      if (closeObserved && rmAttempts > 41) lockReleased = true
      throw new Error('profile is still locked')
    }
    const result = originalRmSync(target, options)
    if (directory && target === directory) cleaned()
    return result
  }
  const closeAfterKill = () => { killed = true }
  process.kill = (pid, signal) => {
    if (pid === -4242) {
      closeAfterKill()
      return true
    }
    return originalProcessKill(pid, signal)
  }
  try {
    const result = await createUserAppVerifier({ binaryPath: 'fixture-binary', timeoutMs: 10, spawnProcess: (_command, args) => {
      pending.push(args)
      fs.writeFileSync(args[3], `${JSON.stringify({ ok: true })}\n`, 'utf8')
      child = fakeChild({ close: false, onKill: closeAfterKill })
      return child
    } }).verify({ html: '<body>locked profile</body>' })
    assert.deepEqual(result, { ok: false, error: 'verification-timeout' })
    await cleanupCompleted
    assert.ok(rmAttempts >= 41, `expected cleanup to encounter the exhausted retry budget, got ${rmAttempts}`)
    assert.equal(fs.existsSync(path.dirname(pending[0][1])), false)
  } finally {
    process.kill = originalProcessKill
    fs.rmSync = originalRmSync
  }
})

test('verifier cleans its temporary directory after timeout, abort and spawn failure', async () => {
  const pending = []
  const timeout = await createUserAppVerifier({ binaryPath: 'fixture-binary', timeoutMs: 10, spawnProcess: (_command, args) => {
    pending.push(args)
    return fakeChild({ close: false })
  } }).verify({ html: '<body>timeout</body>' })
  assert.deepEqual(timeout, { ok: false, error: 'verification-timeout' })
  assert.equal(fs.existsSync(path.dirname(pending[0][1])), false)

  const controller = new AbortController()
  const abortedPaths = []
  const abortedPromise = createUserAppVerifier({ binaryPath: 'fixture-binary', timeoutMs: 5000, spawnProcess: (_command, args) => {
    abortedPaths.push(args)
    return fakeChild({ close: false })
  } }).verify({ html: '<body>abort</body>' }, { signal: controller.signal })
  controller.abort()
  assert.deepEqual(await abortedPromise, { ok: false, error: 'verification-aborted' })
  assert.equal(fs.existsSync(path.dirname(abortedPaths[0][1])), false)

  const syncController = new AbortController()
  let syncKills = 0
  const originalProcessKill = process.kill
  process.kill = () => { syncKills++ }
  let syncAborted
  try {
    syncAborted = await createUserAppVerifier({ binaryPath: 'fixture-binary', timeoutMs: 10, spawnProcess: (_command, args) => {
      syncController.abort()
      return fakeChild({ close: false, onKill: () => { syncKills++ } })
    } }).verify({ html: '<body>sync abort</body>' }, { signal: syncController.signal })
    await new Promise(resolve => setTimeout(resolve, 30))
  } finally {
    process.kill = originalProcessKill
  }
  assert.deepEqual(syncAborted, { ok: false, error: 'verification-aborted' })
  assert.equal(syncKills, 1, 'a synchronous abort must not leave a deadline timer behind')

  const failedPaths = []
  const failed = await createUserAppVerifier({ binaryPath: 'fixture-binary', spawnProcess: (_command, args) => {
    failedPaths.push(args)
    throw new Error('fixture spawn failed')
  } }).verify({ html: '<body>spawn</body>' })
  assert.deepEqual(failed, { ok: false, error: 'fixture spawn failed' })
  assert.equal(fs.existsSync(path.dirname(failedPaths[0][1])), false)
})

test('the served package document publishes data through the system bridge it already carries', () => {
  const html = buildUserAppDocument('<body><p>ready</p></body>', { token: 'secret-token' })
  const posted = []
  const documentElement = { dataset: {}, style: { setProperty() {} } }
  const packageWindow = {
    document: { documentElement, readyState: 'complete', addEventListener() {} },
    addEventListener() {},
    setTimeout, clearTimeout,
  }
  packageWindow.parent = { postMessage: (message) => posted.push(message) }
  vm.runInNewContext(html.match(/<script>(\/\* Open DeskOS user-app readiness handshake \*\/[\s\S]*?)<\/script>/)[1], { window: packageWindow, globalThis: packageWindow, document: packageWindow.document, parent: packageWindow.parent, setTimeout, clearTimeout, AbortController })
  assert.equal(typeof packageWindow.odkPackageData?.publish, 'function', 'a package needs no new API surface to publish')
  packageWindow.odkPackageData.publish({ remaining_seconds: 90 })
  const dataMessages = () => posted.filter(message => message.type === 'odk-user-app-data')
  assert.deepEqual(JSON.parse(JSON.stringify(dataMessages().at(-1))), { type: 'odk-user-app-data', token: 'secret-token', data: { remaining_seconds: 90 } })
  packageWindow.odkPackageData.publish('not-an-object')
  assert.equal(dataMessages().length, 1, 'the bridge sends only an object')
})

test('deadline preserves a committed failure when the verifier cannot exit', async t => {
  const signals = []
  const originalKill = process.kill
  process.kill = (pid, signal) => { signals.push([pid, signal]); return true }
  t.after(() => { process.kill = originalKill })
  const result = await createUserAppVerifier({ timeoutMs: 20, spawnProcess: (_command, args) => {
    fs.writeFileSync(args[3], JSON.stringify({ ok: false, error: 'broken app' }))
    const child = fakeChild({ close: false })
    child.kill = signal => signals.push([child.pid, signal])
    return child
  } }).verify({ html: '<body>fixture</body>' })
  assert.deepEqual(signals, [[process.platform === 'win32' ? 4242 : -4242, 'SIGKILL']])
  assert.deepEqual(result, { ok: false, error: 'broken app' })
})

test('deadline never accepts success or console claims before verifier exit', async () => {
  for (const value of [null, { ok: true }, { ok: false, error: 42 }, { ok: false, error: '' }, { ok: false, error: 'x'.repeat(64 * 1024) }]) {
    const result = await createUserAppVerifier({ timeoutMs: 20, spawnProcess: (_command, args) => {
      fs.writeFileSync(args[3], JSON.stringify(value))
      const child = fakeChild({ close: false })
      child.pid = undefined
      setImmediate(() => child.stdout.emit('data', JSON.stringify({ ok: false, error: 'console claim' })))
      return child
    } }).verify({ html: '<body>fixture</body>' })
    assert.equal(result.error, 'verification-timeout')
  }
})

test('verifier drain waits for child closure and permits subsequent verification', async t => {
  let firstChild, count = 0
  const controller = new AbortController()
  const owned = createUserAppVerifier({ binaryPath: 'fixture-binary', spawnProcess(_command, args) {
    fs.writeFileSync(args[3], JSON.stringify({ ok: true }))
    const child = fakeChild({ close: ++count > 1 })
    child.pid = undefined
    if (count === 1) firstChild = child
    return child
  } })
  t.after(async () => { firstChild?.emit('close', 0); await owned.close() })
  const verifying = owned.verify({ html: '<body>Fixture</body>' }, { signal: controller.signal })
  controller.abort()
  assert.equal((await verifying).error, 'verification-aborted')
  assert.equal(typeof owned.drain, 'function')
  let finished = false
  const draining = owned.drain().then(() => { finished = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(finished, false)
  firstChild.emit('close', 0)
  await draining
  assert.equal((await owned.verify({ html: '<body>Next fixture</body>' })).ok, true)
  await owned.close()
})


test('the opaque bootstrap shares the detector and accepts Home capability only from its parent', () => {
  const html = buildUserAppDocument('<body>App</body>', { token: 'owned' })
  const root = new EventTarget(), parent = { postMessage: message => posted.push(message) }, posted = []
  const documentElement = { dataset: {}, style: { setProperty() {} }, contains: target => target === documentElement }
  const document = { documentElement, readyState: 'complete' }
  vm.runInNewContext(html.match(/<script>(\/\* Open DeskOS user-app readiness handshake \*\/[\s\S]*?)<\/script>/)[1], { window: root, document, parent, AbortController })
  function message(source, token) {
    const event = new Event('message'); Object.assign(event, { source, data: { type: 'odk-user-app-theme', token, returnHome: true } }); root.dispatchEvent(event)
  }
  function pinch() {
    for (const [type, span] of [['touchstart', 200], ['touchmove', 100], ['touchend', 0]]) {
      const event = new Event(type, { cancelable: true })
      Object.assign(event, { touches: span ? [0, 1].map(i => ({ identifier: i, target: documentElement, clientX: 300 + (i ? span / 2 : -span / 2), clientY: 200 })) : [] })
      root.dispatchEvent(event)
    }
  }
  const returns = () => posted.filter(message => message.type === 'odk-user-app-return-home')
  pinch(); message({}, 'owned'); pinch(); message(parent, 'old'); pinch()
  assert.equal(returns().length, 0)
  message(parent, 'owned'); pinch()
  assert.deepEqual(JSON.parse(JSON.stringify(returns())), [{ type: 'odk-user-app-return-home', token: 'owned' }])
  root.dispatchEvent(new Event('pagehide')); pinch()
  assert.equal(returns().length, 1, 'disposal removes the detector')
})

test('authoring kit emits exact single-file ODK components and opts into uPlot', () => {
  const { assemble } = require(path.join(findRepositoryRoot(__dirname), '.agents/skills/odk-widget/components/inline.cjs'))
  const draft = `<!doctype html><html><head><meta charset="utf-8"><!-- odk:components --></head><body><main>Reading</main></body></html>`
  const appDraft = draft.replace('<!-- odk:components -->', '<!-- odk:basecoat --><!-- odk:components --><!-- odk:trend -->')
  const widget = assemble(draft)
  const app = assemble(appDraft)
  assert.match(widget, /odkComponents/)
  assert.doesNotMatch(widget, /--odk-graphic-texture|conic-gradient/)
  assert.match(app, /odkAppearanceGraphics\?\.setRegion/)
  assert.doesNotMatch(app, /feMorphology|odk-trend-pixelate/)
  assert.doesNotMatch(widget, /Basecoat/)
  assert.doesNotMatch(widget, /odkTrend/)
  assert.match(app, /odkTrend/)
  assert.match(app, /\.btn/)
  assert.match(app, /uPlot/)
  assert.doesNotMatch(app, /<script[^>]*\ssrc\s*=|<link[^>]*\shref\s*=/i)
  assert.ok(Buffer.byteLength(app) < 256 * 1024)
  assert.equal(app, assemble(appDraft))
  assert.throws(() => assemble(draft.replace('</head>', '<!-- odk:components --></head>')), /one component marker/)
  assert.throws(() => assemble(draft.replace('</head>', '</head><!-- odk:trend -->')), /head/)
  assert.throws(() => assemble(appDraft.replace('Reading', 'x'.repeat(200 * 1024))), /256 KiB/)
})

test('the Portfolio drafts assemble separate display and summary reads of one source', () => {
  const { buildPortfolioDrafts, readingId } = require('./fixtures/generated-portfolio/drafts.cjs')
  const { FUTU_DISPLAY_READING } = require('../src/plugins/readings/futu')
  const [widget, app] = buildPortfolioDrafts()

  assert.match(feature, /Continue the portfolio reading in a generated App/)
  assert.deepEqual([widget.manifest.kind, app.manifest.kind], ['widget', 'app'])
  assert.notEqual(widget.manifest.id, app.manifest.id)
  assert.deepEqual(widget.manifest.dataReads, [FUTU_DISPLAY_READING])
  assert.deepEqual(app.manifest.dataReads, [readingId])
  for (const { manifest, html } of [widget, app]) {
    assert.equal(manifest.data, undefined)
    assert.match(html, /odkPackageData\?\.read\(portfolioReadingId\)/)
    assert.doesNotMatch(html, /<script[^>]*\ssrc\s*=|<link[^>]*\shref\s*=/i)
    assert.ok(Buffer.byteLength(html) < 256 * 1024)
  }
  for (const draft of [widget, app]) {
    assert.match(draft.source, /data-odk-message-unavailable="Holdings unavailable"/)
    assert.match(draft.source, /data-odk-message-unauthorized="Holdings access required"/)
    assert.match(draft.source, /data-odk-message-stale="Holdings out of date"/)
  }
  assert.doesNotMatch(widget.source, /<button\b/)
  assert.match(app.source, /Check holdings/)
  assert.doesNotMatch(app.source, /odkTrend\.mount|totalValue|profitLoss|quantity|history/)
  assert.doesNotMatch(widget.source, /totalValue|profitLoss|quantity|history/)
})
