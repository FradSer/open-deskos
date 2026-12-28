#!/usr/bin/env node
// Only the optional Windows service reader needs a C++ toolchain.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = path.join(root, 'native', 'odk-process')
export function nativeBuild(platform = process.platform, arch = process.arch) {
  if (platform !== 'win32' || arch !== 'x64') return null
  return [
    [path.join(root, 'node_modules/node-gyp/bin/node-gyp.js'), 'rebuild', '--directory=' + dir, '--arch=' + arch],
    ['-e', "const r = require(process.argv[1]); if (!Array.isArray(r.listProcesses())) process.exit(1)",
      path.join(dir, 'build/Release/odk_process.node')],
  ]
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const steps = nativeBuild()
  if (!steps) console.log('Optional process reader requires Windows x64.')
  for (const args of steps ?? []) {
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true })
    if (result.status !== 0) {
      console.error('Windows process reader build or load failed. Session directories may be unavailable.')
      process.exitCode = 1
      break
    }
  }
}
