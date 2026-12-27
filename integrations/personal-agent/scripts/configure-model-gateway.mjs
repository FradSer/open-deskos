/** Register an explicit OpenAI-compatible Pi provider. Selection stays with Pi. */
import { parseArgs } from 'node:util'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { clientName, openDeskOSClientHeaders } from '../src/model-client-identity.mjs'

function options(argv) {
  const flags = ['models-path', 'gateway-url', 'model-id', 'provider-id', 'provider-name', 'client-name', 'key-env']
  const { values } = parseArgs({ args: argv, strict: true,
    options: Object.fromEntries(flags.map(name => [name, { type: 'string' }])) })
  for (const name of ['models-path', 'gateway-url', 'model-id', 'provider-id', 'key-env']) {
    if (!values[name]?.trim() || /[\x00-\x1f]/.test(values[name])) throw Error(`Explicit --${name} required`)
  }
  const modelsPath = values['models-path']
  if (!isAbsolute(modelsPath) || ['auth.json', 'settings.json'].includes(basename(modelsPath).toLowerCase())) throw Error('Expected an absolute Pi model catalog path')
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(values['key-env'])) throw Error('Expected a credential variable name')
  const endpoint = new URL(values['gateway-url'])
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw Error('Expected a gateway base URL without credentials or query parameters')
  return { modelsPath, gatewayUrl: endpoint.href.replace(/\/+$/, ''), modelId: values['model-id'],
    providerId: values['provider-id'], providerName: values['provider-name'] ?? values['provider-id'],
    clientName: values['client-name'] ?? clientName(), keyEnv: values['key-env'] }
}

const object = value => value && typeof value === 'object' && !Array.isArray(value)

export async function configureModelGateway(argv = process.argv.slice(2)) {
  const selected = options(argv)
  const { modelsPath, gatewayUrl, modelId, providerId, providerName, keyEnv } = selected
  let original
  try { original = await readFile(modelsPath, 'utf8') } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const catalog = original === undefined ? {} : JSON.parse(original)
  if (!object(catalog) || (Object.hasOwn(catalog, 'providers') && !object(catalog.providers))) throw Error('Invalid Pi model catalog')
  const providers = catalog.providers ?? {}
  const apiKey = '$' + keyEnv
  const existing = Object.hasOwn(providers, providerId)
  const provider = existing ? providers[providerId] : {
    name: providerName, baseUrl: gatewayUrl, api: 'openai-completions', apiKey, authHeader: true,
    headers: openDeskOSClientHeaders(selected.clientName), models: [],
  }
  if (!object(provider) || provider.baseUrl !== gatewayUrl || provider.api !== 'openai-completions'
    || provider.apiKey !== apiKey || !Array.isArray(provider.models)) throw Error('Provider already has a different configuration')
  if (provider.models.some(model => model.id === modelId)) return { ...selected, changed: false }

  const models = [...provider.models, { id: modelId, name: modelId }]
  const updated = { ...catalog, providers: { ...providers, [providerId]: { ...provider, models } } }
  await mkdir(dirname(modelsPath), { recursive: true, mode: 0o700 })
  const stamp = randomUUID()
  const backup = original === undefined ? undefined : `${modelsPath}.bak-${stamp}`
  const temporary = `${modelsPath}.tmp-${stamp}`
  if (backup) await writeFile(backup, original, { mode: 0o600, flag: 'wx' })
  try {
    await writeFile(temporary, JSON.stringify(updated, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temporary, modelsPath)
  } finally { await rm(temporary, { force: true }) }
  return { ...selected, backup, changed: true }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  configureModelGateway().then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error instanceof SyntaxError || error instanceof TypeError ? 'Invalid gateway configuration' : error.message)
    process.exitCode = 1
  })
}
