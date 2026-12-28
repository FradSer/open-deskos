'use strict'
const { readdirSync } = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const root = path.resolve(__dirname, '..')

function concurrencyFor(platform = process.platform, arch = process.arch, env = process.env) {
  const fallback = platform === 'linux' && arch === 'arm64' ? 4 : 8
  const override = Number(env.ODK_TEST_FAST_CONCURRENCY)
  return { fast: Number.isInteger(override) && override > 0 ? override : fallback, acceptance: 1 }
}

// Only the acceptance tier opens native windows.
function plan(tier, dir = path.join(root, 'tests')) {
  const concurrency = concurrencyFor()
  if (!Object.hasOwn(concurrency, tier)) throw new Error('Unknown test tier ' + tier)
  const suffix = tier === 'fast' ? '.test.js' : '.acceptance.js'
  const files = readdirSync(dir).filter(name => name.endsWith(suffix)).sort().map(name => path.join('tests', name))
  if (!files.length) throw new Error('Empty test tier ' + tier)
  return { tier, concurrency: concurrency[tier], files }
}
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
if (require.main === module) {
  const selection = plan(process.argv[2])
  if (process.argv.includes('--list')) console.log(selection.files.join('\n'))
  else {
    if (selection.tier === 'fast') run('go', ['test', './...'])
    else {
      run(process.execPath, ['scripts/build-shell.mjs'])
      run('go', ['test', '-count=1', './cmd/odk-shell', '-args', '--test-document'])
    }
    run(process.execPath, ['--test', '--test-concurrency=' + selection.concurrency, ...selection.files])
  }
}
module.exports = { plan, concurrencyFor }
