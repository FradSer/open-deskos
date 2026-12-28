const test = require('node:test')
const assert = require('node:assert/strict')
const { fixtureRejection } = require('./helpers/hydra-wire-lifecycle')
const { promisify } = require('node:util')
const execute = promisify(require('node:child_process').execFile)
const marker = /Controlled fixture rejection/

test('a normal child failure can establish its deliberate rejection', async () => {
  await assert.rejects(execute(process.execPath, ['-e', "console.error('Controlled fixture rejection');process.exit(1)"]),
    error => fixtureRejection(error, marker))
})

test('a killed child cannot establish deliberate rejection from matching stderr', async () => {
  const operation = execute(process.execPath, ['-e', "console.error('Controlled fixture rejection');setInterval(()=>{},1000)"])
  operation.child.stderr.once('data', () => operation.child.kill('SIGKILL'))
  await assert.rejects(operation, error => {
    assert.equal(error.signal, 'SIGKILL')
    assert.equal(fixtureRejection(error, marker), false)
    return true
  })
})

test('a wrong message or process outcome cannot establish rejection', () => {
  const ordinary = { code: 1, signal: null, killed: false, stderr: 'Controlled fixture rejection' }
  assert.equal(fixtureRejection(ordinary, /Other boundary/), false)
  for (const change of [{ code: 0 }, { code: 'ABORT_ERR' }, { killed: true }, { signal: 'SIGTERM' }]) {
    assert.equal(fixtureRejection({ ...ordinary, ...change }, marker), false)
  }
})
