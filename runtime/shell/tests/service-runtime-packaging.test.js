const { notPortedOnWindows } = require('./not-ported')
if (notPortedOnWindows(require('node:test').test, 'cm5-tooling')) return
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const { findRepositoryRoot } = require('./helpers/repo-root')
const root = findRepositoryRoot(__dirname)
const scriptsDir = fs.existsSync(path.join(root, 'runtime/shell/scripts'))
  ? path.join(root, 'runtime/shell/scripts')
  : path.join(root, 'scripts')
const integrationsDir = fs.existsSync(path.join(root, 'integrations'))
  ? path.join(root, 'integrations')
  : root
const allowed = ['service_runtime.py', ...['__init__','__main__','cli','admission','builder','composition','docker_backend','manifest','manager','python_backend','systemd_controller'].map(n => `odk_service_runtime/${n}.py`)]
function fixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-manager-seal-')))
  const source = path.join(dir, 'integrations')
  for (const name of [...allowed.map(n => `service-runtime/${n}`), 'other/src/main.js', 'service-runtime/tests/test_manager.py', 'service-runtime/.venv/bin/python', 'service-runtime/__pycache__/secret.pyc', 'service-runtime/.env', 'service-runtime/credentials.json', 'service-runtime/private.tmp', 'service-runtime/README.md', 'service-runtime/odk_service_runtime/undeclared.py']) {
    const file = path.join(source, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'fixture')
  }
  return { dir, source, destination: path.join(dir, 'sealed') }
}
function files(dir) { return fs.readdirSync(dir, {withFileTypes:true}).flatMap(e=> e.isDirectory() ? files(path.join(dir,e.name)).map(n=>`${e.name}/${n}`) : [e.name]).sort() }
const pollerFiles = ['poller.py', 'pyproject.toml', 'uv.lock']
function addPoller(source) {
  const dir = path.join(source, 'futu-poller')
  fs.mkdirSync(path.join(dir, '.venv/bin'), { recursive: true })
  fs.symlinkSync(process.execPath, path.join(dir, '.venv/bin/python'))
  fs.mkdirSync(path.join(dir, '__pycache__'))
  for (const name of [...pollerFiles, '__pycache__/poller.pyc']) fs.writeFileSync(path.join(dir, name), 'fixture')
}
test('direct integration copy keeps locked Futu inputs without the host interpreter or caches', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }))
  addPoller(f.source)
  const result = copy(f)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(files(path.join(f.destination, 'futu-poller')), pollerFiles)
})
function copy(f) {
  const script = 'source "$1"; run_as_target_user() { "$@"; }; if declare -f copy_integrations_release_input >/dev/null; then copy_integrations_release_input "$2/" "$3/"; else copy_release_input "$2/" "$3/"; fi'
  return spawnSync('bash',['-c',script,'fixture',path.join(scriptsDir,'cm5-personal-agent.sh'),f.source,f.destination],{encoding:'utf8'})
}
test('Given manager developer state, when sealed, then only launcher and declared stdlib modules remain', () => {
  const f=fixture(); try { const r=copy(f); assert.equal(r.status,0,r.stderr); assert.deepEqual(files(path.join(f.destination,'service-runtime')),allowed.sort()); assert.equal(fs.readFileSync(path.join(f.destination,'other/src/main.js'),'utf8'),'fixture') } finally { fs.rmSync(f.dir,{recursive:true,force:true}) }
})
test('Given a symlinked declared module, sealing fails before copying integrations', () => {
  const f=fixture(); try { fs.unlinkSync(path.join(f.source,'service-runtime/service_runtime.py')); fs.symlinkSync('../other/src/main.js',path.join(f.source,'service-runtime/service_runtime.py')); const r=copy(f); assert.notEqual(r.status,0); assert.equal(fs.existsSync(f.destination),false) } finally {fs.rmSync(f.dir,{recursive:true,force:true})}
})
test('Given a missing declared module, sealing fails without a partial destination', () => {
  const f=fixture(); try { fs.unlinkSync(path.join(f.source,'service-runtime/odk_service_runtime/manager.py'));const r=copy(f);assert.notEqual(r.status,0);assert.equal(fs.existsSync(f.destination),false) } finally {fs.rmSync(f.dir,{recursive:true,force:true})}
})
test('Given no optional manager, sealing retains the other integration', () => {
  const f=fixture(); try {fs.rmSync(path.join(f.source,'service-runtime'),{recursive:true});const r=copy(f);assert.equal(r.status,0,r.stderr);assert.deepEqual(files(f.destination),['other/src/main.js'])} finally {fs.rmSync(f.dir,{recursive:true,force:true})}
})
test('Both release paths use the same manager allowlist before transfer or copy', () => {
 const stage=fs.readFileSync(path.join(scriptsDir,'cm5-stage-release.sh'),'utf8'); const install=fs.readFileSync(path.join(scriptsDir,'cm5-install.sh'),'utf8'); assert(stage.includes('"${SERVICE_RUNTIME_RELEASE_FILTERS[@]}"')); assert(stage.indexOf('validate_service_runtime_source "${ROOT}/integrations"') < stage.indexOf('ssh "${TARGET}"')); assert(install.includes('copy_integrations_release_input "${REPOSITORY_ROOT}/${tree}/"')); assert(!/\b(?:uv|docker) (?:install|run|pull)/.test(stage));
})
test('staging builds only the target Shell and copies the same manager allowlist', t => {
  const f = fixture()
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }))
  const repo = path.join(f.dir, 'repo')
  const scripts = path.join(repo, 'runtime/shell/scripts')
  for (const name of ['runtime/shell/scripts', 'runtime/shell/bin', 'runtime/shell/assets/fonts', 'runtime/android/app/src/main', 'experiments', 'peripherals', '.agents', 'tmp']) {
    fs.mkdirSync(path.join(repo, name), { recursive: true })
  }
  for (const name of ['cm5-stage-release.sh', 'cm5-personal-agent.sh', 'build-shell.mjs', 'check-mygo-libs.py']) {
    fs.copyFileSync(path.join(scriptsDir, name), path.join(scripts, name))
  }
  fs.cpSync(f.source, path.join(repo, 'integrations'), { recursive: true })
  addPoller(path.join(repo, 'integrations'))
  fs.writeFileSync(path.join(repo, 'DESIGN.md'), 'fixture')
  fs.writeFileSync(path.join(repo, 'runtime/shell/package.json'), JSON.stringify({ version: '9.4.7' }))
  const generated = ['dist/previews/pixel.png', 'coverage/index.html', '.nyc_output/raw.json', '.artifacts/previews/phone.png',
    'src/renderer/avatars/old-sdk.js', 'build/old', 'native/odk-process/build/old', 'test-results/desktop.xml', 'debug.log', 'odk-shell', 'odk-shell.test', 'odk-shell.test.exe',
    'cmd/odk-shell/odk-shell', 'cmd/odk-shell/odk-shell.exe', 'cmd/odk-shell/odk-shell.test', 'internal/desk/desk.test.exe', 'assets/assets.test']
  for (const name of generated) {
    const file = path.join(repo, 'runtime/shell', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'development artifact')
  }
  fs.writeFileSync(path.join(repo, 'runtime/shell/bin/odk-shell'), 'unrelated local build')
  fs.writeFileSync(path.join(repo, 'runtime/shell/bin/local-only'), 'do not ship')
  const inputs = ['go.mod', 'go.sum', 'cmd/odk-shell/main.go', 'internal/desk/state.go', 'internal/packages/frame.html',
    'assets/assets.go', 'assets/icons.json', 'assets/layout.json', 'assets/appearance.json', 'assets/onee/onee.avatar.json',
    'assets/onee/poses.json', 'assets/fonts/NotoSansSC-Regular.ttf', 'assets/fonts/Montserrat-Bold.ttf',
    'assets/fonts/zpix.ttf', 'assets/fonts/zpix.woff2', 'native/odk-process/binding.gyp', 'native/odk-process/src/odk_process.cc']
  for (const name of inputs) {
    assert.ok(fs.statSync(path.join(scriptsDir, '..', name)).isFile(), name)
    const file = path.join(repo, 'runtime/shell', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, name)
  }
  const bin = path.join(f.dir, 'bin')
  fs.mkdirSync(bin)
  const log = path.join(f.dir, 'commands')
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), '#!/bin/bash\n' + body + '\n', { mode: 0o700 })
  stub('ssh', [
    'input="$(cat)"',
    'printf "%s\\n" "$input" >> "$FIXTURE_LOG"',
    'case "$2" in *"/opt/odk/graphics/current"*)',
    '  test "$input" = "$(cat "$PROBE")" || exit 81',
    '  if [ "$FAIL_GRAPHICS" = 1 ]; then exit 82; fi ;;',
    'esac',
    'case "$input" in *"df -Pk"*) echo 9999999;; *"mkdir "*) [ "$BUSY" != 1 ];; esac',
  ].join('\n'))
  stub('rsync', 'args=("$@"); last=$(($# - 1)); dest="${args[$last]}"; dest="${dest#*:}"; args[$last]="$dest"; mkdir -p "$dest"; exec /usr/bin/rsync "${args[@]}"')
  stub('go', [
    'echo "$PWD $GOOS/$GOARCH $CGO_ENABLED $GOWORK $*" >> "$FIXTURE_LOG"',
    '[ "$FAIL_BUILD" != 1 ] || exit 73',
    '[ "$1" = build ] || exit 74',
    'while [ "$#" -gt 1 ] && [ "$1" != "-o" ]; do shift; done',
    'test "$1" = "-o" || exit 75',
    'mkdir -p "$(dirname "$2")" && echo target > "$2" && chmod 755 "$2"',
  ].join('\n'))
  for (const name of ['uv', 'docker', 'systemctl', 'apt-get', 'sudo']) stub(name, 'echo forbidden >> "$FIXTURE_LOG"; exit 91')
  const remote = path.join(f.dir, 'remote')
  const tmp = path.join(repo, 'tmp')
  const stage = (fail, busy = false, graphics = false) => spawnSync('bash', [path.join(scripts, 'cm5-stage-release.sh')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, TMPDIR: tmp, FIXTURE_LOG: log, ODK_CM5_TARGET: 'fixture-never-connected',
      PROBE: path.join(scripts, 'check-mygo-libs.py'), FAIL_GRAPHICS: graphics ? '1' : '0',
      ODK_RUNTIME_ROOT: remote, ODK_STAGING_ID: 'fixture', ODK_SKIP_HOST_PREFLIGHT: '1', FAIL_BUILD: fail ? '1' : '0', BUSY: busy ? '1' : '0' },
  })
  assert.equal(stage(false, false, true).status, 82)
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /linux\/arm64|mkdir /)
  assert.equal(fs.existsSync(remote), false)
  assert.notEqual(stage(true).status, 0)
  assert.deepEqual(fs.readdirSync(tmp), [])
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /bash scripts\/cm5-install\.sh/)
  assert.notEqual(stage(false, true).status, 0)
  assert.deepEqual(fs.readdirSync(tmp), [])
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /rm -rf/)
  const result = stage(false)
  assert.equal(result.status, 0, result.stderr)
  const staged = path.join(remote, 'staging/fixture/repo')
  assert.deepEqual(files(path.join(staged, 'integrations/futu-poller')), pollerFiles)
  assert.deepEqual(files(path.join(staged, 'integrations/service-runtime')), allowed.sort())
  assert.deepEqual(files(path.join(staged, 'runtime/shell/bin')), ['odk-shell'])
  for (const name of inputs) assert.equal(fs.readFileSync(path.join(staged, 'runtime/shell', name), 'utf8'), name)
  assert.match(fs.readFileSync(path.join(scriptsDir, 'cm5-install.sh'), 'utf8'), /assets\/fonts\/NotoSansSC-Regular\.ttf/)
  assert.equal(fs.readFileSync(path.join(staged, 'runtime/shell/bin/odk-shell'), 'utf8'), 'target\n')
  assert.equal(fs.readFileSync(path.join(repo, 'runtime/shell/bin/odk-shell'), 'utf8'), 'unrelated local build')
  const commands = fs.readFileSync(log, 'utf8')
  assert.match(commands, /runtime\/shell linux\/arm64 0 off build .*\.\/cmd\/odk-shell/)
  assert.match(commands, /-ldflags -X main\.version=9\.4\.7 -o /)
  for (const name of generated) assert.equal(fs.existsSync(path.join(staged, 'runtime/shell', name)), false, name)
  assert.match(commands, /bash scripts\/cm5-install\.sh/)
  assert.doesNotMatch(commands, /forbidden/)
  assert.deepEqual(fs.readdirSync(tmp), [])
  assert.equal(fs.readFileSync(path.join(staged, 'integrations/other/src/main.js'), 'utf8'), 'fixture')
})
test('The installer integration branch seals the same sources and retains private-file exclusions', () => {
 const f=fixture();try {fs.writeFileSync(path.join(f.source,'other/.env'),'fixture-secret'); const text=fs.readFileSync(path.join(scriptsDir,'cm5-install.sh'),'utf8'); const start=text.indexOf('  for tree in peripherals integrations experiments .agents; do');const end=text.indexOf('\n  done',start)+7;assert(start>=0 && end>start); const body=text.slice(start,end);const script='source "$1"; run_as_target_user() { "$@"; }; REPOSITORY_ROOT="$2"; RELEASE_DIR="$3"; '+body; const repo=path.join(f.dir,'repo');fs.mkdirSync(repo);fs.mkdirSync(f.destination,{recursive:true});fs.renameSync(f.source,path.join(repo,'integrations')); const r=spawnSync('bash',['-c',script,'fixture',path.join(scriptsDir,'cm5-personal-agent.sh'),repo,f.destination],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.deepEqual(files(path.join(f.destination,'integrations/service-runtime')),allowed.sort());assert(!fs.existsSync(path.join(f.destination,'integrations/other/.env')));assert(fs.existsSync(path.join(f.destination,'integrations/other/src/main.js')))
 }finally{fs.rmSync(f.dir,{recursive:true,force:true})}
})
test('A clean sealed manager imports and displays CLI help using only the Python standard library', () => {
 const f=fixture();try{fs.rmSync(path.join(f.source,'service-runtime'),{recursive:true});fs.cpSync(path.join(integrationsDir,'service-runtime'),path.join(f.source,'service-runtime'),{recursive:true});const r=copy(f);assert.equal(r.status,0,r.stderr);const py=spawnSync('python3',['-S',path.join(f.destination,'service-runtime/service_runtime.py'),'--help'],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:f.dir}});assert.equal(py.status,0,py.stderr);for(const name of ['install','update','enable','disable','rollback','remove','inspect','list','run'])assert(py.stdout.includes(name));assert.deepEqual(files(path.join(f.destination,'service-runtime')).filter(n=>!n.includes('__pycache__')),allowed.sort())}finally{fs.rmSync(f.dir,{recursive:true,force:true})}
})
test('A symlinked integration ancestor fails before copying manager sources', () => {
 const f=fixture();try {const alias=path.join(f.dir,'alias');fs.symlinkSync(f.source,alias,'dir');const r=copy({...f,source:alias});assert.notEqual(r.status,0);assert(!fs.existsSync(f.destination))}finally{fs.rmSync(f.dir,{recursive:true,force:true})}
})
