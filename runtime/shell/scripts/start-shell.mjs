#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const windows = process.platform === 'win32'
const switches = new Map(Object.entries({ '--smoke': '-Smoke', '--kiosk': '-Kiosk', '--version': '-Version' }))
const args = process.argv.slice(2).map(arg => windows ? switches.get(arg) ?? arg : arg)
const launch = windows
  ? ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(cwd, 'run.ps1')]
  : [path.join(cwd, 'run.sh')]
const result = spawnSync(launch[0], launch.slice(1).concat(args), { cwd, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
