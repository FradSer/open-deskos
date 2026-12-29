import { liveSelectionEvidence, capLiveModelOutput, checkedLivePayload } from '../tests/helpers/agent-live-contract.mjs'
import { toolAnalysisDeadlineMs } from '../src/alma/tool-analysis.mjs'

// Only synthetic text enters the provider request. No case prescribes a route.
const cases = new Map([
  ['query-cn', '查一下 Pi 任务现在跑到哪儿了'],
  ['query-en', 'Show the current tasks and their results.'],
  ['continue-cn', '继续 Mac 上 odk 的 Pi session，修复刚才的错误'],
  ['new-coding', '在 Mac 上 odk 项目新建一个编程任务修复错误'],
  ['cancel-session', '取消正在运行的 Pi 任务回合'],
  ['desk-reading', '桌上的植物土壤湿度现在是多少'],
  ['apps-query-casual', '桌上现在装了哪些应用'],
  ['app-move', '把已安装的天气 widget 移到第二页第1列第1行'],
  ['multiple-actions', '查看桌面应用，并告诉我 Mac 上的 Pi 任务进度'],
  ['conversation', '你好，你能做什么'],
])

async function inspect(ids) {
  const timeoutMs = toolAnalysisDeadlineMs(process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS)
  const { ModelRuntime, SettingsManager, getAgentDir } = await import('@earendil-works/pi-coding-agent')
  const { selectDurableModel, projectModelMethods } = await import('../src/durable-model.mjs')
  const { withOpenDeskOSClient } = await import('../src/model-client-identity.mjs')
  const { createToolSelector } = await import('../src/turn-tools.mjs')
  const { loadCapabilities } = await import('../src/capabilities.mjs')
  const tools = (await loadCapabilities()).map(({ name, description }) => ({ name, description: (description || name).slice(0, 2048) }))
  const settingsManager = SettingsManager.create(process.cwd(), getAgentDir(), { projectTrusted: false })
  const models = withOpenDeskOSClient(await ModelRuntime.create({ allowModelNetwork: false }))
  try {
    const { model, thinkingLevel } = await selectDurableModel({ settingsManager, modelRuntime: models })
    const observed = projectModelMethods(models, (key, method) => {
      if (key === 'streamSimple') return (active, context, options) =>
        method(active, context, { ...options, onPayload: checkedLivePayload(options?.onPayload) })
    })
    const select = createToolSelector({ models: observed, model: () => capLiveModelOutput(model), getThinkingLevel: () => thinkingLevel })
    let failed = 0
    for (const id of ids) {
      const start = performance.now()
      const decision = await select({ text: cases.get(id), tools, history: [], references: {}, timeoutMs }).catch(() => null)
      const { catalogSize, tools: selected, valid } = liveSelectionEvidence(tools, decision)
      if (!valid) failed++
      console.log(JSON.stringify({ id, model: model.provider + '/' + model.id, catalogSize, tools: selected,
        ...(!valid && { failure: decision ? 'unknown_tools' : 'no_decision' }),
        passed: valid, latencyMs: Math.round(performance.now() - start) }))
    }
    console.log(JSON.stringify({ cases: ids.length, passed: ids.length - failed, failed }))
    if (failed) process.exitCode = 1
  } finally { await models.dispose() }
}

const [scope, ...requested] = process.argv.slice(2)
if (!['--plan', '--live'].includes(scope) || requested.some(id => id.startsWith('-'))) {
  throw Error('Usage: test:tools:live --plan | --live [case ...]')
}
if (requested.some(id => !cases.has(id))) throw Error('Unknown synthetic case')
const ids = [...(requested.length ? new Set(requested) : cases.keys())]
if (scope === '--plan') {
  console.log(JSON.stringify({ cases: ids, maxRequests: ids.length, toolExecution: false }))
} else {
  try { await inspect(ids) }
  catch {
    console.error('Tool selection check failed. Check the local Pi configuration.')
    process.exitCode = 1
  }
}
