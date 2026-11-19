'use strict'

const { execFile } = require('node:child_process')
const { promisify, parseEnv } = require('node:util')
const fs = require('node:fs')
const path = require('node:path')
const run = promisify(execFile)

const object = value => value && typeof value === 'object' && !Array.isArray(value)
const name = value => typeof value === 'string' && value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value)
const absolute = value => typeof value === 'string' && path.isAbsolute(value) && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value)
const environmentNames = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_ATTRIBUTION_HEADER', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_EFFORT_LEVEL', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT']

function validUrl(value) {
  try { const url = new URL(value); return typeof value === 'string' && value.length <= 4096 && !/[\x00-\x20\x7f]/.test(value) && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash } catch { return false }
}

function validateClaudeApi(api) {
  const credential = api?.credential
  const keychain = object(credential) && Object.keys(credential).every(key => ['service', 'account'].includes(key)) && name(credential.service) && name(credential.account)
  const environmentFile = object(credential) && Object.keys(credential).every(key => ['file', 'variable'].includes(key)) && absolute(credential.file) && name(credential.variable) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(credential.variable)
  if (!object(api) || Object.keys(api).some(key => !['baseUrl', 'model', 'credential', 'authMode', 'environment'].includes(key))
    || !keychain && !environmentFile) throw Error('Invalid Claude API settings')
  if (api.environment !== undefined) {
    const source = api.environment
    if (!object(source) || Object.keys(source).some(key => !['interpreter', 'module', 'file', 'provider'].includes(key))
      || ![source.interpreter, source.module, source.file].every(absolute) || !name(source.provider) || !/^[A-Za-z0-9_-]+$/.test(source.provider)
      || ['baseUrl', 'model', 'authMode'].some(key => api[key] !== undefined)) throw Error('Invalid Claude API settings')
  } else if (!validUrl(api.baseUrl) || api.model !== undefined && (!name(api.model) || /\s/.test(api.model))
    || api.authMode !== undefined && !['api-key', 'bearer'].includes(api.authMode)) throw Error('Invalid Claude API settings')
}

async function readKeychain({ service, account }, signal) {
  if (process.platform !== 'darwin') throw Error('Keychain unavailable')
  const result = await run('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account, '-w'],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 8192, signal })
  return result.stdout.replace(/\r?\n$/, '')
}

async function readCredential(reference, signal) {
  if (!reference.file) return readKeychain(reference, signal)
  let fd
  try {
    fd = fs.openSync(reference.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > 256 * 1024 || process.getuid && stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private credential source required')
    return parseEnv(fs.readFileSync(fd, 'utf8'))[reference.variable]
  } finally { if (fd !== undefined) fs.closeSync(fd) }
}

async function readProviderEnvironment(source, key, { env, signal }) {
  if (process.platform !== 'darwin') throw Error('Native environment source requires macOS')
  for (const file of [source.module, source.file]) {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o022 || stat.size > 256 * 1024) throw Error('Invalid provider source ownership')
  }
  const program = `import importlib.util,json,os,sys
data=json.load(sys.stdin)
spec=importlib.util.spec_from_file_location('odk_provider_source',sys.argv[1])
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
fields=module.load(__import__('pathlib').Path(sys.argv[2]))[sys.argv[3]]
os.environ[fields['token_var']]=data['credential']
selected=module.environment(fields)
print(json.dumps({k:v for k,v in selected.items() if k in data['names']}))`
  const output = await new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny file-write*)', source.interpreter, '-I', '-B', '-c', program,
      source.module, source.file, source.provider], { env, signal, timeout: 10000, maxBuffer: 32768, encoding: 'utf8' }, (error, stdout) => error ? reject(error) : resolve(stdout))
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify({ credential: key, names: environmentNames }))
  })
  return JSON.parse(output)
}

async function claudeApiOptions(api, { env = process.env, readCredential: loadCredential = readCredential, readEnvironment = readProviderEnvironment, signal } = {}) {
  validateClaudeApi(api)
  signal?.throwIfAborted()
  let key
  try {
    key = await loadCredential(api.credential, signal)
    if (typeof key !== 'string' || !key.trim() || key.length > 4096 || /[\x00-\x20\x7f]/.test(key)) throw Error('Invalid credential')
  } catch {
    signal?.throwIfAborted()
    throw Object.assign(Error('Claude API credential unavailable'), { code: 'native_api_credential_unavailable' })
  }
  signal?.throwIfAborted()
  const selected = { ...env }
  let providerEnvironment
  if (api.environment) {
    try {
      providerEnvironment = await readEnvironment(api.environment, key, { env, signal })
      const credentials = [providerEnvironment?.ANTHROPIC_API_KEY, providerEnvironment?.ANTHROPIC_AUTH_TOKEN].filter(Boolean)
      if (!object(providerEnvironment) || Object.entries(providerEnvironment).some(([name, value]) => !environmentNames.includes(name) || typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value))
        || !validUrl(providerEnvironment.ANTHROPIC_BASE_URL) || credentials.length !== 1 || credentials[0] !== key) throw Error('Invalid selected provider environment')
    } catch {
      signal?.throwIfAborted()
      throw Object.assign(Error('Claude API provider environment unavailable'), { code: 'native_api_environment_unavailable' })
    }
  }
  signal?.throwIfAborted()
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
    'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_ANTHROPIC_AWS']) delete selected[key]
  if (providerEnvironment) {
    for (const name of environmentNames) delete selected[name]
    return { env: { ...selected, ...providerEnvironment } }
  }
  selected[api.authMode === 'bearer' ? 'ANTHROPIC_AUTH_TOKEN' : 'ANTHROPIC_API_KEY'] = key
  selected.ANTHROPIC_BASE_URL = api.baseUrl
  return { env: selected, ...(api.model ? { model: api.model } : {}) }
}

module.exports = { validateClaudeApi, claudeApiOptions }
