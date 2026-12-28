'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { posixOnlyReason } = require('./not-ported')
const { pluginCli } = require('./helpers/plugin-cli')

test('the native verifier accepts valid CLI revisions and rejects broken updates', {
  skip: posixOnlyReason('unix-socket'),
}, async t => {
  const { createUserAppVerifier } = require('../src/user-app-verifier')
  const binaryPath = process.env.ODK_SHELL_BINARY || path.resolve(__dirname, '..', 'bin',
    process.platform === 'win32' ? 'odk-shell.exe' : 'odk-shell')
  await fs.access(binaryPath)
  const verifier = createUserAppVerifier({ binaryPath })
  t.after(() => verifier.close())
  const verdicts = []
  const f = await pluginCli(t, async bundle => {
    const result = await verifier.verify(bundle)
    verdicts.push(result.ok)
    return result
  })
  const first = JSON.parse((await f.command('add', f.folder)).stdout)
  assert.equal(first.ok, true)
  await f.draft('2')
  const second = JSON.parse((await f.command('update', 'notes')).stdout)
  assert.notEqual(second.app.revision, first.app.revision)
  const restored = JSON.parse((await f.command('rollback', 'notes')).stdout)
  assert.equal(restored.app.revision, first.app.revision)
  assert.equal((await f.store.getContent('notes')).html, '<p>1</p>')
  await fs.writeFile(path.join(f.folder, 'index.html'), '<body><p>Broken</p><script>throw new Error("fixture")</script></body>')
  await assert.rejects(f.command('add', f.folder), /verification-failed/)
  assert.equal((await f.store.list())[0].revision, first.app.revision)
  assert.deepEqual(verdicts, [true, true, true, false])
})
