const { notPortedOnWindows } = require("./not-ported")
// A Windows Shell Host does not port this capability; the reference host runs it.
if (notPortedOnWindows(require("node:test").test, "cm5-tooling")) return

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const net = require('node:net')

const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'cm5-acceptance.sh'), 'utf8')

// Runs the real report against a fixture home, so the configuration invariants are asserted by their
// result rather than by the presence of their name in the script.
function acceptance(home, extra = {}) {
  const result = spawnSync('bash', ['scripts/cm5-acceptance.sh'], {
    cwd: path.join(home, 'checkout'),
    encoding: 'utf8',
    env: { PATH: `${path.join(home, 'bin')}:${process.env.PATH}`, HOME: home, XDG_RUNTIME_DIR: path.join(home, 'run'), ODK_RUNTIME_ROOT: path.join(home, 'no-such-runtime'), ...extra },
  })
  const report = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')))
  return name => report.checks.find(entry => entry.name === name)
}

function fixture(t, files) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-acceptance-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const unavailable = '#!/bin/sh\nexit 1\n'
  const entries = {
    'checkout/scripts/cm5-acceptance.sh': script,
    'checkout/scripts/lib/runtime-release.js': fs.readFileSync(path.join(__dirname, '..', 'scripts/lib/runtime-release.js')),
    'checkout/scripts/cm5-gpu-userspace.sh': 'echo checkout\n',
    'bin/timeout': '#!/bin/sh\nshift\nexec "$@"\n',
    ...Object.fromEntries(['systemctl', 'pgrep', 'ssh', 'xrandr', 'glxinfo', 'es2_info', 'ss']
      .map(name => [`bin/${name}`, unavailable])),
    ...files,
  }
  for (const [relative, contents] of Object.entries(entries)) {
    const file = path.join(home, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const executable = relative.startsWith('bin/') || relative.endsWith('/odk-shell') || relative.endsWith('.sh')
    fs.writeFileSync(file, contents, { mode: executable ? 0o755 : 0o600 })
  }
  return home
}

function installed(t) {
  const home = fixture(t, {
    'bin/systemctl': '#!/bin/sh\necho active\n',
    'bin/pgrep': '#!/bin/sh\necho 42\n',
    'runtime/releases/live/scripts/check-mygo-libs.py': 'print("GTK 4.16.1")\n',
    'bin/readlink': `#!/bin/sh
case "$2" in
  /proc/42/exe) echo "$KIOSK_EXE" ;;
  /proc/42/cwd) echo "$KIOSK_DIR" ;;
  *) command -p readlink "$@" ;;
esac
`,
    'runtime/releases/live/release.json': '{"id":"live","schemaVersion":1}',
    'runtime/releases/live/package.json': '{"version":"1.2.3"}',
    'runtime/releases/live/scripts/start-kiosk.sh': '#!/bin/sh\n',
    'runtime/releases/live/scripts/cm5-gpu-userspace.sh': 'test "$1" = verify && echo live\n',
    'runtime/releases/live/bin/odk-shell': '#!/bin/sh\necho "odk-shell 1.2.3 linux/arm64"\n',
    'runtime/releases/live/run.sh': '#!/bin/sh\necho ODK_SHELL_SMOKE_OK\n',
    'runtime/releases/live/src/service.js': 'module.exports = {}',
    'runtime/releases/old/release.json': '{"id":"old","schemaVersion":1}',
    'runtime/releases/old/package.json': '{}',
    'runtime/releases/old/bin/odk-shell': '',
    'runtime/releases/old/scripts/cm5-gpu-userspace.sh': 'echo old\n',
    '.config/systemd/user/odk-shell.service': '',
  })
  const root = path.join(home, 'runtime')
  const live = path.join(root, 'releases/live')
  const old = path.join(root, 'releases/old')
  fs.symlinkSync('releases/live', path.join(root, 'current'))
  fs.symlinkSync('releases/old', path.join(root, 'previous'))
  const unit = path.join(home, '.config/systemd/user/odk-shell.service')
  fs.writeFileSync(unit, `ExecStart=${root}/current/scripts/start-kiosk.sh\n`)
  const exe = fs.realpathSync(path.join(live, 'bin/odk-shell'))
  const report = extra => acceptance(home, { ODK_RUNTIME_ROOT: root, DISPLAY: ':fixture', KIOSK_EXE: exe, KIOSK_DIR: live, ...extra })
  return { root, live, old, unit, report }
}

test('CM5 acceptance matches the exact local STT listener in a complete socket report', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_STT_PORT=01784\n',
    '.config/odk/voice-agent.env': 'ODK_VOICE_STT_URL=http://127.0.0.1:17840/inference\n',
    '.config/odk/perosnal-agent.env': 'ODK_PERSONAL_AGENT_STT_URL=http://127.0.0.1:1784/inference\n',
    'bin/ss': `#!/bin/sh
echo 'LISTEN 0 128 127.0.0.1:17840 0.0.0.0:*'
echo 'LISTEN 0 128 127.0.0.2:1784 127.0.0.1:1784'
if [ -n "$MATCH" ]; then
  echo 'LISTEN 0 128 127.0.0.1:1784 0.0.0.0:*'
  [ "$MATCH" = partial ] && exit 1
  exec awk 'BEGIN { for (i = 0; i < 20000; i++) print "LISTEN 0 128 127.0.0.1:80 0.0.0.0:*" }'
fi
`,
  })
  assert.equal(acceptance(home)('stt-bridge-listening').ok, false)
  const complete = acceptance(home, { MATCH: 'complete' })
  assert.equal(complete('stt-endpoint-consistency').ok, true)
  assert.equal(complete('stt-bridge-listening').ok, true)
  assert.equal(acceptance(home, { MATCH: 'partial' })('stt-bridge-listening').ok, false)
})

test('CM5 acceptance rejects invalid STT ports without substituting the default listener', t => {
  for (const port of ['', '0', '65536', 'private-value']) {
    const check = acceptance(fixture(t, {
      '.config/odk/runtime.env': `ODK_STT_PORT=${port}\n`,
      'bin/ss': '#!/bin/sh\necho "LISTEN 0 128 127.0.0.1:17840 0.0.0.0:*"\n',
    }))
    const endpoint = check('stt-endpoint-consistency')
    assert.equal(endpoint.ok, false)
    assert.match(endpoint.detail, /ODK_STT_PORT/)
    assert.doesNotMatch(endpoint.detail, /private-value/)
    assert.equal(check('stt-bridge-listening').ok, false)
  }
  const explicit = acceptance(fixture(t, {
    '.config/odk/perosnal-agent.env': 'ODK_PERSONAL_AGENT_STT_URL=http://127.0.0.1:0/inference\n',
  }))('stt-endpoint-consistency')
  assert.equal(explicit.ok, false)
  assert.match(explicit.detail, /ODK_PERSONAL_AGENT_STT_URL/)
})

test('CM5 acceptance distinguishes the bridge listener from the selected STT endpoint', t => {
  for (const [shared, agent, source] of [
    ['', '', /cloud/],
    ['ODK_STT_PORT=17840', 'ODK_PERSONAL_AGENT_STT_PROVIDER=aliyun', /cloud/],
    ['ODK_STT_PORT=17840', 'ODK_PERSONAL_AGENT_STT_URL=https://example.org/private-value', /explicit/],
  ]) {
    const check = acceptance(fixture(t, {
      '.config/odk/runtime.env': shared,
      '.config/odk/perosnal-agent.env': agent,
      'bin/ss': '#!/bin/sh\necho "LISTEN 0 128 127.0.0.1:17840 0.0.0.0:*"\n',
    }))
    const endpoint = check('stt-endpoint-consistency')
    assert.equal(endpoint.ok, true)
    assert.match(endpoint.detail, source)
    assert.doesNotMatch(endpoint.detail, /derives port|private-value/)
    assert.equal(check('stt-bridge-listening').ok, true)
  }
})

test('CM5 acceptance reads the OS name without importing other os-release settings', t => {
  const home = fixture(t, {
    'checkout/scripts/cm5-acceptance.sh': script.replaceAll('/etc/os-release', './os-release'),
    'checkout/os-release': 'PRETTY_NAME="Desk = \\"Edge\\""\nNAME=Base\nXDG_SESSION_TYPE=x11\n',
  })
  const check = acceptance(home, { XDG_SESSION_TYPE: 'tty' })
  assert.equal(check('os-release').detail, 'Desk = "Edge"')
  assert.equal(check('session-type').ok, false)
  fs.writeFileSync(path.join(home, 'checkout/os-release'), "NAME='Desk OS'\n")
  assert.equal(acceptance(home, { PRETTY_NAME: 'unrelated' })('os-release').detail, 'Desk OS')
})

test('CM5 acceptance preserves distinct Mali library names in JSON', t => {
  const home = fixture(t, {
    'checkout/scripts/cm5-acceptance.sh': script
      .replaceAll('/lib/firmware/mali_csffw.bin', './mali_csffw.bin')
      .replaceAll('/usr/lib/aarch64-linux-gnu/libmali', './libmali'),
    'bin/sha256sum': '#!/bin/sh\necho 1234567890abcdef\n',
    'checkout/mali_csffw.bin': '',
    'checkout/libmali/.hidden': '',
    'checkout/libmali/lib one.so': '',
    'checkout/libmali/lib\ttwo.so': '',
  })
  const evidence = () => acceptance(home)('mali-userspace').detail
  const detail = evidence()
  assert.ok(detail.includes(" $'lib\\ttwo.so'"))
  assert.ok(detail.includes(' lib\\ one.so'))
  fs.unlinkSync(path.join(home, 'checkout/libmali/lib one.so'))
  fs.unlinkSync(path.join(home, 'checkout/libmali/lib\ttwo.so'))
  assert.equal(evidence(), 'firmware 1234567890ab;')
})

test('CM5 acceptance runs the installed GPU and native binary checks from the same release', t => {
  const { live, report } = installed(t)
  const check = report()
  assert.equal(check('active-release').ok, true)
  assert.equal(check('rollback-release').ok, true)
  assert.equal(check('kiosk-release-launcher').ok, true)
  assert.equal(check('kiosk-process').ok, true)
  assert.equal(check('shell-version').detail, 'odk-shell 1.2.3 linux/arm64')
  assert.equal(check('smoke-run').detail, 'ODK_SHELL_SMOKE_OK')
  assert.equal(check('shared-libs-complete').ok, true)
  assert.equal(check('xorg-bgra-module').detail, 'live')
  fs.unlinkSync(path.join(live, 'scripts/cm5-gpu-userspace.sh'))
  assert.equal(report()('xorg-bgra-module').ok, false)
})

test('CM5 acceptance rejects partial output from failed commands', t => {
  const { live, report } = installed(t)
  fs.appendFileSync(path.join(live, 'bin/odk-shell'), 'exit 1\n')
  fs.appendFileSync(path.join(live, 'run.sh'), 'exit 124\n')
  fs.appendFileSync(path.join(live, 'scripts/check-mygo-libs.py'), 'raise SystemExit(1)\n')
  const check = report()
  const names = ['shell-version', 'smoke-run', 'shared-libs-complete']
  assert.deepEqual(names.filter(name => check(name).ok), [])
})

test('CM5 acceptance requires the exact success marker and supported native libraries', t => {
  const { live, report } = installed(t)
  fs.writeFileSync(path.join(live, 'run.sh'), '#!/bin/sh\necho "skipped: ODK_SHELL_SMOKE_OK"\n')
  fs.writeFileSync(path.join(live, 'scripts/check-mygo-libs.py'), 'raise SystemExit("GTK 4.8.3 is too old")\n')
  const check = report()
  assert.equal(check('smoke-run').ok, false)
  assert.equal(check('shared-libs-complete').ok, false)
  assert.match(check('shared-libs-complete').detail, /GTK 4\.8\.3 is too old/)
})

test('CM5 refuses the wrong architecture and external native executables', t => {
  const { live, old, report } = installed(t)
  const shell = path.join(live, 'bin/odk-shell')
  fs.writeFileSync(shell, '#!/bin/sh\necho "odk-shell 1.2.3 darwin/arm64"\n')
  assert.equal(report()('shell-version').ok, false)
  fs.unlinkSync(shell)
  fs.symlinkSync(path.join(old, 'bin/odk-shell'), shell)
  const check = report()
  for (const name of ['shell-version', 'smoke-run', 'kiosk-process']) assert.equal(check(name).ok, false, name)
})

test('CM5 graphics launcher resolves its release and preserves the caller arguments', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-graphics-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const release = path.join(dir, 'release')
  fs.mkdirSync(release)
  fs.symlinkSync('release', path.join(dir, 'current'))
  fs.copyFileSync(path.join(__dirname, '../scripts/cm5-graphics-run.sh'), path.join(release, 'run'))
  fs.writeFileSync(path.join(release, 'enter'), '#!/bin/sh\nprintf "%s\\n" "$DISPLAY" "$@"\nexit 37\n', { mode: 0o755 })
  const args = ['/path with spaces/odk-shell', '--verify-package', 'file *', '--result', 'out']
  const run = (...prefix) => spawnSync('/bin/sh', ['current/run', ...prefix, ...args], {
    cwd: dir, env: { PATH: '/usr/bin:/bin', DISPLAY: ':23' }, encoding: 'utf8',
  })
  const result = run()
  assert.equal(result.status, 37, result.stderr)
  const lines = result.stdout.trim().split('\n')
  assert.equal(lines[0], ':23')
  assert.ok(!lines.includes('--unshare-pid'), 'the service must see the host processes')
  assert.deepEqual(lines.slice(lines.indexOf('--ro-bind')), [
    '--ro-bind', path.join(release, 'usr'), '/usr', '--ro-bind', '/usr/local', '/usr/local',
    '--ro-bind', '/usr', '/usr/lib/odk/usr', '--ro-bind', '/etc/ld.so.cache', '/usr/lib/odk/ld.so.cache',
    '--ro-bind', path.join(release, 'ld.so.cache'), '/etc/ld.so.cache', '--', ...args,
  ])
  const verify = run('--verify')
  assert.equal(verify.status, 37, verify.stderr)
  assert.deepEqual(verify.stdout.trim().split('\n').slice(-args.length - 4), ['--unshare-pid', '--proc', '/proc', '--', ...args])
})

test('CM5 library probe enters the selected runtime once and rejects incomplete selections', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-graphics-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const current = path.join(dir, 'current')
  const checker = path.join(__dirname, '../scripts/check-mygo-libs.py')
  const run = () => spawnSync('python3', ['-I', '-c',
    'import runpy, sys; runpy.run_path(sys.argv[1])["enter_graphics"](sys.argv[2])',
    checker, current,
  ], { encoding: 'utf8' })
  assert.equal(run().status, 0)
  fs.symlinkSync('release', current)
  assert.notEqual(run().status, 0)
  fs.mkdirSync(path.join(dir, 'release', 'usr'), { recursive: true })
  assert.notEqual(run().status, 0)
  fs.writeFileSync(path.join(current, 'run'), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 27\n', { mode: 0o755 })
  const selected = run()
  assert.equal(selected.status, 27, selected.stderr)
  assert.equal(selected.stdout, `/usr/bin/python3\n-I\n${checker}\n`)
  fs.rmdirSync(path.join(current, 'usr'))
  fs.symlinkSync('/usr', path.join(current, 'usr'))
  assert.equal(run().status, 0)
})

test('MyGo runtime checks the GTK API version and reports missing libraries', () => {
  const checker = path.join(__dirname, '../scripts/check-mygo-libs.py')
  const run = (minor, absent = '') => spawnSync('python3', ['-I', '-c', [
    'import sys, runpy, ctypes',
    'from types import SimpleNamespace',
    'def load(name, *args, **kwargs):',
    '    if name == sys.argv[3]: raise OSError(name + " is missing")',
    '    return SimpleNamespace(gtk_get_major_version=lambda: 4, gtk_get_minor_version=lambda: int(sys.argv[2]), gtk_get_micro_version=lambda: 7)',
    'ctypes.CDLL = load',
    'runpy.run_path(sys.argv[1])["check"]()',
  ].join('\n'), checker, String(minor), absent], { encoding: 'utf8' })
  const old = run(8)
  assert.notEqual(old.status, 0)
  assert.match(old.stderr, /GTK 4\.8\.7.*4\.14/)
  for (const library of [
    'libglib-2.0.so.0', 'libgobject-2.0.so.0', 'libgio-2.0.so.0',
    'libgtk-4.so.1', 'libepoxy.so.0', 'libpango-1.0.so.0', 'libpangocairo-1.0.so.0',
    'libcairo.so.2', 'libgdk_pixbuf-2.0.so.0', 'libwebkitgtk-6.0.so.4',
    'libjavascriptcoregtk-6.0.so.1', 'libsoup-3.0.so.0',
  ]) {
    const missing = run(14, library)
    assert.notEqual(missing.status, 0, library)
    assert.ok(missing.stderr.includes(library), missing.stderr)
  }
  const valid = run(14)
  assert.equal(valid.status, 0, valid.stderr)
  assert.equal(valid.stdout, 'GTK 4.14.7\n')
})

test('CM5 acceptance keeps indented update state inside one JSON report', t => {
  const { root, report } = installed(t)
  fs.mkdirSync(path.join(root, 'state'))
  fs.writeFileSync(path.join(root, 'state/runtime-state.json'), '{\r\n\t"active": "live"\r\n}\r\n')
  assert.deepEqual(JSON.parse(report()('runtime-update-state').detail), { active: 'live' })
})

test('CM5 acceptance rejects a stale kiosk executable, working directory or launcher', t => {
  const { root, old, unit, report } = installed(t)
  fs.writeFileSync(unit, `# ExecStart=${root}/current/scripts/start-kiosk.sh\nExecStart=${old}/scripts/start-kiosk.sh\n`)
  const stale = report({ KIOSK_EXE: path.join(old, 'bin/odk-shell') })
  assert.equal(stale('kiosk-process').ok, false)
  assert.equal(stale('kiosk-release-launcher').ok, false)
  assert.equal(report({ KIOSK_DIR: old })('kiosk-process').ok, false)
})

test('CM5 acceptance rejects the old kiosk when current changes during the smoke test', t => {
  const { live, report } = installed(t)
  fs.writeFileSync(path.join(live, 'run.sh'), `#!/bin/sh
ln -sfn releases/old "$ODK_RUNTIME_ROOT/current" || exit 1
echo ODK_SHELL_SMOKE_OK
`)
  const check = report()
  assert.equal(check('smoke-run').ok, true)
  assert.equal(check('kiosk-process').ok, false)
  assert.match(check('kiosk-process').detail, /release changed/)
})

test('CM5 acceptance rejects inconsistent release metadata, external links and duplicate rollback targets', t => {
  const { root, live, old, report } = installed(t)
  fs.writeFileSync(path.join(live, 'release.json'), '{"id":"old","schemaVersion":1}')
  fs.writeFileSync(path.join(old, 'release.json'), '{"id":"old","schemaVersion":2}')
  const invalid = report()
  assert.equal(invalid('active-release').ok, false)
  assert.equal(invalid('kiosk-process').ok, false)
  assert.equal(invalid('rollback-release').ok, false)
  fs.writeFileSync(path.join(live, 'release.json'), '{"id":"live","schemaVersion":1}')
  fs.unlinkSync(path.join(root, 'previous'))
  fs.symlinkSync(live, path.join(root, 'previous'))
  assert.equal(report()('rollback-release').ok, false)
  const external = path.join(root, 'live')
  fs.renameSync(live, external)
  fs.unlinkSync(path.join(root, 'current'))
  fs.symlinkSync(external, path.join(root, 'current'))
  assert.equal(report()('active-release').ok, false)
})

test('CM5 checkout diagnostics ignore inherited release paths without an installed current link', t => {
  const { root, old, report } = installed(t)
  fs.unlinkSync(path.join(root, 'current'))
  const check = report({ ACTIVE_RUNTIME_DIR: old })
  assert.equal(check('active-release').ok, false)
  assert.equal(check('kiosk-process').ok, false)
  assert.equal(check('xorg-bgra-module').detail, 'checkout')
})

test('CM5 acceptance reports release, migration, service, runtime, and hardware evidence in one JSON contract', () => {
  assert.match(script, /SOURCE_DIR=/)
  assert.match(script, /"active-release"/)
  assert.match(script, /"rollback-release"/)
  assert.match(script, /"kiosk-release-launcher"/)
  assert.match(script, /odk-shell\.service/)
  assert.match(script, /"runtime-update-state"/)
  assert.match(script, /"runtime-migrations"/)
  assert.match(script, /"odk-remote-bridge\.service"/)
  assert.doesNotMatch(script, /face-agent/)
  assert.match(script, /"graphical-session-autostart"/)
  assert.match(script, /import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY/)
  assert.match(script, /service_evidence "odk-shell\.service" "true" "runtime"/)
  assert.match(script, /"kiosk-process"/)
  assert.doesNotMatch(script, /autostart-entry/)
  assert.match(script, /"smoke-run"/)
  assert.match(script, /"display-mode"/)
  assert.match(script, /"egl-renderer"/)
  assert.match(script, /"mali-userspace"/)
  assert.match(script, /"xorg-glamor"/)
  assert.match(script, /"xorg-bgra-module"/)
  assert.match(script, /cm5-gpu-userspace\.sh" verify/)
  assert.match(script, /glamor X acceleration enabled/)
  assert.match(script, /EGL_VENDOR\|EGL_VERSION/)
  assert.match(script, /"touch-devices"/)
  assert.match(script, /"stt-endpoint-consistency"/)
  assert.match(script, /"stt-bridge-listening"/)
  assert.match(script, /"no-shadowed-configuration"/)
  assert.match(script, /"no-zombie-config"/)
  assert.match(script, /"single-bot-installation"/)
  assert.match(script, /"no-stray-runtime-code"/)
  assert.match(script, /"hosted-pi-endpoint"/)
  assert.match(script, /^configuration_evidence$/m)
  assert.match(script, /"required"/)
  assert.match(script, /"class"/)
  assert.match(script, /\[ "\$FAILURES" -eq 0 \]/)
})

// The three ways one fact gets declared twice on a device: an explicit endpoint that disagrees with
// the port the bridge declares, a drop-in that silently overrides the env file, and a second voice
// installation outside the release.
test('CM5 acceptance reports duplicated and leftover device-local configuration', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\nODK_STT_PORT=17840\n',
    '.config/odk/perosnal-agent.env': 'ODK_PERSONAL_AGENT_STT_URL=http://127.0.0.1:19999/inference\nODK_WORKSPACE=/home/kiosk/Developer/odk\n',
    '.config/systemd/user/odk-personal-agent.service.d/tasks.conf': '[Service]\nEnvironment=ODK_WORKSPACE=/home/kiosk/Developer/odk\n',
    '.config/systemd/user/odk-personal-agent.service.d/personal-agent.conf.disabled': '[Service]\n',
    '.local/share/odk/personal-agent-releases/personal-1/src/main.mjs': '',
  })
  const check = acceptance(home)
  const endpoint = check('stt-endpoint-consistency')
  assert.equal(endpoint.ok, false)
  assert.equal(endpoint.required, true)
  assert.match(endpoint.detail, /19999.*17840/)
  const shadowed = check('no-shadowed-configuration')
  assert.equal(shadowed.ok, false)
  assert.match(shadowed.detail, /ODK_WORKSPACE/)
  assert.equal(check('no-zombie-config').ok, false)
  assert.match(check('no-zombie-config').detail, /personal-agent\.conf\.disabled/)
  assert.equal(check('single-bot-installation').ok, false)
  assert.equal(check('single-bot-installation').required, true)
})

test('CM5 acceptance accepts one declaration per fact', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\nODK_STT_PORT=17840\n',
    '.config/odk/perosnal-agent.env': 'ODK_PERSONAL_AGENT_AUDIO_DEVICE=default\n',
    '.config/systemd/user/odk-personal-agent.service.d/tasks.conf': '[Service]\nEnvironment=ODK_TASK_TARGETS_FILE=/home/kiosk/.config/odk/task-targets.json\n',
  })
  const check = acceptance(home)
  assert.equal(check('stt-endpoint-consistency').ok, true)
  assert.match(check('stt-endpoint-consistency').detail, /derives port 17840/)
  assert.equal(check('no-shadowed-configuration').ok, true)
  assert.equal(check('no-zombie-config').ok, true)
  assert.equal(check('single-bot-installation').ok, true)
  assert.equal(check('no-stray-runtime-code').ok, true)
})

// The Console path discovers the desk's own Pi host through the descriptor the daemon publishes, so
// the report has to state whether that descriptor names a socket that is actually there.
test('CM5 acceptance reports the published Hosted Pi endpoint rather than assuming it works', async t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\n',
    'bin/systemctl': '#!/bin/sh\nprintf "active\\n"\n',
  })
  const socketPath = path.join(home, 'run/gone.sock')
  const descriptor = path.join(home, 'run/odk/hosted-pi/endpoint.json')
  fs.mkdirSync(path.dirname(descriptor), { recursive: true, mode: 0o700 })
  fs.writeFileSync(descriptor, JSON.stringify({ version: 1, socketPath }), { mode: 0o600 })
  const dead = acceptance(home)('hosted-pi-endpoint')
  assert.equal(dead.ok, false)
  assert.equal(dead.required, false)
  assert.match(dead.detail, /gone\.sock is not a live socket/)

  // A socket file that exists is what a Console needs; `-S` is the same test the service's connect
  // would fail without, so a live listener is the only case that may report ok.
  const server = net.createServer()
  await new Promise(resolve => server.listen(socketPath, resolve))
  t.after(() => server.close())
  const live = acceptance(home)('hosted-pi-endpoint')
  assert.equal(live.ok, true)
  assert.match(live.detail, /is a live socket/)
})

test('CM5 acceptance does not claim an endpoint when the host is not running', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\n',
    'bin/systemctl': '#!/bin/sh\nprintf "inactive\\n"\n',
    'run/odk/hosted-pi/endpoint.json': '{"version":1,"socketPath":"/whatever.sock"}',
  })
  const check = acceptance(home)('hosted-pi-endpoint')
  assert.equal(check.ok, false)
  assert.match(check.detail, /not active, so it publishes no endpoint/)
})

// This report is usually started over SSH, where the session type belongs to the SSH session rather
// than to the desk. A display that answers is the fact being accepted, so a working X session must
// not be reported as a failure just because the report was launched from a terminal.
test('CM5 acceptance accepts a display that answers even from a non-graphical session', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\n',
    'bin/xrandr': '#!/bin/sh\nprintf "Screen 0: minimum 320 x 200, current 1920 x 1280, maximum 16384 x 16384\\nHDMI-1 connected primary 1920x1280+0+0 (normal left inverted right x axis y axis) 222mm x 148mm\\n   1920x1280     60.00*+\\n"\n',
  })
  // The stub stands in for a display that answers; DISPLAY itself is left unset so this test does not
  // also launch the 60-second native smoke, which is a different check with its own evidence.
  const check = acceptance(home, { XDG_SESSION_TYPE: 'tty' })
  assert.equal(check('session-type').ok, true)
  assert.match(check('session-type').detail, /an X display answered with mode 1920x1280/)
  assert.equal(check('display-mode').ok, true)
  assert.equal(check('panel-resolution').ok, true)
  assert.match(check('panel-resolution').detail, /active mode 1920x1280/)

  // With nothing answering, the same run is still a failure rather than an assumption.
  const silent = fixture(t, { '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\n' })
  const unanswered = acceptance(silent, { XDG_SESSION_TYPE: 'tty' })
  assert.equal(unanswered('session-type').ok, false)
  assert.equal(unanswered('display-mode').ok, false)
})

function displayReport(t, size, outputs, status = 0) {
  const home = fixture(t, {
    'bin/xrandr': `#!/bin/sh
[ "$1" = --current ] || exit 2
cat <<'RANDR'
Screen 0: minimum 320 x 200, current ${size}, maximum 16384 x 16384
${outputs}
RANDR
exit ${status}
`,
  })
  return acceptance(home, { XDG_SESSION_TYPE: 'tty', DISPLAY: ':0' })
}

test('CM5 acceptance reports a virtual X desktop without accepting a disconnected panel', t => {
  const check = displayReport(t, '3840 x 2160', `DP-1 disconnected 3840x2160+0+0 (normal left inverted right x axis y axis)
   3840x2160     60.00
HDMI-1 disconnected (normal left inverted right x axis y axis)`)
  assert.equal(check('active-release').ok, false)
  assert.equal(check('session-type').ok, true)
  assert.match(check('session-type').detail, /3840x2160/)
  assert.equal(check('display-mode').ok, false)
  assert.match(check('display-mode').detail, /no active connected output/)
  assert.equal(check('panel-resolution').ok, false)
})

test('CM5 acceptance ignores a marked mode on a disconnected output and a disabled primary', t => {
  const check = displayReport(t, '1920 x 1280', `DP-1 disconnected 1920x1280+0+0
   1920x1280     60.00*+
HDMI-1 connected primary (normal left inverted right x axis y axis)
   1920x1080     60.00+`)
  assert.equal(check('session-type').ok, true)
  assert.equal(check('display-mode').ok, false)
  assert.equal(check('panel-resolution').ok, false)
})

test('CM5 acceptance uses the rotated primary output instead of a secondary mode or the combined desktop', t => {
  const check = displayReport(t, '5120 x 2160', `DP-1 connected 3840x2160+0+0
   3840x2160     60.00*+
HDMI-1 connected primary 1280x1920+3840+0 left (normal left inverted right x axis y axis) 222mm x 148mm
   1920x1280     60.00*+`)
  assert.match(check('session-type').detail, /5120x2160/)
  assert.match(check('display-mode').detail, /active mode 1280x1920 on HDMI-1/)
  assert.equal(check('panel-resolution').ok, true)
})

test('CM5 acceptance never substitutes a supported secondary output for an unsupported primary', t => {
  const check = displayReport(t, '5760 x 2160', `HDMI-1 connected 1920x1080+3840+0
   1920x1080     60.00*+
DP-1 connected primary 3840x2160+0+0
   3840x2160     60.00*+`)
  assert.equal(check('display-mode').ok, true)
  assert.equal(check('panel-resolution').ok, false)
  assert.match(check('panel-resolution').detail, /3840x2160 on DP-1/)
})

test('CM5 acceptance uses the first active connected output without an active primary', t => {
  const check = displayReport(t, '4480 x 1440', `DP-1 disconnected primary 3840x2160+0+0
HDMI-1 connected (normal left inverted right x axis y axis)
HDMI-2 connected 1920x1280+0+0
   custom-panel  60.00
DP-2 connected 2560x1440+1920+0
   2560x1440     60.00*+`)
  assert.match(check('display-mode').detail, /active mode 1920x1280 on HDMI-2/)
  assert.equal(check('panel-resolution').ok, true)
})

test('CM5 acceptance rejects a failed xrandr query even after a valid active mode', t => {
  const check = displayReport(t, '1920 x 1280', `HDMI-1 connected primary 1920x1280+0+0
   1920x1280     60.00*+`, 1)
  for (const name of ['session-type', 'display-mode', 'panel-resolution']) assert.equal(check(name).ok, false, name)
})

// A stale copy of runtime code beside the release once made the release's own preflight read the
// wrong tree. The report must name it instead of leaving it invisible.
test('CM5 acceptance reports runtime code copied outside the release', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\n',
    'runtime/integrations/personal-agent/src/main.mjs': '// stale copy\n',
  })
  const check = acceptance(home, { ODK_RUNTIME_ROOT: path.join(home, 'runtime') })
  const stray = check('no-stray-runtime-code')
  assert.equal(stray.ok, false)
  assert.equal(stray.required, true)
  assert.match(stray.detail, /runtime\/integrations/)
})


test('CM5 acceptance accepts legacy Personal Agent upgrade configuration', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_STT_PORT=17840\n',
    '.config/odk/voice-agent.env': 'ODK_VOICE_STT_URL=http://127.0.0.1:19999/inference\n',
  })
  const endpoint = acceptance(home)('stt-endpoint-consistency')
  assert.equal(endpoint.ok, false)
  assert.match(endpoint.detail, /19999.*17840/)
})

// `show -p Environment` does not repeat EnvironmentFile= declarations. The report must inspect
// the same host the kiosk process receives.
test('CM5 acceptance checks a Pi Sessions host declared in runtime.env', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\nODK_PI_SSH_HOST=fixture-host\n',
    'bin/systemctl': '#!/bin/sh\ncase "$*" in\n  *show*Environment*) printf "Environment=ODK_RUNTIME_ROOT=/fixture\\n" ;;\n  *) printf "active\\n" ;;\nesac\n',
    'bin/ssh': '#!/bin/sh\ncase " $* " in\n  *" fixture-host true "*) exit 0 ;;\n  *) exit 1 ;;\nesac\n',
  })
  const check = acceptance(home)('pi-sessions-remote-source')
  assert.equal(check.ok, true)
  assert.equal(check.required, false)
  assert.match(check.detail, /fixture-host answered SSH/)
})

test('CM5 acceptance reports an unreachable Pi Sessions host without claiming a source', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\nODK_PI_SSH_HOST=fixture-host\n',
    'bin/systemctl': '#!/bin/sh\ncase "$*" in\n  *show*Environment*) printf "Environment=ODK_RUNTIME_ROOT=/fixture\\n" ;;\n  *) printf "active\\n" ;;\nesac\n',
    'bin/ssh': '#!/bin/sh\nexit 1\n',
  })
  const check = acceptance(home)('pi-sessions-remote-source')
  assert.equal(check.ok, false)
  assert.equal(check.required, false)
  assert.match(check.detail, /fixture-host did not answer SSH/)
})

test('CM5 acceptance prefers an explicit systemd Pi Sessions host over runtime.env', t => {
  const home = fixture(t, {
    '.config/odk/runtime.env': 'ODK_WORKSPACE=/home/kiosk/Developer/odk\nODK_PI_SSH_HOST=runtime-host\n',
    'bin/systemctl': '#!/bin/sh\ncase "$*" in\n  *show*Environment*) printf "Environment=ODK_PI_SSH_HOST=systemd-host\\n" ;;\n  *) printf "active\\n" ;;\nesac\n',
    'bin/ssh': '#!/bin/sh\ncase " $* " in\n  *" systemd-host true "*) exit 0 ;;\n  *) exit 1 ;;\nesac\n',
  })
  const check = acceptance(home)('pi-sessions-remote-source')
  assert.equal(check.ok, true)
  assert.match(check.detail, /systemd-host answered SSH/)
})

test('CM5 staging gates on reserved root space and always cleans its own staging directory', () => {
  const stage = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'cm5-stage-release.sh'), 'utf8')
  assert.match(stage, /ODK_STAGE_MIN_FREE_MB/, 'staging declares a configurable free-space floor')
  assert.match(stage, /df -Pk|--output=avail|awk.*avail/, 'staging measures available root space on the device')
  assert.match(stage, /insufficient|Insufficient|reserve/i, 'staging reports an honest insufficient-space failure')
  assert.match(stage, /trap cleanup EXIT/, 'staging keeps the cleanup trap')
  assert.match(stage, /rm -rf -- '\$\{STAGING_DIR\}'/, 'cleanup removes only this run\'s staging directory')
  // The space check must run before any source transfer.
  assert.ok(stage.indexOf('ODK_STAGE_MIN_FREE_MB') < stage.indexOf('rsync -a'), 'space check precedes rsync')
})

test('CM5 installation checks the selected runtime without replacing board graphics libraries', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-install-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const installer = fs.readFileSync(path.join(__dirname, '../scripts/cm5-install.sh'), 'utf8')
  const block = installer.slice(installer.indexOf('echo "== checking the native graphics'),
    installer.indexOf('echo "== installing the bundled CJK'))
  assert.ok(block.length > 0)
  const current = path.join(dir, 'current')
  fs.symlinkSync('/usr/bin/awk', path.join(dir, 'awk'))
  const run = (status = 0) => spawnSync('/bin/bash', ['-s'], {
    encoding: 'utf8', cwd: dir, env: { PATH: dir, PROBE_STATUS: String(status) },
    input: `set -eu
      SUDO='' DIR="$PWD"
      apt-get() { echo "apt-get $*"; }
      apt-cache() { echo "Candidate: 4.8.3"; }
      dpkg() { return 1; }
      ${block.replaceAll('/opt/odk/graphics/current', '"$PWD/current"')}`,
  })
  const stock = run()
  assert.notEqual(stock.status, 0)
  assert.match(stock.stderr, /GTK 4\.14.*4\.8\.3/)
  fs.symlinkSync('release', current)
  const broken = run()
  assert.notEqual(broken.status, 0)
  assert.doesNotMatch(broken.stdout, /apt-get/)
  fs.mkdirSync(path.join(dir, 'release'))
  fs.writeFileSync(path.join(current, 'run'), '#!/bin/sh\necho "probe $*"\nexit "$PROBE_STATUS"\n', { mode: 0o755 })
  const ready = run()
  assert.equal(ready.status, 0, ready.stderr)
  assert.match(ready.stdout, /probe \/usr\/bin\/python3 -I scripts\/check-mygo-libs\.py[\s\S]+apt-get install.*rsync python3/)
  assert.match(ready.stdout, /apt-get install.*\blibglib2\.0-bin\b/)
  assert.doesNotMatch(ready.stdout + ready.stderr, /libgtk|libwebkit|libgl(?!ib)|libegl|Mali/)
  const failed = run(9)
  assert.equal(failed.status, 9)
  assert.doesNotMatch(failed.stdout, /apt-get/)
})

test('the device installer rechecks free space before dependency install', () => {
  const install = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'cm5-install.sh'), 'utf8')
  assert.match(install, /ODK_STAGE_MIN_FREE_MB/, 'the installer uses the same reserve floor')
  assert.match(install, /df -Pk/, 'the installer measures free space again on the device')
  assert.match(install, /Insufficient root space for dependency install/, 'the installer fails honestly before a partial install')
  assert.ok(install.indexOf('Insufficient root space for dependency install') < install.indexOf('pnpm install'), 'the check precedes pnpm install')
})

test('CM5 acceptance reports root headroom and retained release count', () => {
  assert.match(script, /root-disk-headroom/)
  assert.match(script, /ODK_STAGE_MIN_FREE_MB/)
  assert.match(script, /find "\$DISK_ROOT\/releases"/)
  assert.match(script, /du -sm "\$DISK_ROOT\/state"/)
})

test('the device installer removes only a partial, unactivated release on failure', () => {
  const install = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'cm5-install.sh'), 'utf8')
  assert.match(install, /trap cleanup_partial_release EXIT/)
  assert.match(install, /RELEASE_ACTIVATED=0/)
  assert.match(install, /RELEASE_ACTIVATED=1/, 'activation protects the release from cleanup')
  assert.match(install, /"\$\{RELEASE_ACTIVATED:-0\}" != 1/, 'cleanup refuses an activated release')
  assert.ok(install.indexOf('RELEASE_ACTIVATED=1') > install.indexOf('update-runtime.js'), 'activation clears the cleanup duty only after the transaction')
})
