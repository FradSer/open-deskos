import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, realpath, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkedNativeAcceptancePaths, checkedSessionControl, nativeAcceptancePaths } from './helpers/native-acceptance-paths.mjs'
const fixture = fileURLToPath(new URL('./helpers/real-native-fixture-host.mjs', import.meta.url))
test('a non-absolute inherited session path falls back to the native session directory', () => {
  const runtime = join(tmpdir(), 'current')
  for (const override of ['', 'relative.sock']) {
    const paths = nativeAcceptancePaths({ ODK_SESSION_HOST_SOCKET: override, XDG_RUNTIME_DIR: runtime })
    assert.equal(paths.runtimeDir, join(runtime, 'odk', 'sessions'))
  }
})

test('Windows handoff cannot use a session-control launcher from a different package', {
  skip: process.platform === 'win32' && 'The Mac launcher requires Unix permissions',
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-launcher-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const packageDir = join(root, 'package')
  const linked = join(packageDir, 'session-control')
  await mkdir(packageDir)
  await writeFile(join(root, 'old'), '#!/bin/sh\nexit 1', { mode: 0o700 })
  await symlink(join(root, 'old'), linked)
  await assert.rejects(checkedSessionControl(packageDir))
  await rm(linked)
  await writeFile(linked, '#!/bin/sh\nexit 0', { mode: 0o600 })
  await assert.rejects(checkedSessionControl(packageDir))
  await chmod(linked, 0o720)
  await assert.rejects(checkedSessionControl(packageDir))
  await chmod(linked, 0o700)
  assert.equal(await checkedSessionControl(packageDir), linked)
})

test('native fixture plans inherited and explicit private endpoint directories without provider calls', {
  skip: process.platform === 'win32' && 'The native session host requires private Unix directories',
}, async t => {
  // A long TMPDIR can exceed the socket limit even in the positive control.
  const root = await realpath(await mkdtemp('/tmp/odkn-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const name of ['package', 'project', 'runtime', 'override', 'agent']) await mkdir(join(root, name), { mode: 0o700 })
  await writeFile(join(root, 'package', 'index.ts'), '// Not executed by read-only plan.\n', { mode: 0o600 })
  const env = { ...process.env, ODK_REAL_NATIVE_ACCEPTANCE: '1', ODK_REAL_NATIVE_MODEL: 'plan/no-provider-call',
    ODK_REAL_NATIVE_PROJECT_ROOT: join(root, 'project'), ODK_REAL_NATIVE_PACKAGE_DIR: join(root, 'package'),
    ODK_SESSION_HOST_SOCKET: join(root, 'runtime'), PI_CODING_AGENT_DIR: join(root, 'agent') }
  for (const key of ['ODK_REAL_NATIVE_RUNTIME_DIR', 'PI_ODK_PACKAGE', 'ODK_PI_PACKAGE_DIR']) delete env[key]
  assert.deepEqual(await checkedNativeAcceptancePaths(env), {
    packageDir: env.ODK_REAL_NATIVE_PACKAGE_DIR, root: env.ODK_REAL_NATIVE_PROJECT_ROOT, runtimeDir: env.ODK_SESSION_HOST_SOCKET,
  })
  const alias = join(root, 'linked')
  await symlink(env.ODK_REAL_NATIVE_PACKAGE_DIR, alias)
  await assert.rejects(checkedNativeAcceptancePaths({ ...env, ODK_REAL_NATIVE_PACKAGE_DIR: alias }), /Invalid fixture package path/)
  await assert.rejects(checkedNativeAcceptancePaths({ ...env, ODK_REAL_NATIVE_RUNTIME_DIR: alias }), /Invalid fixture directory path/)
  await chmod(join(root, 'package', 'index.ts'), 0o620)
  await assert.rejects(checkedNativeAcceptancePaths(env), /Unexpected fixture package owner or mode/)
  await chmod(join(root, 'package', 'index.ts'), 0o600)
  const run = extra => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fixture, '--plan'], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; child.stdout.on('data', bytes => { output += bytes }); child.stderr.resume()
    child.once('error', reject); child.once('close', code => resolve({ code, rows: output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) }))
  })
  const inherited = await run({})
  assert.equal(inherited.code, 0)
  assert.equal(inherited.rows.find(row => row.event === 'plan').runtimeDirectory, env.ODK_SESSION_HOST_SOCKET)
  const explicit = await run({ ODK_REAL_NATIVE_RUNTIME_DIR: join(root, 'override') })
  assert.equal(explicit.code, 0)
  assert.equal(explicit.rows.find(row => row.event === 'plan').runtimeDirectory, join(root, 'override'))
  const invalid = await run({ ODK_REAL_NATIVE_RUNTIME_DIR: join(root, 'missing') })
  assert.equal(invalid.code, 1)
  assert(!invalid.rows.some(row => row.event === 'plan'))

  const home = join(root, 'home'), runtime = join(root, 'run')
  const fromHome = join(home, '.local', 'run', 'odk', 'sessions')
  const fromRuntime = join(runtime, 'odk', 'sessions')
  for (const dir of [fromHome, fromRuntime]) await mkdir(dir, { recursive: true, mode: 0o700 })
  const defaults = { HOME: home, ODK_SESSION_HOST_SOCKET: undefined, XDG_RUNTIME_DIR: undefined }
  const local = await run(defaults)
  assert.equal(local.code, 0)
  assert.equal(local.rows.find(row => row.event === 'plan').runtimeDirectory, fromHome)
  const xdg = await run({ ...defaults, XDG_RUNTIME_DIR: runtime })
  assert.equal(xdg.code, 0)
  assert.equal(xdg.rows.find(row => row.event === 'plan').runtimeDirectory, fromRuntime)
  const maxBytes = process.platform === 'linux' ? 108 : 104
  const socket = join(root, '会话', 'odk', 'sessions', '0'.repeat(36) + '.sock')
  const longest = join(root, '会话' + 'a'.repeat(maxBytes - Buffer.byteLength(socket)))
  const overlong = longest + 'b'
  for (const dir of [longest, overlong]) await mkdir(join(dir, 'odk', 'sessions'), { recursive: true, mode: 0o700 })
  const atLimit = await run({ ...defaults, XDG_RUNTIME_DIR: longest })
  assert.equal(atLimit.code, 0)
  const tooLong = await run({ ...defaults, XDG_RUNTIME_DIR: overlong })
  assert.equal(tooLong.code, 1)
  assert(!tooLong.rows.some(row => row.event === 'plan'))
  await assert.rejects(checkedNativeAcceptancePaths({ ...env, ODK_REAL_NATIVE_RUNTIME_DIR: join(overlong, 'odk', 'sessions') }), /socket path/)
  for (const key of ['ODK_PI_PACKAGE_DIR', 'PI_ODK_PACKAGE']) {
    const alias = await run({ ODK_REAL_NATIVE_PACKAGE_DIR: undefined, [key]: env.ODK_REAL_NATIVE_PACKAGE_DIR })
    assert.equal(alias.code, 0)
    const conflict = await run({ [key]: join(root, 'other') })
    assert.equal(conflict.code, 1)
    assert(conflict.rows.some(row => row.event === 'fixture_error'))
    assert(!conflict.rows.some(row => row.event === 'plan'))
  }
  for (const dir of [env.ODK_SESSION_HOST_SOCKET, env.ODK_REAL_NATIVE_PROJECT_ROOT]) {
    await chmod(dir, 0o750)
    const shared = await run({})
    assert.equal(shared.code, 1)
    assert(!shared.rows.some(row => row.event === 'plan'))
    await chmod(dir, 0o700)
  }
})
