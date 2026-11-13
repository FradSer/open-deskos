#!/usr/bin/env node
const fs = require('node:fs')
const { createBackup, verifyBackup, checkBackup, restoreBackup, pruneLegacyBackups } = require('./lib/deployment-backup')

async function main() {
  const [mode, flag, filename, destination] = process.argv.slice(2)
  if (!['create', 'verify', 'check', 'restore', 'prune-legacy'].includes(mode) || flag !== '--config' || !filename
    || (['restore', 'prune-legacy'].includes(mode) ? !destination : destination !== undefined) || process.argv.length > 6) throw Error('Invalid backup arguments')
  const config = JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''))
  const result = mode === 'create' ? await createBackup(config) : mode === 'verify' ? await verifyBackup(config)
    : mode === 'check' ? await checkBackup(config)
    : mode === 'prune-legacy' ? await pruneLegacyBackups(config, destination) : await restoreBackup(config, destination)
  console.log(JSON.stringify(result))
}
main().catch(error => { console.error(JSON.stringify({ ok: false, reason: error.message })); process.exitCode = 1 })
