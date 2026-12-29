import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const bundle = fileURLToPath(new URL('../tools/bundle.mjs', import.meta.url))
const binaries = [
  ['bootloader/bootloader.bin', '0x0'],
  ['partition_table/partition-table.bin', '0x8000'],
  ['odk_c6_gateway.bin', '0x10000'],
]

function image(path) {
  if (path !== 'odk_c6_gateway.bin') return Buffer.from(path)
  const result = Buffer.alloc(32 + 256)
  result.writeUInt32LE(0xabcd5432, 32)
  result.write('test-build', 48)
  result.write('odk_c6_gateway', 80)
  result.write('v6.1.1', 144)
  return result
}

function packageBuild(t, target, revision, adjust = () => {}) {
  const build = mkdtempSync(join(tmpdir(), 'odk-c6-'))
  t.after(() => rmSync(build, { recursive: true, force: true }))
  const output = join(build, 'bundle')
  const description = {
    target, git_revision: revision, project_version: 'test-build',
    project_name: 'odk_c6_gateway', app_bin: 'odk_c6_gateway.bin',
  }
  const flash = {
    flash_files: Object.fromEntries(binaries.map(([file, address]) => [address, file])),
    extra_esptool_args: { chip: target },
  }
  for (const [path] of binaries) {
    mkdirSync(dirname(join(build, path)), { recursive: true })
    writeFileSync(join(build, path), image(path))
  }
  adjust({ build, description, flash })
  writeFileSync(join(build, 'project_description.json'), JSON.stringify(description))
  writeFileSync(join(build, 'flasher_args.json'), JSON.stringify(flash))
  const result = spawnSync(process.execPath, [bundle, build, output], { encoding: 'utf8' })
  assert.ifError(result.error)
  return { result, output }
}

test('the NanoC6 bundle records the exact SDK and flash layout', t => {
  const { result, output } = packageBuild(t, 'esp32c6', 'v6.1.1')
  assert.equal(result.status, 0, result.stderr)
  const plan = JSON.parse(readFileSync(join(output, 'firmware.json'), 'utf8'))
  assert.equal(plan.toolchain, 'ESP-IDF v6.1.1')
  assert.equal(plan.sourceRevision, 'test-build')
  assert.deepEqual(plan.files, binaries.map(([path, address]) => {
    const name = basename(path)
    assert.deepEqual(readFileSync(join(output, name)), image(path))
    return { name, address, sha256: createHash('sha256').update(image(path)).digest('hex') }
  }))
})

for (const [problem, adjust] of [
  ['wrong project', ({ description }) => { description.project_name = 'different' }],
  ['stale application', ({ description }) => { description.app_bin = 'old.bin' }],
  ['missing project version', ({ description }) => { description.project_version = ' ' }],
  ['a binary from another revision', ({ description }) => { description.project_version = 'new-build' }],
  ['a binary without an application descriptor', ({ build }) => { writeFileSync(join(build, binaries[2][0]), 'wrong') }],
  ['wrong flash target', ({ flash }) => { flash.extra_esptool_args.chip = 'esp32p4' }],
  ['different flash layout', ({ flash }) => { flash.flash_files['0x8000'] = 'old/partition-table.bin' }],
  ['extra partition', ({ flash }) => { flash.flash_files['0x9000'] = 'nvs.bin' }],
  ['missing binary', ({ build }) => { rmSync(join(build, binaries[2][0])) }],
  ['empty binary', ({ build }) => { writeFileSync(join(build, binaries[2][0]), '') }],
]) {
  test(`rejects ${problem} before creating a bundle`, t => {
    const { result, output } = packageBuild(t, 'esp32c6', 'v6.1.1', adjust)
    assert.notEqual(result.status, 0)
    assert.equal(existsSync(output), false)
  })
}

for (const [target, revision] of [['esp32p4', 'v6.1.1'], ['esp32c6', 'v5.5.4'], ['esp32c6', 'v6.1.1-dirty']]) {
  test(`rejects ${target} ${revision} before writing any files`, t => {
    const { result, output } = packageBuild(t, target, revision)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Expected ESP32-C6 build with ESP-IDF v6\.1\.1/)
    assert.equal(existsSync(output), false)
  })
}
