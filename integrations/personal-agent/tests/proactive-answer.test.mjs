import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as recommendations from '../src/recommendations/index.mjs'
import { createProposalTools } from '../src/proactive-tools.mjs'
import { suggestForOwner } from './helpers/owner-generation.mjs'

const proposal = () => ({ id: 'test', status: 'pending', advice: '出门前查看天气再决定穿着。', nextStep: '打开天气，查看最新预报。', evidence: [{ readingId: 'odk.tile.weather', field: 'temperatureC', value: 19, state: 'live', measuredAt: '2026-10-02T11:00:00Z' }], action: null })

async function readProposals(watch) {
  const tools = createProposalTools(() => watch, () => 'Suggestions?')
  const tool = tools.find(tool => tool.name === 'personal_agent_proposals')
  assert.equal(tool.annotations.readOnlyHint, true)
  const response = await tool.execute('list', {})
  assert.equal(response.content[0].text, JSON.stringify(response.structuredContent))
  return response.structuredContent
}

test('a model reads proposals, evidence and receipt states without a fixed host answer', async () => {
  assert.equal(Object.hasOwn(recommendations, 'answerSuggestions'), false)
  const proposals = Array.from({ length: 8 }, (_, index) => ({ ...proposal(), id: String(index) }))
  proposals.at(-1).status = 'ignored'
  let reads = 0
  const result = await readProposals({ list: () => proposals, readProposals: async () => { reads++; return proposals } })
  assert.deepEqual(result, { configured: true, proposals })
  assert.equal(reads, 1)
})

test('an empty proposal list, disabled watch and unavailable source stay distinct', async () => {
  assert.deepEqual(await readProposals({ list: () => [], readProposals: async () => [] }), { configured: true, proposals: [] })
  assert.deepEqual(await readProposals(undefined), { configured: false, proposals: [] })
  await assert.rejects(readProposals({ list: () => [], readProposals: async () => { throw Error('Suggestions unavailable') } }), /unavailable/)
})

test('suggestion refresh joins an active poll and waits for new readings', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let reads = 0
  const now = Date.parse('2026-10-02T11:00:00Z')
  const watch = new recommendations.ProactiveWatch({ config: { version: 1, rules: [{ id: 'weather', delivery: 'immediate', urgent: true, advice: '出门前查看天气。', conditions: [{ readingId: 'odk.tile.weather', field: 'temperatureC', op: 'gte', value: -100 }] }], pollMs: 60000, maxAgeMs: 1800000, cooldownMs: 60000, suppressed: [], snoozed: {} }, now: () => now,
    read: async () => { reads++; await gate; return { id: 'odk.tile.weather', state: 'live', value: { temperatureC: 19, asOf: new Date(now).toISOString() } } },
    generate: suggestForOwner, publish() {}, save: async () => {}, execute: async () => assert.fail('read-only request'),
  })
  t.after(() => { release(); return watch.close() })
  const poll = watch.tick(); let settled = false
  const answer = readProposals(watch).then(value => { settled = true; return value })
  await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false)
  release(); await poll
  const { proposals: [current] } = await answer
  assert.equal(current.action, null)
  assert.equal(current.nextStep, 'Review the source.')
  assert.equal(current.evidence[0].field, 'temperatureC')
  assert.equal(current.evidence[0].value, 19)
  assert.equal(current.evidence[0].measuredAt, new Date(now).toISOString())
  assert.equal(reads, 1)
})


test('generic desk Intent proposals stay local while ordinary and synthetic Intent proposals remain readable', async () => {
  const intentId = '9558d0ec-fbbf-47a8-8850-39dc7500e6a1'
  const privateValue = 'fixture-widget-value'
  const generic = { ...proposal(), id: '4d6429bf-5d96-4c83-8334-eb1ad02721d6', ruleId: `intent-${intentId}`,
    advice: 'Fixture local card', evidence: [{ ...proposal().evidence[0], value: privateValue }], offered: true, presented: true }
  const ride = { ...proposal(), id: '0f34db31-3ee4-46b3-ad52-40c9772aa5fb', ruleId: `intent-${intentId}`,
    advice: 'Ride preview', evidence: [{ ...proposal().evidence[0], readingId: `intent.${intentId}`, field: 'wish', value: 'Preview a trip' }] }
  const ordinary = { ...proposal(), ruleId: 'intent-weather', offered: true, presented: true }
  const proposals = [generic, ride, ordinary]
  const watch = {
    list: () => proposals,
    readProposals: async () => proposals,
    now: () => 0,
    respond: async id => { assert.equal(id, ordinary.id); return ordinary },
  }
  const list = await readProposals(watch)
  assert.deepEqual(list.proposals, [ride, ordinary])
  assert.doesNotMatch(JSON.stringify(list), /Fixture local card|fixture-widget-value/)
  const tools = createProposalTools(() => watch, () => 'done')
  const respond = tools.find(tool => tool.name === 'personal_agent_proposal_respond')
  await assert.rejects(respond.execute('respond', { id: generic.id, decision: 'done' }), /conversation list/)
  assert.deepEqual((await respond.execute('respond', { id: ordinary.id, decision: 'done' })).structuredContent, ordinary)
})

test('explicit reads and feedback keep authorization records and private source bindings on the host', async () => {
  const item = { ...proposal(), offered: true, presented: true, ruleVersion: 'PRIVATE_RULE', action: { tool: 'memory_update', params: { value: 'PRIVATE_ACTION' } },
    sourceSnapshot: { handle: 'PRIVATE_SOURCE' }, privateEventKey: 'PRIVATE_EVENT', confirmation: 'PRIVATE_HIDDEN',
    execution: { outcome: 'unknown', receipt: { mutationId: 'PRIVATE_RECEIPT' } }, result: 'Pending verification.' }
  const watch = { list: () => [item], readProposals: async () => [item], respond: async () => item }
  const respond = createProposalTools(() => watch, () => 'ignore').find(tool => tool.name === 'personal_agent_proposal_respond')
  const [shown] = (await readProposals(watch)).proposals
  const feedback = await respond.execute('respond', { id: item.id, decision: 'ignore' })
  for (const output of [shown, feedback.structuredContent]) {
    assert.doesNotMatch(JSON.stringify(output), /PRIVATE_/)
    assert.deepEqual(output.action, { tool: item.action.tool })
    assert.deepEqual(output.execution, { outcome: 'unknown' })
    assert.deepEqual(output.evidence, item.evidence)
    assert.equal(output.result, item.result)
  }
  assert.equal(item.action.params.value, 'PRIVATE_ACTION')
})
