'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const inside = (root, file) => file === root || file.startsWith(root + path.sep)
const STORAGE_KEYS = new Set(['XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'OPENCODE_DB'])

function validStateEnvironment(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([key, relative]) => STORAGE_KEYS.has(key)
      && typeof relative === 'string' && /^[a-zA-Z0-9._/-]{1,128}$/.test(relative)
      && relative.split('/').every(part => part && part !== '.' && part !== '..'))
}

function canonicalPath(file) {
  const suffix = []
  let current = path.resolve(file)
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) throw Error('Invalid gateway state path')
    suffix.unshift(path.basename(current)); current = parent
  }
  return path.join(fs.realpathSync(current), ...suffix)
}

function protectedAgentRoots({ home = os.homedir(), env = process.env, readOnlyPaths=[] } = {}) {
  return [...new Set([path.join(home, '.pi'), path.join(home, '.codex'), path.join(home, '.claude'),
    path.join(home,'.qwen'),path.join(home,'.opencode'),path.join(env.XDG_CONFIG_HOME||path.join(home,'.config'),'opencode'),
    env.PI_CODING_AGENT_DIR, env.PI_AGENT_DIR, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR,...readOnlyPaths].filter(Boolean).map(canonicalPath))]
}

function ensureStateDirectory(directory, options = {}) {
  const selected = canonicalPath(directory)
  if (protectedAgentRoots(options).some(root => inside(root, selected))) throw Error('Gateway state cannot be written in an agent root')
  fs.mkdirSync(selected, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(selected)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077 || process.getuid && stat.uid !== process.getuid()) throw Error('Gateway state requires a private owner directory')
  return selected
}

function protectNativeCommand(command, args, { home = os.homedir(), cwd = home, env = process.env, stateDirectory, readOnlyPaths=[] } = {}) {
  if (process.platform !== 'darwin') throw Error('Native agent configuration protection requires macOS')
  const root = file => canonicalPath(file)
  const q = value => JSON.stringify(value)
  const directoryRule = (directory, allowed = []) => {
    const resolved = root(directory)
    const exceptions = allowed.map(name => `(require-not (subpath ${q(path.join(resolved, name))}))`)
    return `(deny file-write* (require-all (subpath ${q(resolved)}) ${exceptions.join(' ')}))`
  }
  const piState = ['sessions', 'subagent-sessions', 'directory-sessions', 'tasks', 'history.jsonl', 'trust.json.lock', 'settings.json.lock', 'models.json.lock', 'auth.json.lock']
  const codexState = ['sessions', 'archived_sessions', 'log', 'tmp', '.tmp', 'ipc', 'app-server-control', 'app-server-daemon', 'history.jsonl', 'installation_id', '.app-server-state-reconciled-v1',
    'thread-writer-locks', 'thread_history_1.sqlite', 'thread_history_1.sqlite-wal', 'thread_history_1.sqlite-shm', 'session_index.jsonl', 'session_index.jsonl.lock', 'project-metadata-locks']
  const claudeState = ['sessions', 'projects', 'debug', 'cache', 'tasks', 'jobs', 'daemon', 'history.jsonl', 'stats-cache.json', 'shell-snapshots']
  const rules = [directoryRule(path.join(home, '.pi'), piState.map(name => 'agent/' + name)),
    directoryRule(path.join(home, '.agents')),
    directoryRule(path.join(home,'.opencode')),
    directoryRule(path.join(env.XDG_CONFIG_HOME||path.join(home,'.config'),'opencode')),
    directoryRule(path.join(home,'.qwen'),['tmp','debug','sessions','installation_id']),
    directoryRule(env.PI_CODING_AGENT_DIR || env.PI_AGENT_DIR || path.join(home, '.pi', 'agent'), piState),
    directoryRule(env.CODEX_HOME || path.join(home, '.codex'), codexState),
    directoryRule(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), claudeState),
    `(deny file-write* (literal ${q(root(path.join(home, '.claude.json')))}))`]
  for(const file of readOnlyPaths)rules.push(directoryRule(file))
  if (stateDirectory) rules.push(directoryRule(stateDirectory, ['native']))
  // Project-level agent configuration has the same immutable boundary.
  if (root(cwd) !== root(home)) {
    for (const name of ['.pi', '.codex', '.claude','.opencode','.qwen']) rules.push(directoryRule(path.join(cwd, name)))
    for (const name of ['AGENTS.md', 'CLAUDE.md', '.claude.json','QWEN.md','opencode.json','opencode.jsonc']) rules.push(`(deny file-write* (literal ${q(root(path.join(cwd, name)))}))`)
  }
  return { command: '/usr/bin/sandbox-exec', args: ['-p', '(version 1)(allow default)' + rules.join(''), command, ...args] }
}

module.exports = { protectNativeCommand, ensureStateDirectory, protectedAgentRoots, validStateEnvironment }
