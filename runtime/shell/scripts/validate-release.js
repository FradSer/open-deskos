#!/usr/bin/env node
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { validateRuntimeComposition } = require('./lib/runtime-release')

function main(args = process.argv.slice(2), { platform = process.platform, validate = validateRuntimeComposition,
  run = spawnSync, stderr = process.stderr } = {}) {
  const [releasePath] = args
  if (!releasePath || args.length !== 1) { stderr.write('release path is required\n'); return 1 }
  const root = path.resolve(releasePath)
  const result = validate(root)
  if (!result.ok) {
    stderr.write(`Open DeskOS release validation failed: ${result.reason}\n`)
    return 1
  }
  if (platform === 'win32') {
    const checked = run(process.execPath, [path.join(root, 'integrations', 'personal-agent', 'src', 'display-client.mjs'), '--check-capture'],
      { cwd: root, stdio: 'inherit', windowsHide: true, timeout: 10000 })
    if (checked.status !== 0) { stderr.write('Open DeskOS release validation failed: Personal Agent capture dependencies are unavailable\n'); return 1 }
  }
  return 0
}

if (require.main === module) process.exitCode = main()
module.exports = { main }
