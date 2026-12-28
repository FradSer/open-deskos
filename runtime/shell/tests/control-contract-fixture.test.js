const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { integrationURL } = require('./helpers/repo-root')
const { shellLayout } = require('../src/shell-layout')

test('desk and Console package ship one byte-identical v2 control contract', async t => {
  const desk = fs.readFileSync(path.join(__dirname, 'fixtures/control-v2.json'))
  const { nativeAcceptancePaths, nativePackageOverride } = await import(integrationURL('personal-agent/tests/helpers/native-acceptance-paths.mjs'))
  const explicit = nativePackageOverride()
  if (!explicit && shellLayout(path.join(__dirname, '..')) !== 'checkout') {
    return t.skip('Release comparison requires an explicit Console package')
  }
  const consoleFixture = path.join(explicit ?? nativeAcceptancePaths().packageDir, 'fixtures/control-v2.json')
  if (!explicit && !fs.existsSync(consoleFixture)) return t.skip('sibling pi-packages checkout is not present')
  assert.deepEqual(fs.readFileSync(consoleFixture), desk)
})

test('the shared control fixture proof signs its canonical ODK transcript', () => {
  const { createHmac } = require('node:crypto')
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/control-v2.json'), 'utf8'))
  assert.match(fixture.handshake.transcript, /^odk-control-v2\n/)
  const proof = createHmac('sha256', fixture.handshake.credential).update(fixture.handshake.transcript).digest('hex')
  assert.equal(fixture.handshake.proof.proof, proof)
})
