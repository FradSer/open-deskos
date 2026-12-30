import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context';
import { clampThinkingLevel, createModels, createProvider, getModelType, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { createRegistry, defineExtension, defineTool, GenerationTask, Harness, hook, MemoryStorage } from '@earendil-works/pi-durable';
import { bindFrame, computerAction, frameContent, visualInstructions } from './alma-computer-use.mjs';

// Read only the operator's local declarations. The worker cannot load ambient Pi providers,
// execute credential commands or use settings to change a provider's endpoint.
async function readConfig(filename, optional = false) {
  try {
    const value = JSON.parse(await readFile(filename, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (error) {
    if (optional && error.code === 'ENOENT') return {};
  }
  throw Error('Visual model configuration unavailable');
}

function visualCandidate(providerId, provider, declaration) {
  const apiKey = provider.apiKey;
  const api = declaration?.api ?? provider.api;
  if (api !== 'openai-completions' || !declaration || getModelType(declaration) !== 'chat'
    || !Array.isArray(declaration.input) || !declaration.input.includes('image')
    || typeof apiKey !== 'string' || !apiKey.trim() || /^[!$]/.test(apiKey.trim())
    || typeof declaration.id !== 'string' || !/^[\w.:-]{1,128}$/.test(providerId)
    || !/^[\w./:+-]{1,255}$/.test(declaration.id) || providerId.includes(apiKey) || declaration.id.includes(apiKey)) return;
  let endpoint;
  try { endpoint = new URL(declaration.baseUrl ?? provider.baseUrl); } catch { return; }
  if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return;
  const model = {
    ...declaration, provider: providerId, api, baseUrl: endpoint.href, name: declaration.name ?? declaration.id,
    compat: { ...provider.compat, ...declaration.compat },
    contextWindow: declaration.contextWindow ?? 128000, maxTokens: declaration.maxTokens ?? 16384,
    cost: declaration.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  if (!Number.isSafeInteger(model.maxTokens) || model.maxTokens <= 0) return;
  return { model, apiKey, endpoint, costRatesConfigured: Boolean(declaration.cost) };
}

async function selectVisualModel({ modelsFile, providerId, modelId, thinkingLevel }) {
  const config = await readConfig(modelsFile);
  const settings = await readConfig(join(dirname(modelsFile), 'settings.json'), true);
  if (providerId === undefined && modelId === undefined) {
    providerId = settings.defaultProvider;
    modelId = settings.defaultModel;
  }
  const candidates = [];
  for (const [id, provider] of Object.entries(config.providers ?? {})) {
    if ((providerId !== undefined && id !== providerId) || !Array.isArray(provider?.models)) continue;
    for (const declaration of provider.models) {
      if (modelId !== undefined && declaration?.id !== modelId) continue;
      const candidate = visualCandidate(id, provider, declaration);
      if (candidate) candidates.push(candidate);
    }
  }
  if ((providerId === undefined) !== (modelId === undefined) || candidates.length !== 1) {
    throw Error('Select one declared visual chat model');
  }
  const [selected] = candidates;
  const { model } = selected;
  const level = thinkingLevel ?? settings.modelThinkingLevels?.[model.provider + '/' + model.id] ?? settings.defaultThinkingLevel;
  const levels = getSupportedThinkingLevels(model);
  if (!levels.length || (level !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(level))) {
    throw Error('Invalid visual thinking level');
  }
  // An unset thinking level leaves Durable in control unless the model requires reasoning.
  const effective = level === undefined ? (levels.includes('off') ? undefined : levels[0]) : clampThinkingLevel(model, level);
  return { ...selected, thinkingLevel: effective };
}

// Bind the worker's network policy to the provider. Durable owns generation and tool dispatch.
// Like Alma's electron/copilot-sdk/chat/openai-compatible-prepare-tools.ts,
// leave an unspecified tool choice unset. The host validates one proposal.
function desktopModels({ model, apiKey, expected, signal, onDispatch, onProviderStreamEvent }) {
  const api = openAICompletionsApi();
  const models = createModels();
  models.setProvider(createProvider({
    id: model.provider, baseUrl: model.baseUrl, models: [model],
    auth: { apiKey: { name: model.provider, resolve: async () => ({ auth: { apiKey } }) } },
    api: {
      ...api,
      streamSimple(current, context, options) {
        return api.streamSimple(current, context, {
          ...options, onProviderStreamEvent,
          signal: AbortSignal.any([signal, options.signal].filter(Boolean)),
          fetch: (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.origin !== expected.origin || url.pathname !== expected.pathname.replace(/\/+$/, '') + '/chat/completions') throw Error('Unexpected visual endpoint');
            // Pi merges sampling parameters after it sets the model in the request.
            const payload = JSON.parse(init.body);
            if (payload.model !== model.id) throw Error('Unexpected visual model');
            onDispatch?.(payload);
            return fetch(input, { ...init, redirect: 'error' });
          },
        });
      },
    },
  }));
  return models;
}

// Use the same operator-selected endpoint for the text-only acceptance coordinator.
// Code Mode owns its tools. No worker action or provider credential is model input.
export async function createDesktopCoordinatorModel({ signal, ...selection }) {
  const { model, apiKey, endpoint, thinkingLevel } = await selectVisualModel(selection);
  return { model, thinkingLevel, models: desktopModels({ model, apiKey, expected: endpoint, signal }) };
}

async function proposeAction({ models, model, tool, thinkingLevel, task, frame, history, signal }) {
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  const frameId = frame.id;
  let result, decision;
  const registry = createRegistry();
  registry.install(defineExtension({
    name: 'odk.visual-decision',
    hooks: [hook(GenerationTask, {
      afterResponse(message) { result = message; },
    })],
    tools: [defineTool({
      ...tool, callers: ['model'], replay: 'unsafe',
      async execute(args) {
        signal.throwIfAborted();
        // Pi can coerce tool arguments. An action must match the original proposal.
        const calls = result.content.filter(part => part.type === 'toolCall');
        if (calls.length === 1 && !Object.hasOwn(args, 'frameId') && isDeepStrictEqual(calls[0].arguments, args)) {
          decision = bindFrame(args, frame);
        }
        return { control: { terminate: true } };
      },
    })],
  }));
  const harness = await Harness.open(new MemoryStorage(), {
    models, registry,
    settings: {
      retry: { enabled: false }, compaction: { enabled: false }, toolExecution: 'sequential',
      stream: { cacheRetention: 'none', maxRetries: 0, timeoutMs: 55000 },
    },
  }, context);
  try {
    const root = await harness.root(context, { agent: {
      model: { provider: model.provider, modelId: model.id }, instructions: visualInstructions, thinkingLevel, maxTurns: 1,
    } });
    const submission = await root.submit({
      type: 'input', requestId: frameId, whenBusy: 'reject',
      content: frameContent(task, frame, history),
    }, context);
    const outcome = await submission.wait(context);
    return { result, decision: outcome.status === 'done' ? decision : undefined };
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
}

/** Pin one operator-selected model for the worker's lifetime. */
export async function createVisualDecision({ onRequest, ...selection } = {}) {
  const { model, apiKey, endpoint, thinkingLevel, costRatesConfigured } = await selectVisualModel(selection);
  // Adapted from yetone/alma 3bf6b2f674418c2fb5240bb81598e7f439d32ed7 (ALMA-LICENSE).
  // server-go/internal/genreg/{genreg.go ClaimIdle, end.go EndGoTurn}.
  // A task owns one frame until Durable closes. The runtime owns its epoch.
  const generations = new Map();
  return async ({ task, frame: submittedFrame, history, signal }) => {
    signal?.throwIfAborted();
    const frame = { ...submittedFrame };
    const taskId = task.taskId, frameId = frame.id;
    if (typeof taskId !== 'string' || !taskId.trim() || typeof frameId !== 'string' || !frameId.trim()) throw Error('Missing visual frame owner');
    const previous = generations.get(taskId);
    if (!Number.isSafeInteger(frame.epoch) || frame.epoch < 1 || (task.epoch !== undefined && task.epoch !== frame.epoch)
      || (previous && frame.epoch < previous.epoch)) throw Error('Stale visual epoch');
    if (previous?.active !== undefined) throw Error('Visual decision in progress');
    const generation = previous?.epoch === frame.epoch ? previous
      : { epoch: frame.epoch, started: Date.now(), frames: new Set(), signal };
    generation.signal?.throwIfAborted();
    if (generation.frames.has(frameId)) throw Error('Frame already submitted');
    if (generation.frames.size >= 25 || Date.now() - generation.started > 180000) throw Error('Visual decision budget exhausted');
    if (signal && signal !== generation.signal) {
      generation.signal = generation.signal ? AbortSignal.any([generation.signal, signal]) : signal;
    }
    generation.frames.add(frameId);
    generation.active = frameId;
    generations.set(taskId, generation);
    try { return await requestFrame({ task, frame, history }, generation.signal); }
    finally {
      if (generations.get(taskId) === generation && generation.active === frameId) generation.active = undefined;
    }
  };
  async function requestFrame({ task, frame, history }, epochSignal) {
    const request = { taskId: task.taskId, epoch: frame.epoch, provider: model.provider, model: model.id, frameId: frame.id };
    onRequest?.({ ...request, event: 'request_started' });
    let payloadImages = 0, result, decision, upstreamModel;
    const deadline = AbortSignal.any([AbortSignal.timeout(58000), epochSignal].filter(Boolean));
    try {
      const tool = computerAction();
      const models = desktopModels({
        model, apiKey, expected: endpoint, signal: deadline,
        onProviderStreamEvent(event) {
          if (typeof event?.model === 'string' && !event.model.includes(apiKey) && /^[\w./:-]{1,128}$/.test(event.model)) upstreamModel = event.model;
        },
        onDispatch(payload) {
          deadline.throwIfAborted();
          if (payloadImages) throw Error('Frame already submitted');
          const images = payload.messages.flatMap(message => message.content).filter(part => part?.type === 'image_url');
          if (images.length !== 1) throw Error('One current screenshot required');
          payloadImages = images.length;
          onRequest?.({ ...request, event: 'request_dispatched', payloadImages });
        },
      });
      ({ result, decision } = await proposeAction({ models, model, tool, thinkingLevel, task, frame, history, signal: deadline }));
      deadline.throwIfAborted();
      if (!result) throw Error('Missing visual response');
    } catch {
      onRequest?.({ ...request, event: 'request_interrupted' });
      throw Error('Visual provider request did not complete');
    }
    const failureTags = ['reasoning', 'tool_choice', 'fetch', 'Invalid URL', '401', '403', '400', '404', 'model', 'Unexpected visual endpoint', 'connection', 'undefined', '429', 'model_cooldown', 'usage_limit_reached'].filter(tag => result.errorMessage?.includes(tag));
    const retryMatch = result.errorMessage?.match(/\"reset_seconds\"\s*:\s*(\d{1,6})/);
    onRequest?.({
      ...request, event: 'request_completed', failureTags,
      ...(retryMatch ? { retryAfterSeconds: Number(retryMatch[1]) } : {}),
      costRatesConfigured, upstreamModel, payloadImages,
      stopReason: result.stopReason, inputTokens: result.usage?.input, outputTokens: result.usage?.output,
    });
    if (['error', 'aborted'].includes(result.stopReason)) {
      const error = Error('Visual provider request failed');
      if (failureTags.includes('model_cooldown') || failureTags.includes('usage_limit_reached') || failureTags.includes('429')) error.code = 'visual_provider_rate_limited';
      throw error;
    }
    if (!decision) throw Error('Visual provider did not return one desktop action');
    deadline.throwIfAborted();
    return decision;
  }
}
