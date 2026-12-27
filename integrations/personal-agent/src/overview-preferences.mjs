/**
 * One owner-owned file controls which sources Overview must show and which
 * sources may never disclose their contents. Preferences select facts only;
 * every displayed value stays bound to a current local reading.
 */
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_OVERVIEW_PREFERENCES = Object.freeze({
  version: 1,
  mustShow: Object.freeze([]),
  privateSources: Object.freeze(['odk.app.pi-sessions']),
  excludedSources: Object.freeze([]),
})

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const MAX_RULES = 32
const MAX_FILE_BYTES = 8192

// The owner writes prose. The host compiles only these closed directives into
// validated source IDs. Nothing else can become a rule, a prompt, or a tool.
const OWNER_DIRECTIVES = new Map([
  ['holdings', 'futu-poller'],
  ['futu', 'futu-poller'],
  ['pi sessions', 'odk.app.pi-sessions'],
  ['weread', 'odk.tile.weread'],
])
const DIRECTIVE_LINE = /^\s*(Always show|Never disclose|Exclude):\s*([^\r\n]+?)\s*$/i
const METADATA_LINE = /^\s*<!--\s*observed:\s*\d{4}-\d{2}-\d{2}\s*\|\s*status:\s*(active|superseded)\s*-->\s*$/i

/** Compile owner Markdown into validated rules. Prose is untrusted data only. */
export function compileOwnerMarkdown(body) {
  const mustShow = [], privateSources = [...DEFAULT_OVERVIEW_PREFERENCES.privateSources], excludedSources = [], unapplied = []
  if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_FILE_BYTES) {
    return { mustShow, privateSources, excludedSources, unapplied: ['invalid owner file'] }
  }
  let active = true
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue
    const meta = line.match(METADATA_LINE)
    if (meta) { active = meta[1].toLowerCase() === 'active'; continue }
    const directive = line.match(DIRECTIVE_LINE)
    if (!directive) { unapplied.push(line.trim()); continue }
    if (!active) { unapplied.push(line.trim()); continue }
    const target = OWNER_DIRECTIVES.get(directive[2].trim().toLowerCase())
    if (!target) { unapplied.push(line.trim()); continue }
    const kind = directive[1].toLowerCase()
    const list = kind === 'always show' ? mustShow : kind === 'exclude' ? excludedSources : privateSources
    if (!list.includes(target)) list.push(target)
  }
  return { mustShow: mustShow.slice(0, MAX_RULES), privateSources: privateSources.slice(0, MAX_RULES), excludedSources: excludedSources.slice(0, MAX_RULES), unapplied }
}

/** Markdown is authoritative. Read legacy JSON only when Markdown is absent. */
export async function loadOwnerMarkdownPreferences({ env = process.env, platform = process.platform, read = readFile } = {}) {
  const fallback = DEFAULT_OVERVIEW_PREFERENCES
  const path = ownerMarkdownPath(env, platform)
  try {
    const body = await read(path, 'utf8')
    if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_FILE_BYTES) return normalizeOverviewPreferences(fallback)
    const compiled = compileOwnerMarkdown(body)
    return normalizeOverviewPreferences({ version: 1, mustShow: compiled.mustShow, privateSources: compiled.privateSources, excludedSources: compiled.excludedSources })
  } catch (error) {
    if (error?.code === 'ENOENT') {
      try {
        const body = await read(join(dirname(path), 'overview-preferences.json'), 'utf8')
        if (typeof body === 'string' && Buffer.byteLength(body) <= MAX_FILE_BYTES) return normalizeOverviewPreferences(JSON.parse(body))
      } catch { /* Invalid legacy files keep the safe defaults. */ }
    }
    return normalizeOverviewPreferences(fallback)
  }
}

export function ownerMarkdownPath(env = process.env, platform = process.platform) {
  if (env.ODK_OVERVIEW_PREFERENCES_MD) return env.ODK_OVERVIEW_PREFERENCES_MD
  const root = platform === 'win32'
    ? join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'odk')
    : join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'odk')
  return join(root, 'overview-preferences.md')
}

function ids(value, name) {
  if (!Array.isArray(value) || value.length > MAX_RULES || value.some(id => typeof id !== 'string' || !ID.test(id))
    || new Set(value).size !== value.length) throw Error(`Invalid Overview preference ${name}`)
  return Object.freeze([...value])
}

export function normalizeOverviewPreferences(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !['version', 'mustShow', 'privateSources', 'excludedSources'].includes(key))
    || raw.version !== 1) throw Error('Invalid Overview preference file')
  const mustShow = ids(raw.mustShow, 'mustShow').map(canonicalSource)
  return Object.freeze({ version: 1, mustShow: Object.freeze([...new Set(mustShow)]), privateSources: ids(raw.privateSources, 'privateSources'), excludedSources: ids(raw.excludedSources ?? [], 'excludedSources') })
}

/** Write the owner Markdown file with private mode. Unknown terms are refused. */
export async function writeOwnerMarkdown({ alwaysShow = [], neverDisclose = [], exclude = [] }, { env = process.env, platform = process.platform, write = writeFile, makeDirectory = mkdir, setMode = chmod, observed = new Date().toISOString().slice(0, 10) } = {}) {
  const termFor = new Map([...OWNER_DIRECTIVES].map(([term, id]) => [id, term === 'pi sessions' ? 'Pi sessions' : term]))
  const directives = []
  for (const term of alwaysShow) {
    if (!OWNER_DIRECTIVES.has(term.trim().toLowerCase())) throw Error(`Unknown Overview term: ${term}`)
    directives.push({ kind: 'Always show', term: term.trim() })
  }
  for (const term of neverDisclose) {
    if (!OWNER_DIRECTIVES.has(term.trim().toLowerCase())) throw Error(`Unknown Overview term: ${term}`)
    directives.push({ kind: 'Never disclose', term: term.trim() })
  }
  for (const term of exclude) {
    if (!OWNER_DIRECTIVES.has(term.trim().toLowerCase())) throw Error(`Unknown Overview term: ${term}`)
    directives.push({ kind: 'Exclude', term: term.trim() })
  }
  for (const id of DEFAULT_OVERVIEW_PREFERENCES.privateSources) {
    const term = termFor.get(id)
    if (term && !neverDisclose.some(value => value.trim().toLowerCase() === term.toLowerCase())) directives.push({ kind: 'Never disclose', term })
  }
  const body = directives.map(({ kind, term }) => `<!-- observed: ${observed} | status: active -->\n${kind}: ${term}`).join('\n\n') + '\n'
  const path = ownerMarkdownPath(env, platform)
  await makeDirectory(dirname(path), { recursive: true })
  await write(path, body, { mode: 0o600 })
  await setMode(path, 0o600)
  return { path, directives }
}

/** A source in this set may contribute only its aggregate count. */
export function isPrivateOverviewSource(id, preferences = DEFAULT_OVERVIEW_PREFERENCES) {
  return preferences.privateSources.some(source => canonicalSource(source) === canonicalSource(id))
}

const canonicalSource = id => id === 'odk.service.futu-main' ? 'futu-poller' : id

/** Exclusion also covers subordinate readings and takes precedence over slots. */
export function isExcludedOverviewSource(source, preferences = DEFAULT_OVERVIEW_PREFERENCES) {
  const identities = typeof source === 'string' ? [source] : [source.id, source.serviceId]
  return (preferences.excludedSources ?? []).some(excluded => identities.some(id => typeof id === 'string'
    && (canonicalSource(id) === canonicalSource(excluded) || id.startsWith(excluded + '.'))))
}

export function matchesOverviewSource(source, id) {
  return [source.id, source.serviceId].some(value => value && canonicalSource(value) === canonicalSource(id))
}
