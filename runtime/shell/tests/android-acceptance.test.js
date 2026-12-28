'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const gate = 'personal-agent-parity-gate.mjs'
const device = 'personal-agent-parity-device.mjs'
const composition = 'personal-agent-device-composition.mjs'

// Intercept execFile in a disposable process. No ADB executable or connected device is needed.
function check(t, script, args = [], env = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-android-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const selected = path.join(root, 'selected frame')
  const report = path.join(root, 'report')
  const source = `
    import cp from 'node:child_process'
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const write = fs.writeFileSync
    fs.writeFileSync = (file, ...args) => {
      if (!String(file).startsWith(process.cwd())) throw Error('Unexpected file write')
      return write(file, ...args)
    }
    cp.execFile = (name, args, options, done) => {
      if (name !== 'adb') throw Error('Unexpected executable')
      console.log(JSON.stringify(args))
      if (process.env.FIXTURE_BACKUP && args[3]?.startsWith('run-as ')) {
        done(null, { stdout: process.env.FIXTURE_BACKUP })
      } else {
        done(Error('Simulated ADB failure'))
      }
    }
    syncBuiltinESMExports()
    process.argv = ['node', 'test', '--report=' + ${JSON.stringify(report)}, ...${JSON.stringify(args)}]
    await import(${JSON.stringify(pathToFileURL(path.join(__dirname, script)).href)})
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: root, encoding: 'utf8', timeout: 5000, env: { PATH: '', ...env,
      ...(env.ODK_LINK_PERSONAL_AGENT_SELECTED === true ? { ODK_LINK_PERSONAL_AGENT_SELECTED: selected } : {}) },
  })
  assert.equal(result.status, 1, result.stderr)
  return { report, selected, error: result.stderr, calls: result.stdout.trim().split('\n').filter(Boolean).map(JSON.parse) }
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

test('parity pins the selected device and state file', t => {
  const { selected, calls } = check(t, device, ['--device=chosen', '--state=idle-empty'], {
    ANDROID_SERIAL: 'other', ODK_LINK_PERSONAL_AGENT_SELECTED: true,
  })
  assert.equal(fs.readFileSync(selected, 'utf8'), 'idle-empty\n')
  assert.deepEqual(calls, [['-s', 'chosen', 'shell', 'am', 'force-stop', 'com.odk.shell']])
  assert.match(fs.readFileSync(path.join(__dirname, gate), 'utf8'), /'--selected=' \+ selectedFile/)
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
  const vm = require('node:vm')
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
