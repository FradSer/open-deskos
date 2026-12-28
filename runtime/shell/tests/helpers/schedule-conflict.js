'use strict'

const assert = require('node:assert/strict')
const { withProposalResident } = require('./proposal-resident')

async function verifyScheduleConflict() {
  await withProposalResident('schedule-conflict-resident.mjs', async ({ channel, opened, request, wait }) => {
    const current = () => channel.snapshot().proposals?.filter(p => p.status === 'pending' && p.offered) ?? []
    async function activeProposal(expected) {
      const proposal = await wait(() => {
        const pending = current()
        return pending.length === 1 && (!expected || pending[0].id === expected) && pending[0]
      }, 'The Shell must receive one current proposal')
      assert.equal(proposal.action, null)
      assert.equal(proposal.sources.filter(s => s.kind === 'gmail').length, 1)
      assert.equal(JSON.stringify(proposal).includes('UNTRUSTED_MAIL_DO_NOT_PROJECT'), false)
      return proposal.id
    }
    async function assertNoOpen(id, messageId) {
      await wait(() => channel.snapshot().state === 'idle' && !current().some(p => p.id === id), 'Stale Gmail proposal')
      const count = opened.length
      assert.equal(await channel.call('gmail-open', id, messageId), false)
      assert.equal(opened.length, count)
    }
    async function openCurrent(id) {
      const { messageId } = current().find(p => p.id === id).sources.find(s => s.kind === 'gmail')
      const count = opened.length
      assert.equal(await channel.call('gmail-open', id, 'unrelated'), false)
      assert.equal(await channel.call('gmail-open', id, messageId), true)
      assert.deepEqual(opened.slice(count), ['https://mail.google.com/mail/#all/' + messageId])
      return messageId
    }

    const original = await activeProposal()
    assert.equal(await openCurrent(original), 'aa1122')
    await request('tick')
    assert.equal(await activeProposal(original), original)
    await request('restart')
    assert.equal(await activeProposal(original), original)
    assert.equal((await channel.call('proposal', { type: 'proposal_respond', id: original, decision: 'snooze' })).accepted, true)
    await assertNoOpen(original, 'aa1122')
    await request('advance', { ms: 60000 })
    assert.equal(await activeProposal(original), original)

    const wrongAccount = await request('restart', { account: 'wrong' })
    assert.deepEqual(wrongAccount.proposals, [])
    await wait(() => {
      const status = channel.snapshot()
      return status.state === 'idle' && status.proposals?.length === 0
    }, 'Reconnected Shell did not clear suggestions for the wrong Gmail account')
    await assertNoOpen(original, 'aa1122')
    await request('restart')
    assert.equal(await activeProposal(original), original)

    await request('tick', { phase: 'revised' })
    const revised = await activeProposal()
    assert.notEqual(revised, original, 'A revised time has a new response identity')
    const revisedMessage = await openCurrent(revised)
    assert.equal(revisedMessage, 'bb2233')
    await request('tick', { phase: 'cancelled' })
    await assertNoOpen(revised, revisedMessage)

    await request('tick', { phase: 'expiring' })
    const beforeRevoke = await activeProposal()
    const expiringMessage = await openCurrent(beforeRevoke)
    assert.equal(expiringMessage, 'dd4455')
    await request('restart', { grant: false })
    await assertNoOpen(beforeRevoke, expiringMessage)
    await request('restart')
    const expiring = await activeProposal()
    assert.equal(await openCurrent(expiring), expiringMessage)
    const before = await request('status')
    const after = await request('advance', { ms: 120000 })
    await assertNoOpen(expiring, expiringMessage)
    assert.ok(after.proposals.some(p => p.id === expiring && p.status === 'expired'))
    assert.equal(after.gmailReads, before.gmailReads, 'Expiry should not require a Gmail poll')
    console.log('SCHEDULE_CONFLICT_E2E_PASS Gmail MCP and Calendar fixtures, resident restart, account pinning, snooze, revision, cancellation, revocation and expiry')
  })
}

module.exports = { verifyScheduleConflict }
