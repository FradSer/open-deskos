import { clampThinkingLevel } from '@earendil-works/pi-ai'
import { resolveModelScopeWithDiagnostics } from '@earendil-works/pi-coding-agent'

/** Resolve getters and bind methods on the host's shared Pi provider.
 * @template {object} T
 * @param {T} source
 * @param {(name: string | symbol, method: Function) => Function | undefined} project
 * @returns {T}
 */
export function projectModelMethods(source, project) {
  return new Proxy(source, {
    get(target, key) {
      const value = Reflect.get(target, key, target)
      if (typeof value !== 'function') return value
      const method = value.bind(target)
      return project(key, method) ?? method
    },
  })
}

/** Resolve the host selection once, without creating an agent or opening a session file.
 * @typedef {import('@earendil-works/pi-ai').Model<import('@earendil-works/pi-ai').Api>} PiModel
 * @param {{modelRuntime: import('@earendil-works/pi-ai').Models,
 * settingsManager?: import('@earendil-works/pi-coding-agent').SettingsManager,
 * model?: PiModel, available?: readonly PiModel[],
 * thinkingLevel?: import('@earendil-works/pi-ai').ModelThinkingLevel, signal?: AbortSignal}} options
 */
export async function selectDurableModel({ modelRuntime, settingsManager, model, available, thinkingLevel, signal }) {
  signal?.throwIfAborted()
  if (!model) {
    const candidates = available ?? await modelRuntime.getAvailable(undefined, { signal })
    signal?.throwIfAborted()
    const provider = settingsManager?.getDefaultProvider()
    const id = settingsManager?.getDefaultModel()
    const saved = candidate => candidate.provider === provider && candidate.id === id
    const patterns = settingsManager?.getEnabledModels?.()
    if (patterns?.length) {
      // Pi resolves globs, qualified names and thinking suffixes. Reuse the
      // authenticated snapshot even when a refresh is already in progress.
      const snapshot = /** @type {import('@earendil-works/pi-coding-agent').ModelRuntime} */ (
        projectModelMethods(modelRuntime, key => key === 'getAvailable' ? async () => candidates : undefined))
      const { scopedModels } = await resolveModelScopeWithDiagnostics(patterns, snapshot, { signal })
      signal?.throwIfAborted()
      const selected = scopedModels.find(item => saved(item.model)) ?? scopedModels[0]
      if (!selected) throw Error('No enabled Pi model available')
      model = selected.model
      thinkingLevel ??= selected.thinkingLevel
    }
    model ??= candidates.find(saved)
    if (!model && provider && id) throw Error('Configured Pi model unavailable')
    if (!model) {
      const catalog = provider ? candidates.filter(item => item.provider === provider) : candidates
      if (provider && !catalog.length) throw Error('Configured Pi provider unavailable')
      // The pinned Pi entry point exports the scope resolver but omits the
      // initial resolver. Give the latter only this authenticated snapshot.
      const { findInitialModel } = await import(new URL('./core/model-resolver.js', import.meta.resolve('@earendil-works/pi-coding-agent')).href)
      const initial = await findInitialModel({
        scopedModels: [], isContinuing: false,
        modelRuntime: {
          getProviders: () => [],
          getAvailableSnapshot: () => catalog,
          getProvider: name => modelRuntime.getProvider?.(name),
        },
      })
      signal?.throwIfAborted()
      model = initial.model
    }
  }
  if (!model) throw Error('Pi authentication required')
  const level = thinkingLevel ?? settingsManager?.getModelThinkingLevel(model.provider, model.id)
    ?? settingsManager?.getDefaultThinkingLevel()
  return { model, thinkingLevel: level === undefined ? undefined : clampThinkingLevel(model, level) }
}
