'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

test('the desktop executable is built from a pinned native UI module', () => {
  assert.match(read('go.mod'), /github\.com\/egoist\/mygo v\d+\./)
  assert.match(read('cmd/odk-shell/main.go'), /mygo\.NewWindow\(/)
  assert.match(read('cmd/odk-shell/main.go'), /ui\.View\(/)
  assert.match(require('../package.json').scripts.build, /build-shell/)
})

test('the native runtime has one entry point and needs no JS desktop framework', () => {
  const pkg = require('../package.json')
  assert.equal(pkg.main, undefined)
  assert.equal(fs.existsSync(path.join(root, 'src/preload.js')), false)
  assert.equal(fs.existsSync(path.join(root, 'src/main.js')), false)
  assert.match(read('src/service-bridge.js'), /stdin/)
  assert.deepEqual(Object.keys(pkg.dependencies), ['mqtt'])
  assert.deepEqual(Object.keys(pkg.devDependencies), ['@bible-strong/avatar-core'])
  assert.equal(fs.existsSync(path.join(root, 'src/renderer/index.html')), false)
  for (const launcher of ['run.sh', 'run.ps1']) assert.match(read(launcher), /odk-shell/)
})
