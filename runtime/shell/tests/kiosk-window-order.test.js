const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const RUNTIME = path.resolve(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8')

// The launcher that runs the panel must not take the taskbar away: this host runs
// other applications, and hiding the shell would make them unreachable.
test('the panel launcher leaves the host shell alone', () => {
  const launcher = read(RUNTIME, 'scripts/windows-kiosk.ps1')

  assert.doesNotMatch(launcher, /Shell_TrayWnd/, 'the launcher must not hide or touch the taskbar')
  assert.doesNotMatch(launcher, /ShowWindow/, 'the launcher must not show or hide shell windows')
  assert.match(launcher, /RestartDelaySeconds/, 'the panel restarts after the shell exits')
})
