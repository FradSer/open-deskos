'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')

test('only Windows x64 needs the optional reader', async () => {
  const { nativeBuild } = await import('../scripts/build-native.mjs')
  for (const platform of ['darwin', 'linux', 'android']) assert.equal(nativeBuild(platform, 'x64'), null)
  assert.equal(nativeBuild('win32', 'arm64'), null)
})
test('builds and loads the reader in the service Node process without a command shell', async () => {
  const { nativeBuild } = await import('../scripts/build-native.mjs')
  const [build, check] = nativeBuild('win32', 'x64')
  assert.match(build[0], /[\\/]node-gyp[\\/]bin[\\/]node-gyp\.js$/)
  assert.equal(build[1], 'rebuild')
  assert.match(build[2], /^--directory=.*[\\/]native[\\/]odk-process$/)
  assert.deepEqual(build.slice(3), ['--arch=x64'])
  assert.equal(check[0], '-e')
  assert.match(check[1], /listProcesses\(\)/)
  assert.match(check[2], /[\\/]Release[\\/]odk_process\.node$/)
})
