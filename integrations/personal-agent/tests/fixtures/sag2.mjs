import { dirname } from 'node:path'
import { createMemoryStore } from '../../src/memory.mjs'
import { createExperienceStore } from '../../src/agent-plugins/experience.mjs'
import { createSAG2 } from '../../src/sag2.mjs'

// Exercise the production schema and ranking. Tests can interrupt the boundary before a write.
export function fixtureSAG2({ beforePut } = {}) {
  const store = createSAG2({ stateDir: ':memory:' }), requests = []
  return {
    available: true, requests, close: store.close,
    scope(owner, kind) {
      const current = store.scope(owner, kind)
      return {
        ...current,
        list(...args) {
          requests.push({ kind, operation: 'list' })
          return current.list(...args)
        },
        search(query, options) {
          requests.push({ kind, operation: 'search', query })
          return current.search(query, options)
        },
        async put(id, text, metadata = {}, options = {}) {
          options.signal?.throwIfAborted()
          await beforePut?.({ kind, id, text, metadata, signal: options.signal })
          requests.push({ kind, operation: 'put', id })
          return current.put(id, text, metadata, options)
        },
      }
    },
  }
}

const stores = new Map()
export function fixtureSAG2For(file, options = undefined) {
  if (!stores.has(file)) stores.set(file, fixtureSAG2(options))
  return stores.get(file)
}

export function fixtureNotes(file, backend = fixtureSAG2For(file), stateDir = dirname(file)) {
  return createMemoryStore({ scope: backend.scope(file, 'notes'), stateDir, legacyFile: file })
}

export function fixtureExperience(file, backend = fixtureSAG2For(file), stateDir = dirname(file)) {
  return createExperienceStore({ scope: backend.scope(file, 'experience'), stateDir, legacyFile: file })
}
