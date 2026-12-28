const { notPortedOnWindows } = require("./not-ported")
// A Windows Shell Host does not port this capability; the reference host runs it.
if (notPortedOnWindows(require("node:test").test, "cm5-tooling")) return

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  activateRelease,
  currentRelease,
  migrateUser,
  preflightRelease,
  readRuntimeState,
  validateRuntimeComposition,
} = require('../scripts/lib/runtime-release')

function makeRuntime() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-release-'))
  const stateDir = path.join(root, 'state')
  const releasesDir = path.join(root, 'releases')
  fs.mkdirSync(releasesDir, { recursive: true })
  return {
    root,
    stateDir,
    releasesDir,
    activeLink: path.join(root, 'current'),
    rollbackLink: path.join(root, 'previous'),
    lockPath: path.join(stateDir, 'update.lock'),
  }
}

function makeRelease(runtime, id, metadata = {}) {
  const dir = path.join(runtime.releasesDir, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, schemaVersion: 1, ...metadata }), 'utf8')
  fs.writeFileSync(path.join(dir, 'package.json'), '{}', 'utf8')
  return dir
}

// A release is only complete when the runtime's required components are inside it: the native
// application, the Node service and the voice integration with its installed dependencies.
function makeCompleteRelease(runtime, id) {
  const release = makeRelease(runtime, id)
  makeNativeShell(release)
  const integration = path.join(release, 'integrations', 'personal-agent')
  fs.mkdirSync(path.join(integration, 'src'), { recursive: true })
  fs.mkdirSync(path.join(integration, 'systemd'), { recursive: true })
  fs.mkdirSync(path.join(integration, 'node_modules'))
  fs.writeFileSync(path.join(integration, 'package.json'), '{}')
  fs.writeFileSync(path.join(integration, 'src', 'main.mjs'), 'entry')
  fs.writeFileSync(path.join(integration, 'systemd', 'odk-personal-agent.service'), 'unit')
  fs.writeFileSync(path.join(integration, 'systemd', 'odk-pi-tasks.service'), 'unit')
  return release
}

function makeNativeShell(release) {
  fs.mkdirSync(path.join(release, 'src'))
  fs.mkdirSync(path.join(release, 'bin'))
  fs.writeFileSync(path.join(release, 'src/service.js'), 'module.exports = {}')
  fs.writeFileSync(path.join(release, 'run.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  fs.writeFileSync(path.join(release, 'bin/odk-shell'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
}

function cleanup(runtime) {
  fs.rmSync(runtime.root, { recursive: true, force: true })
}

test('activates a preflighted staged release and keeps the previous release as rollback', () => {
  const runtime = makeRuntime()
  try {
    const stable = makeRelease(runtime, 'stable')
    const candidate = makeRelease(runtime, 'candidate')
    fs.symlinkSync(stable, runtime.activeLink)
    const calls = []

    const result = activateRelease({
      runtime,
      candidatePath: candidate,
      preflight: (releasePath) => preflightRelease(releasePath, { run: () => ({ status: 0 }) }),
      restart: (releaseId) => calls.push(releaseId),
      verify: () => ({ ok: true }),
    })

    assert.equal(result.ok, true)
    assert.equal(result.active, 'candidate')
    assert.equal(currentRelease(runtime), 'candidate')
    assert.equal(fs.realpathSync(runtime.rollbackLink), fs.realpathSync(stable))
    assert.deepEqual(calls, ['candidate'])
    assert.deepEqual(readRuntimeState(runtime), {
      active: 'candidate',
      rollback: 'stable',
      lastUpdate: { ok: true, release: 'candidate', reason: null },
    })
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('does not activate a candidate that fails preflight', () => {
  const runtime = makeRuntime()
  try {
    const stable = makeRelease(runtime, 'stable')
    const candidate = makeRelease(runtime, 'candidate')
    fs.symlinkSync(stable, runtime.activeLink)

    const result = activateRelease({
      runtime,
      candidatePath: candidate,
      preflight: () => ({ ok: false, reason: 'smoke failed' }),
      restart: () => assert.fail('must not restart a failed candidate'),
      verify: () => assert.fail('must not verify a failed candidate'),
    })

    assert.deepEqual(result, { ok: false, active: 'stable', reason: 'smoke failed' })
    assert.equal(currentRelease(runtime), 'stable')
    assert.equal(fs.existsSync(runtime.rollbackLink), false)
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('an unavailable required SSD backup preserves the active release before any restart', t => {
  const runtime = makeRuntime()
  t.after(() => fs.rmSync(runtime.root, { recursive: true, force: true }))
  const stable = makeRelease(runtime, 'stable'), candidate = makeRelease(runtime, 'candidate')
  fs.symlinkSync(stable, runtime.activeLink)
  const result = activateRelease({ runtime, candidatePath: candidate, preflight: () => ({ ok: true }),
    backup: active => { assert.equal(active, fs.realpathSync(stable)); return { ok: false, reason: 'SSD unavailable' } },
    restart: () => assert.fail('Backup failure must not restart the active release'), verify: () => assert.fail('No cutover') })
  assert.deepEqual(result, { ok: false, active: 'stable', reason: 'SSD unavailable' })
  assert.equal(currentRelease(runtime), 'stable')
  assert.equal(fs.existsSync(runtime.rollbackLink), false)
  assert.deepEqual(readRuntimeState(runtime).lastUpdate, { ok: false, release: 'candidate', reason: 'SSD unavailable' })
})

test('restores the previous release when post-activation verification fails', () => {
  const runtime = makeRuntime()
  try {
    const stable = makeRelease(runtime, 'stable')
    const candidate = makeRelease(runtime, 'candidate')
    fs.symlinkSync(stable, runtime.activeLink)
    const calls = []

    const result = activateRelease({
      runtime,
      candidatePath: candidate,
      preflight: () => ({ ok: true }),
      restart: (releaseId) => calls.push(releaseId),
      verify: () => ({ ok: false, reason: 'kiosk smoke timed out' }),
    })

    assert.deepEqual(result, { ok: false, active: 'stable', reason: 'kiosk smoke timed out' })
    assert.equal(currentRelease(runtime), 'stable')
    assert.deepEqual(calls, ['candidate', 'stable'])
    assert.equal(readRuntimeState(runtime).lastUpdate.reason, 'kiosk smoke timed out')
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('preflight rejects releases missing required metadata and smoke contract', () => {
  const runtime = makeRuntime()
  try {
    const malformed = path.join(runtime.releasesDir, 'malformed')
    fs.mkdirSync(malformed)
    assert.deepEqual(preflightRelease(malformed, { run: () => ({ status: 0 }) }), {
      ok: false,
      reason: 'release metadata is missing',
    })

    const candidate = makeRelease(runtime, 'candidate')
    assert.deepEqual(preflightRelease(candidate, { run: () => ({ status: 1, stderr: 'failed' }) }), {
      ok: false,
      reason: 'release preflight failed',
    })
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('the release owns its native launcher, executable and Node service', t => {
  const runtime = makeRuntime()
  t.after(() => cleanup(runtime))
  for (const file of ['run.sh', 'bin/odk-shell', 'src/service.js', 'package.json']) {
    const candidate = makeCompleteRelease(runtime, path.basename(file))
    assert.equal(validateRuntimeComposition(candidate).ok, true)
    const entry = path.join(candidate, file)
    const outside = path.join(runtime.root, path.basename(file))
    fs.renameSync(entry, outside)
    assert.equal(validateRuntimeComposition(candidate).ok, false, file + ' missing')
    fs.symlinkSync(outside, entry)
    assert.equal(validateRuntimeComposition(candidate).ok, false, file + ' external')
    fs.unlinkSync(entry)
    fs.mkdirSync(entry)
    assert.equal(validateRuntimeComposition(candidate).ok, false, file + ' directory')
  }
})

test('a release cannot start a missing or nonexecutable native Shell', t => {
  const runtime = makeRuntime()
  t.after(() => cleanup(runtime))
  const candidate = makeCompleteRelease(runtime, 'without-execute-bit')
  for (const name of ['bin/odk-shell', 'run.sh']) {
    const file = path.join(candidate, name)
    fs.chmodSync(file, 0o644)
    assert.equal(validateRuntimeComposition(candidate).ok, false)
    fs.chmodSync(file, 0o755)
    assert.equal(validateRuntimeComposition(candidate).ok, true)
  }
})

test('user migrations are idempotent and base migration never enables experiments', () => {
  const runtime = makeRuntime()
  try {
    const calls = []
    const migrations = [
      {
        id: '001-runtime-state',
        run: ({ stateDir }) => {
          calls.push('base')
          fs.mkdirSync(stateDir, { recursive: true })
          fs.writeFileSync(path.join(stateDir, 'base-ready'), 'true', 'utf8')
        },
      },
      {
        id: '002-vision-opt-in',
        experimental: true,
        run: () => calls.push('vision'),
      },
    ]

    const first = migrateUser({ runtime, user: 'desk', migrations })
    const second = migrateUser({ runtime, user: 'desk', migrations })

    assert.deepEqual(first, ['001-runtime-state'])
    assert.deepEqual(second, [])
    assert.deepEqual(calls, ['base'])
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('reports historical releases for dry-run review without deleting any release', () => {
  const runtime = makeRuntime()
  try {
    const oldest = makeRelease(runtime, 'oldest')
    const previous = makeRelease(runtime, 'previous')
    const stable = makeRelease(runtime, 'stable')
    const candidate = makeRelease(runtime, 'candidate')
    fs.symlinkSync(stable, runtime.activeLink)
    fs.symlinkSync(previous, runtime.rollbackLink)
    const unrelated = path.join(runtime.releasesDir, 'not-a-release')
    fs.mkdirSync(unrelated)

    const result = activateRelease({
      runtime,
      candidatePath: candidate,
      preflight: (releasePath) => preflightRelease(releasePath, { run: () => ({ status: 0 }) }),
      restart: () => ({ ok: true }),
      verify: () => ({ ok: true }),
    })

    assert.equal(result.ok, true)
    assert.deepEqual(result.pruned, [])
    assert.equal(result.plannedGc.dryRun, true)
    assert.equal(result.plannedGc.executionAvailable, false)
    assert.equal(currentRelease(runtime), 'candidate')
    assert.equal(path.basename(fs.realpathSync(runtime.rollbackLink)), 'stable')
    assert.ok(fs.existsSync(candidate), 'the active release survives')
    assert.ok(fs.existsSync(stable), 'the rollback release survives even though it is not the newest')
    assert.ok(fs.existsSync(unrelated), 'a non-release directory under releases/ is left alone')
    assert.equal(fs.existsSync(oldest), true)
    assert.equal(fs.existsSync(previous), true)
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('a failed activation reclaims nothing so its candidate stays inspectable', () => {
  const runtime = makeRuntime()
  try {
    const oldest = makeRelease(runtime, 'oldest')
    const stable = makeRelease(runtime, 'stable')
    const candidate = makeRelease(runtime, 'candidate')
    fs.symlinkSync(stable, runtime.activeLink)

    const result = activateRelease({
      runtime,
      candidatePath: candidate,
      preflight: (releasePath) => preflightRelease(releasePath, { run: () => ({ status: 0 }) }),
      restart: () => ({ ok: true }),
      verify: () => ({ ok: false, reason: 'post-activation smoke failed' }),
    })

    assert.equal(result.ok, false)
    assert.equal(result.pruned, undefined)
    assert.equal(currentRelease(runtime), 'stable')
    for (const release of [oldest, stable, candidate]) assert.ok(fs.existsSync(release), release)
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('a candidate carrying the required Personal Agent and Hosted Pi components validates', () => {
  const runtime = makeRuntime()
  try {
    const candidate = makeCompleteRelease(runtime, 'candidate')
    assert.deepEqual(validateRuntimeComposition(candidate), { ok: true })
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('a candidate missing the required Personal Agent integration is rejected', () => {
  const runtime = makeRuntime()
  try {
    const candidate = makeRelease(runtime, 'candidate')
    makeNativeShell(candidate)
    assert.deepEqual(validateRuntimeComposition(candidate), {
      ok: false,
      reason: 'required Personal Agent integration is missing',
    })
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('a candidate missing the required Hosted Pi control service is rejected', () => {
  const runtime = makeRuntime()
  try {
    const candidate = makeCompleteRelease(runtime, 'candidate')
    fs.rmSync(path.join(candidate, 'integrations', 'personal-agent', 'systemd', 'odk-pi-tasks.service'))
    assert.deepEqual(validateRuntimeComposition(candidate), {
      ok: false,
      reason: 'required Hosted Pi control service is missing',
    })
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('required Personal Agent dependencies outside the candidate are rejected', () => {
  const runtime = makeRuntime()
  try {
    const candidate = makeCompleteRelease(runtime, 'candidate')
    const modules = path.join(candidate, 'integrations', 'personal-agent', 'node_modules')
    fs.rmSync(modules, { recursive: true, force: true })
    const outside = path.join(runtime.root, 'ambient-voice-modules')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, modules)
    assert.deepEqual(validateRuntimeComposition(candidate), {
      ok: false,
      reason: 'required Personal Agent dependencies are missing or outside the candidate release',
    })
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})

test('a candidate missing a required component records it and leaves the active release unchanged', () => {
  const runtime = makeRuntime()
  try {
    const stable = makeCompleteRelease(runtime, 'stable')
    const candidate = makeRelease(runtime, 'candidate')
    makeNativeShell(candidate)
    fs.symlinkSync(stable, runtime.activeLink)

    const result = activateRelease({
      runtime,
      candidatePath: candidate,
      preflight: (releasePath) => validateRuntimeComposition(releasePath),
      restart: () => ({ ok: true }),
      verify: () => ({ ok: true }),
    })

    assert.equal(result.ok, false)
    assert.equal(result.reason, 'required Personal Agent integration is missing')
    assert.equal(currentRelease(runtime), 'stable')
    assert.equal(readRuntimeState(runtime).lastUpdate.reason, 'required Personal Agent integration is missing')
  } finally {
    fs.rmSync(runtime.root, { recursive: true, force: true })
  }
})


test('candidate composition refuses operator-private inputs without reading their values', () => {
  const runtime = makeRuntime()
  try {
    for (const [index, name] of ['.env.local', 'integrations/personal-bot/personal-bot.env', 'src/private/session.env', 'auth.json', '.pi/config.json'].entries()) {
      const release = makeCompleteRelease(runtime, `private-${index}`)
      const file = path.join(release, name)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'FIXTURE_ONLY_DO_NOT_PACKAGE', { mode: 0o600 })
      const result = validateRuntimeComposition(release)
      assert.equal(result.ok, false, `${name} must not enter a release`)
      assert.match(result.reason, /private configuration/)
      assert.equal(fs.readFileSync(file, 'utf8'), 'FIXTURE_ONLY_DO_NOT_PACKAGE')
      assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    }
  } finally { cleanup(runtime) }
})

test('managed dependency resources do not become operator configuration', () => {
  const runtime = makeRuntime()
  try {
    const release = makeCompleteRelease(runtime, 'managed-resources')
    const file = path.join(release, 'node_modules', 'dependency', '.env.example')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'PUBLIC_DEPENDENCY_EXAMPLE')
    assert.equal(validateRuntimeComposition(release).ok, true)
  } finally { cleanup(runtime) }
})

test('a private input created after preflight prevents ownership and mode changes', () => {
  const runtime = makeRuntime()
  try {
    const release = makeCompleteRelease(runtime, 'late-private-input')
    assert.equal(validateRuntimeComposition(release).ok, true)
    const file = path.join(release, '.env.local')
    fs.writeFileSync(file, 'FIXTURE_ONLY_LATE_PRIVATE_INPUT', { mode: 0o600 })
    const source = fs.readFileSync(path.join(__dirname, '../scripts/update-runtime.js'), 'utf8')
    const implementation = source.match(/function sealRelease\([^)]*\) \{[\s\S]*?\n\}/)
    assert.ok(implementation)
    const calls = []
    const result = require('node:vm').runInNewContext(implementation[0] + '\nsealRelease(releasePath, {user: "fixture"})', {
      releasePath: release, validateRuntimeComposition,
      spawnSync: (file, args) => { calls.push({ file, args }); return { status: 0, stdout: '1000\n' } },
    })
    assert.equal(result.ok, false)
    assert.match(result.reason, /private configuration/)
    assert.equal(calls.length, 0, 'private configuration must never reach permission widening')
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  } finally { cleanup(runtime) }
})


test('candidate privacy validation returns a failure when it cannot enumerate the release', () => {
  const runtime = makeRuntime()
  try {
    const missing = path.join(runtime.releasesDir, 'missing')
    assert.equal(validateRuntimeComposition(missing).ok, false)
    const file = path.join(runtime.releasesDir, 'ordinary-file')
    fs.writeFileSync(file, 'data')
    assert.equal(validateRuntimeComposition(file).ok, false)
  } finally {
    cleanup(runtime)
  }
})
