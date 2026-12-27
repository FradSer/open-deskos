import { modelRequest } from './model-privacy.mjs'
import { projectModelMethods } from './durable-model.mjs'

/** Default name for Pi requests without an explicit client identity. */
export const ODK_CLIENT_NAME = 'Open deskOS'

export function clientName(env = process.env) {
  const value = env.ODK_MODEL_CLIENT_NAME
  return typeof value === 'string' && value.trim() ? value.trim() : ODK_CLIENT_NAME
}

export function openDeskOSClientHeaders(name = clientName()) {
  return { 'User-Agent': name, 'X-Client-Name': name }
}

const REQUEST_METHODS = new Set(['stream', 'streamSimple', 'complete', 'completeSimple', 'classify', 'generateImages'])
const clients = new WeakSet()

/**
 * Wrap a ModelRuntime at the provider boundary. Keep identity, auth and
 * routing independent of the request's private content.
 */
export function withOpenDeskOSClient(runtime, name = clientName()) {
  if (!runtime || typeof runtime !== 'object') throw Error('a model runtime is required')
  if (clients.has(runtime)) return runtime
  const headers = openDeskOSClientHeaders(name)
  const client = projectModelMethods(runtime, (property, request) => {
    if (typeof property !== 'string' || !REQUEST_METHODS.has(property)) return
    return (model, context, options = {}, ...rest) => {
      const supplied = { ...options?.headers }
      const names = new Set([...Object.keys(model?.headers ?? {}), ...Object.keys(supplied)].map(key => key.toLowerCase()))
      for (const [key, value] of Object.entries(headers)) {
        if (!names.has(key.toLowerCase())) supplied[key] = value
      }
      return modelRequest(property, request, model, context, { ...options, headers: supplied }, rest)
    }
  })
  clients.add(client)
  return client
}
