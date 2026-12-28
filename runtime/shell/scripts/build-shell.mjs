#!/usr/bin/env node
// Build on the development host. Release launchers only start a prebuilt Shell.
import { mkdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const { values } = parseArgs({ options: { 'output-dir': { type: 'string' } } })
const output = values['output-dir'] ? path.resolve(values['output-dir']) : path.join(root, 'bin')
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const platform = process.env.GOOS || (process.platform === 'win32' ? 'windows' : process.platform)
const binary = path.join(output, platform === 'windows' ? 'odk-shell.exe' : 'odk-shell')
const flags = (platform === 'windows' ? '-H windowsgui ' : '') + '-X main.version=' + version
mkdirSync(path.dirname(binary), { recursive: true })
const result = spawnSync('go', ['build', '-trimpath', '-mod=readonly', '-buildvcs=false',
  '-ldflags', flags, '-o', binary, './cmd/odk-shell'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0' },
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
