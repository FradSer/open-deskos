'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { scripts } = require('../package.json')

// This check also runs in a release without the repository workflows.
test('the native matrix runs geometry and then graphical acceptance on success', () => {
  assert.deepEqual(scripts['test:matrix'].split(/\s*&&\s*/), ['pnpm run geometry', 'pnpm run test:acceptance'])
  assert.match(scripts.geometry, /^go test\b/)
  assert.match(scripts['test:acceptance'], /\bacceptance\b/)
})
