const fs = require('node:fs')
const path = require('node:path')

const RUNTIME_STATE_FILE = 'runtime-state.json'

function releaseId(releasePath) {
  return path.basename(fs.realpathSync(releasePath))
}

function resolveLink(linkPath) {
  if (!fs.existsSync(linkPath)) return null
  return fs.realpathSync(linkPath)
}

function currentRelease(runtime) {
  const current = resolveLink(runtime.activeLink)
  return current ? releaseId(current) : null
}

function ensureStateDir(runtime) {
  fs.mkdirSync(runtime.stateDir, { recursive: true })
}

function statePath(runtime) {
  return path.join(runtime.stateDir, RUNTIME_STATE_FILE)
}

function readRuntimeState(runtime) {
  const stateFile = statePath(runtime)
  if (!fs.existsSync(stateFile)) {
    return { active: currentRelease(runtime), rollback: null, lastUpdate: null }
  }
  return JSON.parse(fs.readFileSync(stateFile, 'utf8'))
}

function writeRuntimeState(runtime, state) {
  ensureStateDir(runtime)
  const target = statePath(runtime)
  const temporary = `${target}.tmp-${process.pid}`
  fs.writeFileSync(temporary, `${JSON.stringify(state)}\n`, 'utf8')
  fs.renameSync(temporary, target)
}

function replaceLink(linkPath, target) {
  const temporary = `${linkPath}.tmp-${process.pid}`
  fs.rmSync(temporary, { force: true })
  fs.symlinkSync(target, temporary)
  fs.renameSync(temporary, linkPath)
}

function validateMetadata(releasePath) {
  const metadataPath = path.join(releasePath, 'release.json')
  if (!fs.existsSync(metadataPath)) return { ok: false, reason: 'release metadata is missing' }
  try {
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
    if (metadata.schemaVersion !== 1 || typeof metadata.id !== 'string' || !metadata.id) {
      return { ok: false, reason: 'release metadata is invalid' }
    }
    if (metadata.id !== path.basename(releasePath)) return { ok: false, reason: 'release metadata id does not match directory' }
  } catch {
    return { ok: false, reason: 'release metadata is invalid' }
  }
  if (!fs.existsSync(path.join(releasePath, 'package.json'))) return { ok: false, reason: 'release package metadata is missing' }
  return { ok: true }
}

function preflightRelease(releasePath, { run }) {
  const metadata = validateMetadata(releasePath)
  if (!metadata.ok) return metadata
  const validation = run(releasePath)
  if (validation.status !== 0) return { ok: false, reason: 'release preflight failed' }
  return { ok: true }
}

function activateRelease({ runtime, candidatePath, preflight, restart, verify, backup = () => ({ ok: true }) }) {
  ensureStateDir(runtime)
  const activePath = resolveLink(runtime.activeLink)
  const active = activePath ? releaseId(activePath) : null
  const preflightResult = preflight(candidatePath)
  if (!preflightResult.ok) {
    writeRuntimeState(runtime, {
      active,
      rollback: resolveLink(runtime.rollbackLink) ? releaseId(resolveLink(runtime.rollbackLink)) : null,
      lastUpdate: { ok: false, release: releaseId(candidatePath), reason: preflightResult.reason },
    })
    return { ok: false, active, reason: preflightResult.reason }
  }

  const backupResult = backup(activePath)
  if (!backupResult.ok) {
    const reason = backupResult.reason || 'deployment backup failed'
    writeRuntimeState(runtime, { active, rollback: resolveLink(runtime.rollbackLink) ? releaseId(resolveLink(runtime.rollbackLink)) : null,
      lastUpdate: { ok: false, release: releaseId(candidatePath), reason } })
    return { ok: false, active, reason }
  }

  if (activePath) replaceLink(runtime.rollbackLink, activePath)
  replaceLink(runtime.activeLink, candidatePath)
  const candidate = releaseId(candidatePath)
  const restarted = restart(candidate)
  const verified = restarted?.ok === false
    ? { ok: false, reason: restarted.reason || 'kiosk restart failed' }
    : verify(candidate)
  if (verified.ok) {
    writeRuntimeState(runtime, {
      active: candidate,
      rollback: active,
      lastUpdate: { ok: true, release: candidate, reason: null },
    })
    return { ok: true, active: candidate, pruned: [], plannedGc: planRetainedReleases(runtime, [candidatePath, resolveLink(runtime.rollbackLink)]) }
  }

  if (activePath) {
    replaceLink(runtime.activeLink, activePath)
    restart(active)
  }
  writeRuntimeState(runtime, {
    active,
    rollback: active,
    lastUpdate: { ok: false, release: candidate, reason: verified.reason || 'post-activation verification failed' },
  })
  return { ok: false, active, reason: verified.reason || 'post-activation verification failed' }
}

// Activation cannot infer that every release outside its two pointers is unreachable.
// Return a read-only plan. Reclamation has no execution path in this phase.
function planRetainedReleases(runtime, keepPaths = []) {
  const blocked = { dryRun: true, executionAvailable: false, decision: 'blocked', protected: [], candidates: [], reasons: ['inventory_unavailable'] }
  try {
    const { collectReleaseInventory } = require('./release-inventory')
    const { planRelease } = require('./release-plan')
    const inventory = collectReleaseInventory({ root: runtime.root })
    for (const releasePath of keepPaths) if (releasePath) inventory.protections.push({ path: releasePath, reason: 'activation_retained' })
    return { dryRun: true, executionAvailable: false, ...planRelease({ inventory }).gc }
  } catch { return blocked }
}

function migrationMarker(runtime, user, migrationId) {
  return path.join(runtime.stateDir, 'migrations', user, `${migrationId}.done`)
}

function validateRendererScripts(releasePath) {
  const renderer = path.join(releasePath, 'src', 'renderer')
  const index = path.join(renderer, 'index.html')
  if (!fs.existsSync(index)) return { ok: false, reason: 'renderer index is missing' }
  const root = `${fs.realpathSync(releasePath)}${path.sep}`
  const html = fs.readFileSync(index, 'utf8')
  for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    const script = path.resolve(renderer, match[1])
    if (!fs.existsSync(script) || !fs.realpathSync(script).startsWith(root) || !fs.statSync(script).isFile()) {
      return { ok: false, reason: 'renderer script is missing or outside the candidate release' }
    }
  }
  return { ok: true }
}

function validateReleasePrivacy(releasePath) {
  const directories = [releasePath]
  while (directories.length) {
    const directory = directories.pop()
    let entries
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
    } catch {
      return { ok: false, reason: 'candidate release privacy could not be verified' }
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules') continue
      if (entry.name.startsWith('.env') || entry.name.endsWith('.env') || entry.name === 'auth.json' || entry.name === '.pi') {
        return { ok: false, reason: 'private configuration is present in the candidate release' }
      }
      if (entry.isDirectory()) directories.push(path.join(directory, entry.name))
    }
  }
  return { ok: true }
}

function validateRuntimeComposition(releasePath) {
  const privacy = validateReleasePrivacy(releasePath)
  if (!privacy.ok) return privacy

  const registryPath = path.join(releasePath, 'src', 'renderer', 'core', 'registry.js')
  const composerPath = path.join(releasePath, 'src', 'renderer', 'core', 'composer.js')
  if (!fs.existsSync(registryPath) || !fs.existsSync(composerPath)) {
    return { ok: false, reason: 'renderer composition contract is missing' }
  }
  const registrySource = fs.readFileSync(registryPath, 'utf8')
  if (!registrySource.includes('requires manifest schema version 1')) {
    return { ok: false, reason: 'renderer plugin manifest validation is missing' }
  }
  const pluginDirectory = path.join(releasePath, 'src', 'renderer', 'plugins')
  if (!fs.existsSync(pluginDirectory)) return { ok: false, reason: 'renderer plugin directory is missing' }
  const pluginSources = fs.readdirSync(pluginDirectory)
    .filter((name) => name.endsWith('.js'))
    .map((name) => fs.readFileSync(path.join(pluginDirectory, name), 'utf8'))
  if (pluginSources.length === 0) return { ok: false, reason: 'renderer plugins are missing' }
  for (const source of pluginSources) {
    // A plugin may declare more beside the schema version — the built-in tiles
    // state the smallest cell they read at — so the gate looks for a manifest that
    // *declares* the version, not for one whose only key happens to be the version.
    if (!/manifest:\s*\{\s*schemaVersion:\s*1\b/.test(source)) {
      return { ok: false, reason: 'renderer plugin manifest is missing or unsupported' }
    }
  }
  if (!pluginSources.some((source) => /id:\s*['"]odk\.page\./.test(source))
    || !pluginSources.some((source) => /id:\s*['"]odk\.tile\./.test(source))
    || !pluginSources.some((source) => /id:\s*['"]odk\.status\./.test(source))) {
    return { ok: false, reason: 'renderer plugin identities are incomplete' }
  }
  const renderer = validateRendererScripts(releasePath)
  if (!renderer.ok) return renderer
  return validateRequiredComponents(releasePath)
}

// The runtime's required components must be inside the artifact: the Personal Agent integration with its
// service unit, and the Hosted Pi control service that hosts the sessions a Console drives or a
// Spoken Turn starts. Installed production dependencies must resolve inside the release, the same way
// renderer and runtime dependencies already must.
function validateRequiredComponents(releasePath) {
  const integration = path.join(releasePath, 'integrations', 'personal-agent')
  const botEntry = path.join(integration, 'src', 'main.mjs')
  const botUnit = path.join(integration, 'systemd', 'odk-personal-agent.service')
  if (!fs.existsSync(path.join(integration, 'package.json')) || !fs.existsSync(botEntry) || !fs.existsSync(botUnit)) {
    return { ok: false, reason: 'required Personal Agent integration is missing' }
  }
  if (!fs.existsSync(path.join(integration, 'systemd', 'odk-pi-tasks.service'))) {
    return { ok: false, reason: 'required Hosted Pi control service is missing' }
  }
  const modules = path.join(integration, 'node_modules')
  const root = `${fs.realpathSync(releasePath)}${path.sep}`
  if (!fs.existsSync(modules) || !fs.realpathSync(modules).startsWith(root)) {
    return { ok: false, reason: 'required Personal Agent dependencies are missing or outside the candidate release' }
  }
  return { ok: true }
}

function migrateUser({ runtime, user, migrations, experimental = false }) {
  const completed = []
  for (const migration of migrations) {
    if (migration.experimental && !experimental) continue
    const marker = migrationMarker(runtime, user, migration.id)
    if (fs.existsSync(marker)) continue
    migration.run({ runtime, stateDir: runtime.stateDir, user })
    fs.mkdirSync(path.dirname(marker), { recursive: true })
    fs.writeFileSync(marker, 'done\n', 'utf8')
    completed.push(migration.id)
  }
  return completed
}

module.exports = {
  activateRelease,
  currentRelease,
  migrateUser,
  preflightRelease,
  readRuntimeState,
  validateRuntimeComposition,
}
