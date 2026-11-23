'use strict'

// Same bounds as the service-side proposal state (proactive-state.mjs). The Shell
// frame is CJS and cannot import the ESM service module, so the contract is
// mirrored here; both ends must agree on what a renderable OpenUI tree is.
const UI_MAX_BYTES = 16384
const UI_MAX_DEPTH = 8
const replyTypes = new Set(['Suggestion', 'Heading', 'Text', 'Badge', 'Reading', 'Readings', 'Metric', 'Stack', 'Row', 'OptionSet', 'Option', 'Divider'])
const plainObject = value => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Bounded plain-JSON component tree; props/children containers do not add depth. */
function validOpenUITree(node, allowedTypes = undefined) {
  if (!node || typeof node !== 'object' || Array.isArray(node) || !plainObject(node) || typeof node.type !== 'string' || !node.type) return false
  let serialized
  try { serialized = JSON.stringify(node) } catch { return false }
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > UI_MAX_BYTES) return false
  const stack = [[node, 1]]
  while (stack.length) {
    const [value, depth] = stack.pop()
    const kind = typeof value
    if (['function', 'symbol', 'bigint', 'undefined'].includes(kind)) return false
    if (value === null) continue
    if (kind === 'number') { if (!Number.isFinite(value)) return false; continue }
    if (kind !== 'object') { if (kind !== 'string' && kind !== 'boolean') return false; continue }
    const isNode = !Array.isArray(value) && typeof value.type === 'string'
    if (!Array.isArray(value) && !plainObject(value)) return false
    if (isNode && (depth > UI_MAX_DEPTH || (allowedTypes && !allowedTypes.has(value.type)))) return false
    // A component's children container must be an array of nodes, not a scalar.
    if (isNode && Object.hasOwn(value, 'children')) {
      if (!Array.isArray(value.children) || value.children.some(child => !child || typeof child !== 'object' || Array.isArray(child) || typeof child.type !== 'string')) return false
    }
    if (isNode && value.props !== undefined && value.props !== null && (typeof value.props !== 'object' || Array.isArray(value.props) || !plainObject(value.props))) return false
    for (const child of Object.values(value)) stack.push([child, isNode ? depth + 1 : depth])
  }
  return true
}

// Mirror the resident's exact-copy guard for retained presentations from older releases.
function repeatsReplyCopy(presentation) {
  const normalize = value => typeof value === 'string' ? value.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '').toLowerCase() : ''
  const seen = new Map(), lead = normalize(presentation.text)
  const walk = node => {
    const { type } = node, props = node.props ?? {}
    if (['Reading', 'Metric'].includes(type) && normalize(props.label) && normalize(props.label) === normalize(props.value)) return true
    const copy = normalize(type === 'Option' ? props.label : props.value)
    const narrative = type === 'Heading' || type === 'Text'
    if (copy && ((lead && copy === lead) || (seen.has(copy) && (narrative || seen.get(copy))))) return true
    if (copy) seen.set(copy, narrative || seen.get(copy) === true)
    return (node.children ?? []).some(walk)
  }
  return walk(presentation.ui)
}

function parseReplyPresentation(status, { allowOwnerOnly = false } = {}) {
  const presentation = status.replyPresentation
  if (status.state !== 'idle' || (status.ownerOnly === true && !allowOwnerOnly) || status.replyTo || !status.message || typeof presentation?.text !== 'string'
      || (presentation.text !== '' && !presentation.text.trim()) || presentation.text.length > 180
      || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(presentation.text)
      || presentation.ui?.type !== 'Suggestion' || !validOpenUITree(presentation.ui, replyTypes)
      || repeatsReplyCopy(presentation)) return undefined
  return { text: presentation.text, ui: presentation.ui }
}

function parseReplyActions(status, {allowOwnerOnly = false} = {}) {
  const values = status.replyActions
  if (!['idle','error'].includes(status.state) || status.ownerOnly === true && !allowOwnerOnly || status.replyTo
    || !Array.isArray(values) || values.length > 8) return []
  const clean = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value)
  const ids = new Set(), actions = []
  for (const value of values) {
    if (!value || !/^[a-f0-9]{64}$/.test(value.id) || ids.has(value.id)
      || !clean(value.label,80) || value.context !== undefined && !clean(value.context,2400)
      || value.targetTurnId !== undefined && (typeof value.targetTurnId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.targetTurnId))
      || value.expiresAt !== undefined && (!Number.isSafeInteger(value.expiresAt) || value.expiresAt <= Date.now())) return []
    ids.add(value.id)
    actions.push({id:value.id,label:value.label,...(value.context === undefined ? {} : {context:value.context}),
      ...(value.expiresAt === undefined ? {} : {expiresAt:value.expiresAt}),...(value.targetTurnId === undefined ? {} : {targetTurnId:value.targetTurnId})})
  }
  return actions.every(action=>action.targetTurnId===actions[0]?.targetTurnId) ? actions : []
}

module.exports = { validOpenUITree, parseReplyPresentation, parseReplyActions }
