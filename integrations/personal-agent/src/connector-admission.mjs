import { createHash } from 'node:crypto'

/** @typedef {{owner: object, ownerAccess: boolean, mcpAdmitted: boolean,
 * allowedCapabilities: readonly string[], catalogFingerprint: string, signal: AbortSignal}} ConnectorAdmission
 */

function capabilityKey(value) {
  if (!Array.isArray(value) || !value.includes('agent_mcp_call') || new Set(value).size !== value.length
    || !value.every(name => typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(name))) return undefined
  return JSON.stringify([...value].sort())
}

/** Pin the host's authority for one input. A lost binding cannot be restored by a later snapshot.
 * @param {ConnectorAdmission} initial
 * @param {() => ConnectorAdmission | undefined | Promise<ConnectorAdmission | undefined>} read
 */
export function bindConnectorAdmission(initial, read) {
  const { owner, ownerAccess, mcpAdmitted, catalogFingerprint, signal } = initial
  const selected = capabilityKey(initial.allowedCapabilities)
  if (!owner || typeof owner !== 'object' || Array.isArray(owner) || typeof ownerAccess !== 'boolean'
    || typeof mcpAdmitted !== 'boolean' || !selected || !/^[a-f0-9]{64}$/.test(catalogFingerprint)
    || !(signal instanceof AbortSignal) || signal.aborted) throw Error('Invalid connector admission')
  let revoked = false
  return {
    signal,
    get active() { return !revoked && !signal.aborted },
    revoke() { revoked = true },
    async check() {
      let current
      if (!revoked && !signal.aborted) {
        try { current = await read() } catch { revoked = true }
      }
      if (revoked || signal.aborted || !current || current.owner !== owner || current.signal !== signal
        || current.ownerAccess !== ownerAccess || current.mcpAdmitted !== mcpAdmitted
        || current.catalogFingerprint !== catalogFingerprint || capabilityKey(current.allowedCapabilities) !== selected) {
        revoked = true
        throw Error('Connector admission changed or was cancelled')
      }
    },
  }
}

/** Read the full installed catalog for each admission check.
 * @param {{list: () => Promise<Array<{id: string, kind: string, revision: string, policy?: {ownerOnly?: boolean, privateData?: boolean}}>>}} catalog
 * @param {{ownerAccess: boolean}} options
 */
export async function snapshotConnectorCatalog(catalog, { ownerAccess }) {
  const inventory = await catalog.list()
  if (!Array.isArray(inventory) || inventory.length > 128) throw Error('Connector catalog snapshot is unavailable')
  const entries = inventory.filter(entry => entry.kind === 'mcp' && (ownerAccess || entry.policy?.ownerOnly !== true))
    .map(entry => {
      if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(entry.id) || !/^[a-f0-9]{64}$/.test(entry.revision)) throw Error('Connector catalog snapshot is unavailable')
      return { id: entry.id, revision: entry.revision, ownerOnly: entry.policy?.ownerOnly === true, privateData: entry.policy?.privateData === true }
    }).sort((a, b) => a.id.localeCompare(b.id))
  if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw Error('Connector catalog snapshot is unavailable')
  return { mcpAdmitted: entries.length > 0, catalogFingerprint: createHash('sha256').update(JSON.stringify(entries)).digest('hex') }
}
