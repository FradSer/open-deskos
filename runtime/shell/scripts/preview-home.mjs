import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = resolve(process.argv[2] ?? 'dist/previews')
const preview = spawnSync('go', ['test', '-count=1', '-run', '^TestNative(Home|Navigation|Catalog)$', './internal/desk'], {
  cwd: root, env: { ...process.env, ODK_PREVIEW_DIR: output }, stdio: 'inherit'
})
if (preview.error) throw preview.error
if (preview.status !== 0) process.exit(preview.status ?? 1)
console.log('MyGo fixture previews saved in', output)
