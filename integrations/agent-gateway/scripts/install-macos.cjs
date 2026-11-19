#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { ensureStateDirectory } = require('../src/config-protection.cjs')

const escapeXml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"

async function install() {
  if (process.platform !== 'darwin' || process.argv.slice(2).join(' ') !== '--install') throw Error('Use --install on the authorized Mac')
  const home = os.homedir(), source = path.resolve(__dirname, '..')
  const base = ensureStateDirectory(path.join(home, '.local', 'share', 'odk', 'agent-gateway'))
  const state = ensureStateDirectory(path.join(home, '.local', 'state', 'odk', 'agent-gateway'))
  const releases = ensureStateDirectory(path.join(base, 'releases'))
  const files = ['package.json', 'pnpm-lock.yaml', ...fs.readdirSync(path.join(source, 'src')).sort().map(name => 'src/' + name)]
  const hash = createHash('sha256')
  for (const name of files) hash.update(name).update(fs.readFileSync(path.join(source, name)))
  const digest = hash.digest('hex'), release = path.join(releases, digest), current = path.join(base, 'current')
  let retainedPrevious
  try { const previous = JSON.parse(fs.readFileSync(path.join(base, 'previous.json'), 'utf8')); if (/^[a-f0-9]{64}$/.test(previous.digest) && fs.existsSync(path.join(releases, previous.digest))) retainedPrevious = path.join(releases, previous.digest) } catch {}
  let previous
  if (fs.existsSync(current)) {
    if (!fs.lstatSync(current).isSymbolicLink()) throw Error('Gateway current path is not an owned release link')
    previous = fs.realpathSync(current)
    if (path.dirname(previous) !== releases || !/^[a-f0-9]{64}$/.test(path.basename(previous))) throw Error('Invalid previous gateway release')
    if (previous !== release) retainedPrevious = previous
  }
  const permissions = (directory, writable) => {
    if (writable) fs.chmodSync(directory, 0o700)
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) permissions(file, writable)
      else if (entry.isFile() && !writable) fs.chmodSync(file, fs.statSync(file).mode & 0o111 ? 0o555 : 0o444)
    }
    if (!writable) fs.chmodSync(directory, 0o555)
  }
  if (!fs.existsSync(release)) {
    const modules = path.join(source, 'node_modules')
    if (!fs.existsSync(path.join(modules, '@anthropic-ai', 'claude-agent-sdk'))) throw Error('Install the pinned gateway dependencies first')
    const validateLinks = directory => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name)
        if (entry.isSymbolicLink()) { const target = path.resolve(path.dirname(file), fs.readlinkSync(file)); if (!target.startsWith(modules + path.sep)) throw Error('Gateway dependency link leaves its package') }
        else if (entry.isDirectory()) validateLinks(file)
      }
    }
    validateLinks(modules)
    const staged = path.join(releases, '.stage-' + randomUUID())
    fs.mkdirSync(staged, { mode: 0o700 })
    try {
      for (const name of files) { fs.mkdirSync(path.dirname(path.join(staged, name)), { recursive: true, mode: 0o700 }); fs.copyFileSync(path.join(source, name), path.join(staged, name)) }
      fs.cpSync(modules, path.join(staged, 'node_modules'), { recursive: true, verbatimSymlinks: true })
      fs.writeFileSync(path.join(staged, 'install-receipt.json'), JSON.stringify({ application: 'odk-agent-gateway', digest, installedAt: new Date().toISOString() }) + '\n', { mode: 0o600 })
      fs.renameSync(staged, release)
    } catch (error) { fs.rmSync(staged, { recursive: true, force: true }); throw error }
  }
  permissions(release, false)
  const temporary = path.join(base, '.current-' + randomUUID())
  fs.symlinkSync(release, temporary); fs.renameSync(temporary, current)
  const bin = path.join(home, '.local', 'bin'), helper = path.join(bin, 'odk-agent-gateway')
  fs.mkdirSync(bin, { recursive: true })
  if (fs.existsSync(helper) && !fs.readFileSync(helper, 'utf8').includes('# Open DeskOS agent gateway')) throw Error('Refusing to replace an unrelated executable')
  fs.writeFileSync(helper, '#!/bin/sh\n# Open DeskOS agent gateway\nexec ' + quote(process.execPath) + ' ' + quote(path.join(current, 'src', 'cli.cjs')) + ' "$@"\n', { mode: 0o700 })
  // Keep the existing read-only SSH collector binding, including its forced-command validation.
  const collector = path.join(home, '.local', 'share', 'open-deskos', 'pi-monitor', 'scripts', 'pi-sessions-snapshot.js')
  if (fs.existsSync(collector)) {
    const original = fs.readFileSync(collector, 'utf8')
    if (!original.includes('parseCollectorRequest') && !original.includes('# Open DeskOS agent gateway')) throw Error('Refusing to replace an unrelated collector')
    fs.writeFileSync(collector, '#!/usr/bin/env node\n// # Open DeskOS agent gateway\nconst {main,parseCollectorRequest}=require(' + JSON.stringify(path.join(current, 'src', 'snapshot-cli.cjs')) + ');\nif(require.main===module)main({collector:__filename}).then(value=>process.stdout.write(JSON.stringify(value)+"\\n")).catch(()=>{process.stderr.write("Agent gateway collection failed\\n");process.exitCode=1});\nmodule.exports={parseCollectorRequest};\n', { mode: 0o700 })
  }
  const label = 'com.odk.agent-gateway', agents = path.join(home, 'Library', 'LaunchAgents'), plist = path.join(agents, label + '.plist')
  fs.mkdirSync(agents, { recursive: true })
  if (fs.existsSync(plist) && !fs.readFileSync(plist, 'utf8').includes('<string>' + label + '</string>')) throw Error('Refusing to replace an unrelated service')
  const environment = { HOME: home, PATH: path.dirname(process.execPath) + ':' + path.join(home, '.local', 'bin') + ':/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    ...Object.fromEntries(['SSH_AUTH_SOCK', 'PI_CODING_AGENT_DIR', 'PI_AGENT_DIR', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'].filter(name => process.env[name]).map(name => [name, process.env[name]])) }
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>' +
    '<key>Label</key><string>' + label + '</string><key>ProgramArguments</key><array><string>' + escapeXml(process.execPath) + '</string><string>' + escapeXml(path.join(current, 'src', 'daemon.cjs')) + '</string></array>' +
    '<key>EnvironmentVariables</key><dict>' + Object.entries(environment).map(([key, value]) => '<key>' + key + '</key><string>' + escapeXml(value) + '</string>').join('') + '</dict>' +
    '<key>WorkingDirectory</key><string>' + escapeXml(home) + '</string><key>RunAtLoad</key><true/><key>KeepAlive</key><true/>' +
    '<key>StandardOutPath</key><string>' + escapeXml(path.join(state, 'service.stdout.log')) + '</string><key>StandardErrorPath</key><string>' + escapeXml(path.join(state, 'service.stderr.log')) + '</string></dict></plist>\n'
  fs.writeFileSync(plist, xml, { mode: 0o600 })
  const domain = 'gui/' + process.getuid()
  const loaded = spawnSync('/bin/launchctl', ['print', domain + '/' + label], { stdio: 'ignore' }).status === 0
  // Keep the registered job during updates. An immediate bootstrap after bootout races launchd's removal.
  const action = loaded ? ['kill', 'SIGTERM', domain + '/' + label] : ['bootstrap', domain, plist]
  const activation = spawnSync('/bin/launchctl', action, { encoding: 'utf8' })
  if (activation.status !== 0) throw Error('Gateway service activation failed: ' + String(activation.stderr).trim())
  const { gatewayRequest } = require('../src/client.cjs')
  const deadline = Date.now() + 30000
  let verified = false
  while (Date.now() < deadline) {
    try { const health = await gatewayRequest({ command: 'health' }, { stateDirectory: state, timeoutMs: 1000 }); if (health.ok && health.releaseDigest === digest) { verified = true; break } } catch {}
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (!verified) {
    if (retainedPrevious && retainedPrevious !== release) {
      const restore = path.join(base, '.restore-' + randomUUID())
      fs.symlinkSync(retainedPrevious, restore); fs.renameSync(restore, current)
      spawnSync('/bin/launchctl', ['kill', 'SIGTERM', domain + '/' + label], { stdio: 'ignore' })
    }
    throw Error('Gateway readiness failed; the previous release was selected when available')
  }
  fs.writeFileSync(path.join(base, 'previous.json'), JSON.stringify({ digest: retainedPrevious && path.basename(retainedPrevious) !== digest ? path.basename(retainedPrevious) : null }) + '\n', { mode: 0o600 })
  // Delete only earlier bundles carrying this installer's own receipt.
  const keep = new Set([release, retainedPrevious].filter(Boolean))
  for (const entry of fs.readdirSync(releases, { withFileTypes: true })) {
    const directory = path.join(releases, entry.name)
    if (!entry.isDirectory() || keep.has(directory) || !/^[a-f0-9]{64}$/.test(entry.name)) continue
    try { const receipt = JSON.parse(fs.readFileSync(path.join(directory, 'install-receipt.json'), 'utf8')); if (receipt.application === 'odk-agent-gateway' && receipt.digest === entry.name) { permissions(directory, true); fs.rmSync(directory, { recursive: true }) } } catch {}
  }
  process.stdout.write(JSON.stringify({ installed: true, digest, helper, service: label, agentConfigurationChanged: false }) + '\n')
}

if (require.main === module) install().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1 })
module.exports = { install }
