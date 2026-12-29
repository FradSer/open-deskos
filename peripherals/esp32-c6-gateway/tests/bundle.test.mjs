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

function packageBuild(t, target, revision) {
  const build = mkdtempSync(join(tmpdir(), 'odk-c6-'))
  t.after(() => rmSync(build, { recursive: true, force: true }))
  const output = join(build, 'bundle')
  const description = { target, git_revision: revision, project_version: 'test-build' }
  writeFileSync(join(build, 'project_description.json'), JSON.stringify(description))
  for (const [path] of binaries) {
    mkdirSync(dirname(join(build, path)), { recursive: true })
    writeFileSync(join(build, path), path)
  }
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
    assert.equal(readFileSync(join(output, name), 'utf8'), path)
    return { name, address, sha256: createHash('sha256').update(path).digest('hex') }
  }))
})

for (const [target, revision] of [['esp32p4', 'v6.1.1'], ['esp32c6', 'v5.5.4'], ['esp32c6', 'v6.1.1-dirty']]) {
  test(`rejects ${target} ${revision} before writing any files`, t => {
    const { result, output } = packageBuild(t, target, revision)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Expected ESP32-C6 build with ESP-IDF v6\.1\.1/)
    assert.equal(existsSync(output), false)
  })
}
