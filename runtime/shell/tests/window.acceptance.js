'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createUserAppVerifier } = require('../src/user-app-verifier')

const binaryPath = path.resolve(__dirname, '../bin', process.platform === 'win32' ? 'odk-shell.exe' : 'odk-shell')
test('native window paints System and Pixel with an isolated service', { timeout: 90000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'odk-window-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const captures = []
  for (const theme of ['system', 'pixel']) {
    const output = path.join(dir, theme + '.png')
    const { stdout, stderr } = await promisify(execFile)(binaryPath, ['--smoke', '--screenshot=' + output], {
      env: { ...process.env, ODK_THEME: theme }, timeout: 40000,
    })
    assert.equal(stdout.trim(), 'ODK_SHELL_SMOKE_OK')
    assert.doesNotMatch(stderr, /mygo:.*(writes a signal|read outside)|panic:/i)
    const bytes = await readFile(output)
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG')
    assert.ok(bytes.length > 12000)
    captures.push(bytes)
  }
  assert.ok(!captures[0].equals(captures[1]))
})

test('a package renders in a sandboxed document with a private origin and fixture-only reads', async t => {
  const verifier = createUserAppVerifier({ binaryPath })
  t.after(() => verifier.close())
  const result = await verifier.verify({ html: '<body><p>测试文本</p></body>' }, {
    preview: {
      width: 320, height: 480, theme: 'pixel',
      readings: { 'desk.example': { ok: true, reading: { state: 'live', value: 3 } } },
      script: `(async () => {
        async function loaded(font) {
          const faces = await document.fonts.load(font)
          return faces.length === 1 && faces[0].status === 'loaded'
        }
        const data = await odkPackageData.read('desk.example')
        return {
          origin: self.origin, theme: document.documentElement.dataset.theme, api: typeof window.odkPlatform,
          zpixLoaded: await loaded('16px Zpix'), undeclaredLoaded: await loaded('16px OdkUndeclaredFace'),
          width: innerWidth, height: innerHeight, value: data.reading.value,
        }
      })()`,
    },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(result.preview, {
    origin: 'null', theme: 'pixel', api: 'undefined', zpixLoaded: true, undeclaredLoaded: false, width: 320, height: 480, value: 3,
  })
  assert.deepEqual(result.reads, { populated: 1, unavailable: 0 })
})
