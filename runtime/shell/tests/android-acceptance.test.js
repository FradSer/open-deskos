'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const vm = require('node:vm')
const { parityScript, parityPrepareScript, compareParity } = require('./helpers/personal-agent-parity')

const gate = 'personal-agent-parity-gate.mjs'
const device = 'personal-agent-parity-device.mjs'
const composition = 'personal-agent-device-composition.mjs'

// Intercept execFile in a disposable process. No ADB executable or connected device is needed.
function check(t, script, args = [], env = {}, expectedStatus = 1) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-android-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const selected = path.join(root, 'selected frame')
  if (env.FIXTURE_SELECTED !== undefined) fs.writeFileSync(selected, env.FIXTURE_SELECTED)
  const report = path.join(root, 'report')
  const source = `
    import cp from 'node:child_process'
    import fs from 'node:fs'
    import vm from 'node:vm'
    import { syncBuiltinESMExports } from 'node:module'
    const write = fs.writeFileSync
    fs.writeFileSync = (file, ...args) => {
      if (!String(file).startsWith(process.cwd())) throw Error('Unexpected file write')
      return write(file, ...args)
    }
    cp.execFile = (name, args, options, done) => {
      if (name !== 'adb') return done(Error('Simulated renderer failure'))
      console.log(JSON.stringify(args))
      if (args[4] === 'force-stop' && process.env.ODK_LINK_PERSONAL_AGENT_SELECTED) {
        const file = process.env.ODK_LINK_PERSONAL_AGENT_SELECTED
        console.log('SELECTION=' + fs.readFileSync(file, 'utf8').trim())
        if (process.env.FIXTURE_NEXT) fs.writeFileSync(file, process.env.FIXTURE_NEXT)
      }
      if (process.env.FIXTURE_DISPLAY && args[3] === 'wm') {
        const field = args[4]
        if (process.env.FIXTURE_FAIL === args.slice(4).join(' ')) return done(Error('Display change failed'))
        const physical = field === 'size' ? '720x1280' : '320'
        const original = JSON.parse(process.env.FIXTURE_DISPLAY)[field]
        return done(null, { stdout: 'Physical ' + field + ': ' + physical +
          (original ? '\\r\\nOverride ' + field + ': ' + original : '') })
      }
      if (process.env.FIXTURE_WEBVIEW) {
        const command = args.slice(2).join(' ')
        if (command.startsWith('shell am ') || command === 'forward --remove tcp:49161') return done(null, { stdout: '' })
        if (command === 'shell pidof com.odk.shell') return done(null, { stdout: '72' })
        if (command === 'shell cat /proc/net/unix') return done(null, { stdout: '@webview_devtools_remote_72' })
        if (command === 'forward --no-rebind tcp:0 localabstract:webview_devtools_remote_72') return done(null, { stdout: '49161\\n' })
      }
      if (process.env.FIXTURE_BACKUP && args[3]?.startsWith('run-as ')) {
        done(null, { stdout: process.env.FIXTURE_BACKUP })
      } else {
        done(Error('Simulated ADB failure'))
      }
    }
    if (process.env.FIXTURE_WEBVIEW) {
      globalThis.fetch = async url => {
        if (url !== 'http://127.0.0.1:49161/json/list') throw Error('Wrong port')
        return { json: async () => [{ type: 'page', url: 'https://appassets.androidplatform.net/assets/web/renderer/index.html',
          webSocketDebuggerUrl: 'ws://localhost:49161/devtools/page/1' }] }
      }
      globalThis.WebSocket = class extends EventTarget {
        constructor() {
          super()
          if (process.env.FIXTURE_WEBVIEW === 'refused') throw Error('Fixture refused the socket')
          setImmediate(() => this.dispatchEvent(new Event('open')))
        }
        send(raw) {
          const { id, params } = JSON.parse(raw)
          let value
          if (['stable', 'moving'].includes(process.env.FIXTURE_WEBVIEW)) {
            if (params.expression === 'window.odkPersonalAgent.getStatus()') {
              value = { state: 'idle', voiceInput: false, transcript: '', message: '' }
            } else if (params.expression?.includes('agentPanelPresent')) {
              const moving = process.env.FIXTURE_WEBVIEW === 'moving'
              value = JSON.stringify({ agentPanelPresent: true, y: moving ? id : 0 })
              if (moving) { const now = Date.now(); Date.now = () => now + 6000 }
            }
          } else value = vm.runInNewContext(params.expression, { document })
          this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result: { result: { value } } }) }))
        }
        close() {}
      }
      const detail = { textContent: 'Connection unavailable. Your draft is kept.' }
      const button = { textContent: 'Check status', checkVisibility: () => process.env.FIXTURE_WEBVIEW !== 'no-action' }
      const notice = { hidden: false, checkVisibility: () => process.env.FIXTURE_WEBVIEW !== 'hidden',
        querySelector: key => key === 'span' ? detail : button }
      globalThis.document = {
        getElementById: () => ({}),
        querySelector: key => key === '.agent-input-notice' ? notice : key === '.agent-empty' ? { textContent: 'Ask about your desk.' } : {},
        querySelectorAll: key => key === '.agent-message' && process.env.FIXTURE_WEBVIEW === 'message' ? [{}] : [],
      }
      const timer = globalThis.setTimeout
      globalThis.setTimeout = (fn, ms) => timer(fn, [250, 900, 12000].includes(ms) ? 0 : ms)
    }
    syncBuiltinESMExports()
    process.argv = ['node', 'test', '--report=' + ${JSON.stringify(report)}, ...${JSON.stringify(args)}]
    await import(${JSON.stringify(pathToFileURL(path.join(__dirname, script)).href)})
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: root, encoding: 'utf8', timeout: 5000, env: { PATH: '', ...env,
      ...(env.ODK_LINK_PERSONAL_AGENT_SELECTED === true ? { ODK_LINK_PERSONAL_AGENT_SELECTED: selected } : {}) },
  })
  assert.equal(result.status, expectedStatus, result.stderr + result.stdout)
  return { report, selected, error: result.stderr, output: result.stdout,
    calls: result.stdout.trim().split('\n').filter(line => line.startsWith('[')).map(JSON.parse) }
}

test('Android checks stop before side effects without an explicit target', t => {
  for (const name of [gate, device, composition]) {
    const { calls, error, selected, report } = check(t, name, [], { ODK_LINK_PERSONAL_AGENT_SELECTED: true })
    assert.match(error, /ANDROID_SERIAL/)
    assert.deepEqual(calls, [])
    assert.equal(fs.existsSync(report), false)
    assert.equal(fs.existsSync(selected), false)
  }
  for (const name of [gate, device]) {
    for (const arg of [[], ['--selected=relative']]) {
      const { calls, error, report } = check(t, name, arg, { ANDROID_SERIAL: 'local-test' })
      assert.match(error, /ODK_LINK_PERSONAL_AGENT_SELECTED/)
      assert.deepEqual(calls, [])
      assert.equal(fs.existsSync(report), false)
    }
  }
})

test('invalid viewports and oversized state files fail before a display change', t => {
  for (const name of [gate, device]) {
    const env = { ANDROID_SERIAL: 'chosen', ODK_LINK_PERSONAL_AGENT_SELECTED: true }
    const badViewport = check(t, name, ['--viewport=constructor'], env)
    assert.match(badViewport.error, /unknown viewport/)
    assert.deepEqual(badViewport.calls, [])
    const prior = 'x'.repeat(1025)
    const oversized = check(t, name, [], { ...env, FIXTURE_SELECTED: prior })
    assert.match(oversized.error, /Invalid development selection file/)
    assert.equal(fs.readFileSync(oversized.selected, 'utf8'), prior)
    assert.deepEqual(oversized.calls, [])
  }
})

test('parity pins the selected device and removes its temporary state file after launch failure', t => {
  const { selected, calls, output } = check(t, device, ['--device=chosen', '--state=idle-empty'], {
    ANDROID_SERIAL: 'other', ODK_LINK_PERSONAL_AGENT_SELECTED: true,
  })
  assert.match(output, /SELECTION=idle-empty/)
  assert.equal(fs.existsSync(selected), false)
  assert.deepEqual(calls, [['-s', 'chosen', 'shell', 'am', 'force-stop', 'com.odk.shell']])
  assert.match(fs.readFileSync(path.join(__dirname, gate), 'utf8'), /'--selected=' \+ selectedFile/)
})

test('parity restores the previous selection without replacing newer edits', t => {
  for (const next of ['', 'thinking-streaming\n']) {
    const prior = 'idle-reply\r\n'
    const { selected, output } = check(t, device, ['--device=chosen'], {
      ODK_LINK_PERSONAL_AGENT_SELECTED: true, FIXTURE_SELECTED: prior, FIXTURE_NEXT: next, FIXTURE_WEBVIEW: 'stable',
    }, 0)
    assert.match(output, /SELECTION=idle-empty/)
    assert.equal(fs.readFileSync(selected, 'utf8'), next || prior)
  }
})

test('a moving WebView cannot supply parity evidence', t => {
  const { selected, output, error } = check(t, device, ['--device=chosen'], {
    ODK_LINK_PERSONAL_AGENT_SELECTED: true, FIXTURE_SELECTED: 'recording', FIXTURE_WEBVIEW: 'moving',
  })
  assert.match(error, /did not settle/)
  assert.doesNotMatch(output, /PERSONAL_AGENT_PARITY/)
  assert.equal(fs.readFileSync(selected, 'utf8'), 'recording')
})

test('a composition backup failure stops before any device change', t => {
  const { calls } = check(t, composition, [], { ANDROID_SERIAL: 'approved' })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].slice(0, 3), ['-s', 'approved', 'shell'])
  assert.match(calls[0][3], /run-as com\.odk\.shell .*cp .*files\/odk-link\.json/)
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, composition), 'utf8'), /--remove-all|\/data\/local\/tmp|\/tmp\/odk-composition/)
})

test('composition restores exactly its app-private backup if the launch fails', t => {
  for (const state of ['saved', 'absent']) {
    const { calls } = check(t, composition, ['--device=chosen'], { FIXTURE_BACKUP: state })
    const commands = calls.filter(row => row[3].startsWith('run-as ')).map(row => row[3])
    assert.equal(commands.length, 3)
    const backup = commands[0].match(/cp files\/odk-link.json (files\/odk-link.json\.[\da-f-]+)/)[1]
    assert.match(commands[1], /printf .*composition-check/)
    const restore = state === 'saved' ? 'mv ' + backup + ' files/odk-link.json' : 'rm -f files/odk-link.json'
    assert.ok(commands[2].includes(restore))
    assert.ok(calls.every(row => row[1] === 'chosen' && row[2] === 'shell'))
  }
})

test('the parity expression receives the Android bridge status object', async () => {
  const { androidPath } = require('./helpers/repo-root')
  const source = fs.readFileSync(path.join(__dirname, device), 'utf8')
  const expression = source.match(/received = await shell\.evaluate\('([^']+)'\)/)[1]
  const native = { postMessage(raw) {
    const { id, method } = JSON.parse(raw)
    assert.equal(method, 'status')
    native.onmessage({ data: JSON.stringify({ id, result: { state: 'idle' } }) })
  } }
  const context = vm.createContext({ window: { ODKAndroid: native }, setTimeout, clearTimeout })
  const shim = androidPath('app/src/main/assets/host/odk-bridge.js', __dirname)
  vm.runInContext(fs.readFileSync(shim, 'utf8'), context)
  assert.equal((await vm.runInContext(expression, context)).state, 'idle')
})

test('parity restores the exact display overrides after setup or renderer failure', t => {
  for (const original of [{}, { size: '1080x1920', density: '420' }]) {
    for (const failure of ['density 240', 'size ' + (original.size || 'reset'), '']) {
      const { calls } = check(t, gate, ['--device=chosen', '--viewport=sony'], {
        ODK_LINK_PERSONAL_AGENT_SELECTED: true, FIXTURE_DISPLAY: JSON.stringify(original), FIXTURE_FAIL: failure,
      })
      const changes = calls.filter(row => row[3] === 'wm' && row.length === 6).map(row => row.slice(4))
      assert.deepEqual(changes.slice(0, 2), [['size', '540x960'], ['density', '240']])
      assert.deepEqual(changes.slice(2), [['size', original.size || 'reset'], ['density', original.density || 'reset']])
    }
  }
  const { calls } = check(t, gate, ['--device=chosen'], {
    ODK_LINK_PERSONAL_AGENT_SELECTED: true, FIXTURE_DISPLAY: '{}', FIXTURE_FAIL: 'density',
  })
  assert.deepEqual(calls.map(row => row.slice(3)), [['wm', 'size'], ['wm', 'density']])
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, gate), 'utf8'), /localStorage\.removeItem/)
})

test('composition checks the current notice and releases only its dynamic forward', t => {
  for (const fixture of ['ok', 'hidden', 'no-action', 'message', 'refused']) {
    const { calls, output, error } = check(t, composition, ['--device=chosen'], {
      FIXTURE_BACKUP: 'saved', FIXTURE_WEBVIEW: fixture,
    }, fixture === 'ok' ? 0 : 1)
    assert.deepEqual(calls.filter(row => row[2] === 'forward').map(row => row.slice(3)), [
      ['--no-rebind', 'tcp:0', 'localabstract:webview_devtools_remote_72'], ['--remove', 'tcp:49161'],
    ])
    if (fixture === 'refused') assert.match(error, /Fixture refused the socket/)
    else assert.match(output, fixture === 'ok' ? /findings=0/ : /findings=1/)
  }
})

test('parity reads the current bridge state without a legacy status panel and compares exact counts', async () => {
  const window = { odkPersonalAgent: { getStatus: async () => ({ state: 'recording' }) } }
  const document = {
    querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
    documentElement: { getAttribute: () => 'instrument' },
  }
  const reading = JSON.parse(await vm.runInNewContext(parityScript(), { window, document, innerWidth: 360, innerHeight: 640 }))
  assert.equal(reading.requestState, 'recording')
  assert.ok(compareParity(reading, reading).some(row => row.label === 'agentPanelPresent'))
  const scroll = { ...reading, conversation: { scrollHeight: 101, clientHeight: 100 } }
  assert.ok(compareParity(reading, scroll).some(row => row.label === 'conversation.scrollable'))
  for (const [key, label] of [['messages', 'messageCount'], ['children', 'childCount']]) {
    assert.ok(compareParity(reading, { ...reading, [key]: [{}] }).some(row => row.label === label))
  }
})

test('parity isolates the Agent identity and theme without overwriting device preferences', async () => {
  for (const fails of [false, true]) {
    const saved = new Map([['odk.agent.identity', 'saved'], ['odk.theme', 'pixel']])
    const localStorage = { getItem: key => saved.get(key), setItem: () => assert.fail('persistent write') }
    const sessionStorage = { getItem: () => null, setItem() {} }
    const window = { localStorage, sessionStorage, dispatchEvent() {},
      odkTheme: { set() { window.localStorage.setItem('odk.theme', 'instrument') } },
      odkRendererRuntime: { async setEnabled(id, enabled) {
        assert.equal(id, 'odk.page.personal-agent')
        if (enabled) {
          assert.equal(window.localStorage.getItem('odk.agent.identity'), null)
          if (fails) throw Error('fixture remount failure')
        }
      } },
    }
    const prepare = vm.runInNewContext(parityPrepareScript(undefined, true), {
      window, document: { fonts: { ready: Promise.resolve() } }, requestAnimationFrame: fn => fn(), Event,
    })
    if (fails) await assert.rejects(prepare, /fixture remount failure/)
    else await prepare
    assert.equal(window.localStorage, localStorage)
  }
})
