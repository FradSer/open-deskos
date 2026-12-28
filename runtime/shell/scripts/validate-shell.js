#!/usr/bin/env node
// Verify the prebuilt executable without opening a window or starting services.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { validateShellFiles } = require('./lib/runtime-release')

try {
  const root = fs.realpathSync(process.argv[2] || '.')
  const files = validateShellFiles(root)
  if (!files.ok) throw new Error(files.reason)

  const os = process.platform === 'win32' ? 'windows' : process.platform
  const arch = process.arch === 'x64' ? 'amd64' : process.arch
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (typeof version !== 'string' || !version) throw new Error('package version is missing')
  const binary = path.join(root, 'bin', os === 'windows' ? 'odk-shell.exe' : 'odk-shell')
  const result = spawnSync(binary, ['--version'], { cwd: root, encoding: 'utf8', timeout: 10000, windowsHide: true })
  const expected = 'odk-shell ' + version + ' ' + os + '/' + arch
  if (result.status !== 0 || result.stdout.trim() !== expected) throw new Error('expected ' + expected)
  console.log(expected)
} catch (error) {
  console.error('Native Shell validation failed: ' + error.message)
  process.exitCode = 1
}
