import { parseLiveOptions, normalizeLiveModel, finalizeAgentAcceptanceFile } from '../tests/helpers/agent-live-contract.mjs'
import { generationDeadlineMs } from '../src/alma/isolated-generation.mjs'
import { toolAnalysisDeadlineMs } from '../src/alma/tool-analysis.mjs'
import { openLiveHostRelay } from '../tests/helpers/agent-live-relay.mjs'

let options
try { options = parseLiveOptions(process.argv.slice(2)) }
catch { throw Error('Usage: test:agent:live --plan | --live [--mode=core|targeted] [--scenario=saved-report|provider-health] [--output=PATH] [--max-requests=N] [--max-output-tokens=N] [--deadline-ms=N] [--host-relay] [--task-evaluation]') }
const { plan, selection } = options
if (!options.live) {
  console.log(JSON.stringify(plan))
} else {
  const { spawn, execFileSync } = await import('node:child_process')
  const { createHash } = await import('node:crypto')
  const { mkdir, mkdtemp, readFile, readdir, stat } = await import('node:fs/promises')
  const { homedir, tmpdir } = await import('node:os')
  const { dirname, join, resolve } = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  let relay
  try {
    const { useResponseSchema } = await import('../src/durable-model.mjs')
    const pluginTimeoutMs = generationDeadlineMs(process.env.ODK_AGENT_PLUGIN_TIMEOUT_MS)
    const analysisTimeoutMs = toolAnalysisDeadlineMs(process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS)
    const image = process.env.ODK_AGENT_LIVE_IMAGE ?? 'node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e'
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
    const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi/agent')
    const settings = JSON.parse(await readFile(join(agentDir, 'settings.json'), 'utf8'))
    const catalog = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8'))
    const provider = settings.defaultProvider, source = catalog.providers?.[provider]
    const selected = source?.models?.find(model => model.id === settings.defaultModel)
    if (!selected || typeof source?.apiKey !== 'string' || !source.apiKey || source.apiKey.startsWith('!')) throw Error('A configured custom model with a literal or environment credential is required')
    const probe = selection.scenario === 'provider-health'
    const modelJudgment = probe && process.env.ODK_JEV_PROVIDER === 'disabled'
    const jevKey = probe && !modelJudgment ? process.env.TYPESAFE_API_KEY?.trim() : undefined
    if (probe && !modelJudgment && !jevKey) throw Error('The explicit Jev health check requires TYPESAFE_API_KEY')
    const api = selected.api ?? source.api
    if (!['openai-responses', 'openai-completions', 'anthropic-messages'].includes(api)) throw Error('This verifier requires a fetch-based custom model API')
    const { model, pricingKnown, providerConfig, thinkingLevel } = await normalizeLiveModel({
      modelsPath: join(agentDir, 'models.json'), provider, selected, source, settings, limit: plan.maxOutputTokens,
    })
    if (options.hostRelay) {
      relay = await openLiveHostRelay(selected.baseUrl ?? source.baseUrl)
      providerConfig.baseUrl = relay.baseUrl
      model.baseUrl = relay.baseUrl
      providerConfig.headers = { ...providerConfig.headers, ...relay.headers }
    }
    const requested = options.output
    const output = requested ? resolve(requested) : await mkdtemp(join(tmpdir(), 'odk-agent-live-'))
    if (requested) await mkdir(output, { mode: 0o700 })
    async function fingerprint() {
      const files = ['integrations/personal-agent/package.json', 'integrations/personal-agent/pnpm-lock.yaml', 'runtime/shell/package.json', 'runtime/shell/pnpm-lock.yaml',
        ...['pnpm-workspace.yaml', 'patches/pi-durable-1.12.0.patch'].map(path => `integrations/personal-agent/${path}`),
        ...['scripts/test-agent-runtime-live.mjs', 'tests/acceptance/agent-runtime-live.mjs', 'tests/helpers/agent-live-contract.mjs', 'tests/helpers/agent-live-relay.mjs', 'tests/helpers/agent-live-plugin-evidence.mjs',
          'tests/fixtures/agent-learning-reports.mjs', 'tests/fixtures/agent-learning-server.mjs',
          'tests/fixtures/live-jev-response.mjs'].map(path => `integrations/personal-agent/${path}`)]
      async function scan(directory) {
        for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
          const path = `${directory}/${entry.name}`
          if (entry.isSymbolicLink()) throw Error('Source aliases are unavailable for live verification')
          if (entry.isDirectory()) await scan(path)
          else if (/\.(?:mjs|js|json)$/.test(entry.name)) files.push(path)
        }
      }
      await scan('integrations/personal-agent/src'); await scan('runtime/shell/src')
      if (files.length > 4096) throw Error('Source fingerprint limit exceeded')
      const result = {}
      for (const path of files.sort()) {
        if ((await stat(join(root, path))).size > 8 * 1024 * 1024) throw Error('Source file exceeds its fingerprint limit')
        result[path] = createHash('sha256').update(await readFile(join(root, path))).digest('hex')
      }
      return result
    }
    const fingerprints = await fingerprint()
    const envelope = { provider, providerConfig, model, thinkingLevel, pricingKnown, jevKey, modelJudgment, plan, pluginTimeoutMs, analysisTimeoutMs, fingerprints, evaluation: selection, hostValidationRequired: true, transport: relay ? 'private_host_relay' : 'direct',
      jsonSchema: useResponseSchema(model, process.env.ODK_PI_JSON_SCHEMA_MODEL),
      candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() }
    const container = `odk-agent-live-${process.pid}-${createHash('sha256').update(output).digest('hex').slice(0, 12)}`
    console.log(JSON.stringify({ evidence: output, container, maxRequests: plan.maxRequests, maxOutputTokens: plan.maxOutputTokens, deadlineMs: plan.deadlineMs, transport: envelope.transport }))
    const child = spawn('docker', ['run', '--rm', '-i', '--name', container, '--user', `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=256m',
      '--mount', `type=bind,src=${root},dst=/candidate,readonly`, '--mount', `type=bind,src=${output},dst=/evidence`,
      '--workdir', '/candidate/integrations/personal-agent', image, 'node', 'tests/acceptance/agent-runtime-live.mjs'], { stdio: ['pipe', 'pipe', 'pipe'] })
    // Credentials travel only over stdin. Provider errors and transcript output never become host logs.
    child.stdout.on('data', () => {})
    child.stderr.on('data', () => {})
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(envelope))
    let forcedCleanup = false
    const timer = setTimeout(() => {
      forcedCleanup = true
      // During an image pull there is no container to remove yet. Stop the
      // client first so it cannot create a worker after this cleanup.
      child.kill('SIGKILL')
      const cleanup = spawn('docker', ['rm', '--force', container], { stdio: 'ignore', timeout: 10000 })
      cleanup.once('error', () => {})
    }, plan.deadlineMs + 30000)
    child.once('error', () => { clearTimeout(timer); void relay?.close().catch(() => {}); console.error('Isolated live verification could not start'); process.exitCode = 1 })
    child.once('exit', async code => {
      clearTimeout(timer)
      let passed = false
      try {
        await relay?.close()
        const file = join(output, 'report.json')
        const final = await finalizeAgentAcceptanceFile(file, { exitCode: code, fingerprints, fingerprint, forcedCleanup })
        passed = final.passed
      } catch { /* A missing or changed report cannot establish acceptance. */ }
      process.exitCode = passed ? 0 : 1
      console.log(JSON.stringify({ finished: true, passed, forcedCleanup, evidence: output }))
    })
  } catch {
    await relay?.close().catch(() => {})
    console.error('Live verification setup failed; credentials and provider responses are not logged')
    process.exitCode = 1
  }
}
