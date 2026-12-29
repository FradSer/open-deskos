'use strict'

const assert = require('node:assert/strict')
const { withProposalResident } = require('./proposal-resident')
const { projectPersonalAgentFrame } = require('../../src/personal-agent-frame')

async function verifyMailReply() {
  const startedAt = Date.now(), latencyMs = {}
  await withProposalResident('mail-reply-resident.mjs', async ({ channel, opened, request, wait, startup }) => {
    const generationStartedAt = Date.now()
    const triggered = await request('tick')
    latencyMs.recommendation = Date.now() - generationStartedAt
    assert.equal(triggered.proposal.length, 1, 'The model must produce exactly one useful invitation recommendation')
    const proposal = await wait(() => channel.snapshot().proposals?.find(p => p.status === 'pending'), 'invitation proposal', 10000)
    assert.equal(proposal.action.tool, 'private_source_prepare_reply', 'The real model must choose the useful reply action')
    assert.equal(proposal.actionId, 'prepare_reply')
    assert.equal(proposal.privateData, true)
    assert.equal(proposal.nextStep, '准备面试回复')
    assert.equal(proposal.offered, true)
    assert.ok(proposal.confirmation)
    assert.equal((await channel.call('proposal', { type: 'proposal_presented', ids: [proposal.id] })).accepted, true)
    const presented = await wait(() => channel.snapshot().proposals?.find(
      p => p.id === proposal.id && p.status === 'pending' && p.presented === true,
    ), 'presented invitation', 10000)
    assert.equal(presented.confirmation, proposal.confirmation)
    const draftStartedAt = Date.now()
    const receipt = await channel.call('proposal', {
      type: 'proposal_respond', id: proposal.id, decision: 'accept', confirmation: presented.confirmation,
    })
    assert.equal(receipt.accepted, true)
    const completed = await wait(() => {
      const status = channel.snapshot()
      if (status.proposalError || status.state === 'error') throw Error('Mail reply was refused: ' + (status.proposalError || status.message))
      return status.ownerOnly === true && status.state === 'idle' && status.message && status
    }, 'real model unsent reply')
    latencyMs.reply = Date.now() - draftStartedAt
    assert(completed.proposals.some(p => p.id === proposal.id && p.status === 'completed' && p.execution?.receipt?.unsent === true))
    const projected = projectPersonalAgentFrame(completed)
    assert(!JSON.stringify(projected).includes(completed.message), 'Android projection cannot contain the private draft')
    const before = await request('status')
    assert.equal(before.drafts, 1)
    assert.equal(before.draft, completed.message)
    assert.deepEqual(opened, [], 'Preparing an unsent draft cannot open a destination')
    assert.equal(before.mutations, 0)
    assert.equal(before.ownerConfigWrites, 0)
    assert.equal(before.publicTurns, 0)
    assert(before.reads >= 3, 'The Gmail source must be read initially and before/after drafting')
    const repeated = await request('tick')
    assert.equal(repeated.drafts, 1)
    assert.equal(repeated.generations, before.generations)
    const duplicate = await request('status')
    assert.equal(duplicate.drafts, 1)
    assert.equal(duplicate.generationModel, startup.selectedModel, 'Both stages must use the configured model')
    console.log('MAIL_REPLY_E2E_PASS ' + JSON.stringify({ sourceMode: startup.sourceMode, selectedModel: duplicate.selectedModel,
      generationModel: duplicate.generationModel, generations: duplicate.generations, drafts: duplicate.drafts,
      latencyMs: { ...latencyMs, total: Date.now() - startedAt }, sourceReads: duplicate.reads, mutations: 0, ownerConfigWrites: 0, ownerOnly: true, publicTurns: 0,
      transport: 'private-ndjson' }))
  }, { timeout: 190000 })
}

module.exports = { verifyMailReply }
