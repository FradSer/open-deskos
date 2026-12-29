const { notPortedOnWindows } = require('./not-ported')
if (notPortedOnWindows(require('node:test').test, 'cm5-tooling')) return

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')

test('CM5 graphics builds isolate Debian packages and preserve the selected runtime on failure', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-build-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = fs.readFileSync(path.join(__dirname, '../scripts/cm5-build-graphics.sh'), 'utf8')
  const destination = path.join(root, 'opt/odk/graphics')
  fs.mkdirSync(path.join(destination, 'previous'), { recursive: true })
  fs.symlinkSync('previous', path.join(destination, 'current'))
  fs.writeFileSync(path.join(root, 'builder'), source.replaceAll('/opt', path.join(root, 'opt')))
  for (const name of ['run', 'host']) fs.writeFileSync(path.join(root, `cm5-graphics-${name}.sh`), name)
  const gpu = fs.readFileSync(path.join(__dirname, '../scripts/cm5-gpu-userspace.sh'), 'utf8')
  const lib = path.join(root, 'lib')
  const driver = path.join(lib, 'libmali', 'libmali-valhall-g610-g24p0-x11-gbm.so')
  fs.writeFileSync(path.join(root, 'cm5-gpu-userspace.sh'), gpu.replace('/usr/lib/aarch64-linux-gnu', lib))
  fs.writeFileSync(path.join(root, 'cm5-glamor-bgra.sh'), '')
  fs.mkdirSync(path.dirname(driver), { recursive: true })
  fs.writeFileSync(driver, '928ab0ae3346c06a061181445ef1afd1dcfb0c8e055491f08ffc59aeb1a8e785\n')
  function tool(name, body) {
    fs.writeFileSync(path.join(root, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o755 })
  }
  tool('id', 'echo 0')
  tool('uname', 'echo aarch64')
  tool('sha256sum', 'cat "$1"')
  tool('find', 'test ! -L "$1" && echo "$1"')
  tool('chown', 'test "$*" = "-hR 0:0 $3"')
  tool('getcap', 'echo "$2/bin/bwrap cap_net_raw=ep"')
  tool('setcap', 'test "$1" = -r && test -f "$2" && echo cleared >> "$LOG"')
  tool('bwrap', 'echo bookworm')
  tool('unshare', 'test "$1 $2 $3" = "--mount --propagation private"; shift 3; exec "$@"')
  tool('mmdebstrap', `echo "$*" >> "$LOG"
    while [ "$1" != trixie ]; do shift; done
    mkdir -p "$2/etc" "$2/usr/bin" "$2/var/lib/dpkg"
    if [ "$FAIL" = 1 ]; then exit 34; fi
    echo trixie > "$2/usr/bin/bwrap"
    chmod 4755 "$2/usr/bin/bwrap"
    echo cache > "$2/etc/ld.so.cache"`)
  tool('dpkg-query', 'test -d "${1#--admindir=}" && echo "libgtk-4-1 4.18.6"')
  const log = path.join(root, 'commands')
  const run = (fail, ...args) => spawnSync('/bin/bash', ['builder', ...args], {
    cwd: root, encoding: 'utf8', env: { PATH: root + ':/usr/bin:/bin', LOG: log, FAIL: fail },
  })
  const good = run('0')
  assert.equal(good.status, 0, good.stderr)
  const dir = good.stdout.trim()
  assert.equal(path.dirname(dir), destination)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['enter', 'ld.so.cache', 'packages', 'run', 'usr'])
  assert.equal(fs.readFileSync(path.join(dir, 'packages'), 'utf8'), 'libgtk-4-1 4.18.6\n')
  assert.equal(fs.readFileSync(path.join(dir, 'usr/lib/odk/host'), 'utf8'), 'host')
  const manifest = 'usr/share/vulkan/icd.d/odk-mali.json'
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, manifest))), {
    file_format_version: '1.0.0', ICD: { library_path: '/usr/lib/odk' + driver, api_version: '1.3.276' },
  })
  fs.writeFileSync(driver, 'different\n')
  for (const missing of [false, true]) {
    if (missing) fs.unlinkSync(driver)
    const fallback = run('0')
    assert.equal(fallback.status, 0, fallback.stderr)
    assert.equal(fs.existsSync(path.join(fallback.stdout.trim(), manifest)), false)
  }
  for (const file of ['enter', 'run', 'usr/bin/bwrap', 'usr/lib/odk/host']) {
    assert.equal(fs.statSync(path.join(dir, file)).mode & 0o6777, 0o755, file)
  }
  for (const mount of ['usr/local', 'usr/lib/odk/usr', 'usr/lib/odk/ld.so.cache']) fs.accessSync(path.join(dir, mount))
  const entries = fs.readdirSync(destination).sort()
  assert.equal(run('1', 'ustc').status, 34)
  assert.deepEqual(fs.readdirSync(destination).sort(), entries)
  assert.equal(fs.readlinkSync(path.join(destination, 'current')), 'previous')
  assert.equal(run('0', 'unknown').status, 64)
  fs.renameSync(destination, destination + '.saved')
  fs.symlinkSync(destination + '.saved', destination)
  const linked = run('0')
  assert.notEqual(linked.status, 0)
  assert.match(linked.stderr, /only root can change/)
  assert.deepEqual(fs.readdirSync(destination).sort(), entries)
  const commands = fs.readFileSync(log, 'utf8')
  assert.match(commands, /--mode=root --variant=apt --format=directory --architectures=arm64/)
  assert.match(commands, /--include=.*libgtk-4-1,.*libwebkitgtk-6\.0-4,.*bubblewrap/)
  assert.match(commands, /--include=.*libxcb-dri2-0,/)
  assert.match(commands, /--keyring=\/usr\/share\/keyrings\/debian-archive-keyring\.gpg/)
  assert.match(commands, /https:\/\/deb\.debian\.org\/debian trixie main/)
  assert.match(commands, /https:\/\/mirrors\.ustc\.edu\.cn\/debian-security trixie-security main/)
  assert.match(commands, /cleared/)
})
