import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openAgentCatalog } from '../src/agent-catalog/catalog.mjs'
import { composeOwnerPrompt } from '../src/alma/turn-context.mjs'
import { bindConnectorAdmission, snapshotConnectorCatalog } from '../src/connector-admission.mjs'

function admission(overrides = {}) {
  return { owner: {}, ownerAccess: true, mcpAdmitted: true,
    allowedCapabilities: ['agent_packages_list', 'agent_mcp_tools', 'agent_mcp_call'],
    catalogFingerprint: 'a'.repeat(64), signal: new AbortController().signal, ...overrides }
}

test('the selected call capability binds a connector without requiring a discovery step', async () => {
  const initial = admission({ allowedCapabilities: ['agent_mcp_call'] })
  const binding = bindConnectorAdmission(initial, () => ({ ...initial }))
  await binding.check()
  const current = admission()
  const active = bindConnectorAdmission(current, () => current)
  current.allowedCapabilities.reverse()
  await active.check()
})

test('invalid connector snapshots cannot start an owner binding', () => {
  for (const variant of [{ owner: null }, { ownerAccess: undefined }, { signal: AbortSignal.abort() },
    { mcpAdmitted: undefined }, { catalogFingerprint: 'abc' }, { allowedCapabilities: ['agent_mcp_tools'] },
    { allowedCapabilities: ['agent_mcp_call', 'agent_mcp_call'] }]) {
    const current = admission(variant)
    assert.throws(() => bindConnectorAdmission(current, () => current), /admission/i)
  }
})

test('a changed or missing owner, signal, catalog or capability set permanently invalidates admission', async () => {
  for (const change of [{ owner: {} }, { ownerAccess: false }, { signal: new AbortController().signal },
    { catalogFingerprint: 'b'.repeat(64) }, { mcpAdmitted: false },
    { allowedCapabilities: ['agent_mcp_call'] }, { allowedCapabilities: ['agent_mcp_call', 'agent_mcp_tools', 'new_tool'] }, undefined]) {
    const initial = admission()
    let current = initial
    const binding = bindConnectorAdmission(initial, () => current)
    current = change && { ...initial, ...change }
    await assert.rejects(binding.check(), /admission/i)
    current = initial
    await assert.rejects(binding.check(), /admission/i)
  }
})

test('cancellation during a catalog read and catalog errors both prevent publication', async () => {
  const controller = new AbortController(), initial = admission({ signal: controller.signal })
  const pending = Promise.withResolvers()
  const binding = bindConnectorAdmission(initial, () => pending.promise)
  const checking = binding.check()
  controller.abort()
  pending.resolve(initial)
  await assert.rejects(checking, /admission/i)
  const stale = bindConnectorAdmission(admission(), () => { throw Error('Private catalog detail') })
  await assert.rejects(stale.check(), error => /admission/i.test(error.message) && !error.message.includes('Private'))
})

test('the current host workflow follows untrusted context and directly precedes the owner request', () => {
  const result = composeOwnerPrompt({ referenceContext: 'Old reference: a connector was unavailable.',
    toolContext: 'Current allowed capability names: agent_mcp_tools, agent_mcp_call.', request: 'Read my latest message.' })
  assert(result.indexOf('Old reference:') < result.indexOf('Current allowed capability names:'))
  assert.match(result, /agent_mcp_call\.\nPersonal Agent request:\nRead my latest message\.$/)
})

test('another catalog writer changes freshly read admission without updating a routing cache', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'connector-guard-catalog-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const catalog = await openAgentCatalog(directory), writer = await openAgentCatalog(directory)
  const manifest = { schemaVersion: 1, kind: 'mcp', id: 'private-source', name: 'Private source',
    policy: { ownerOnly: true, privateData: true }, transport: { type: 'stdio', command: process.execPath, args: ['--version'] } }
  const installed = await writer.installMcp(manifest)
  const first = await snapshotConnectorCatalog(catalog, { ownerAccess: true })
  const current = admission(first), binding = bindConnectorAdmission(current, async () => ({ ...current,
    ...await snapshotConnectorCatalog(catalog, { ownerAccess: true }) }))
  await writer.installMcp({ ...manifest, name: 'Changed source' }, { expectedRevision: installed.revision })
  const next = await snapshotConnectorCatalog(catalog, { ownerAccess: true })
  assert.notEqual(first.catalogFingerprint, next.catalogFingerprint)
  await assert.rejects(binding.check(), /admission/i)
  assert.equal((await snapshotConnectorCatalog(catalog, { ownerAccess: false })).mcpAdmitted, false)
})
