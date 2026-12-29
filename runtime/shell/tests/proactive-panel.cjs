'use strict'

const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { personalAgentService } = require('./helpers/personal-agent-service')

async function verifyProposals(mode) {
  const id = randomUUID()
  let frame = { state: 'idle' }
  const opened = [], commands = []
  const client = {
    start() {}, stop() {}, subscribe: () => () => {}, snapshot: () => frame,
    proposalCommand(command) { commands.push(command); return true },
    sendText() { assert.fail('An inline decision must not submit an owner turn') },
  }
  const service = personalAgentService(client, { openExternal: url => opened.push(url) })
  const proposal = { id, ruleId: 'fixture', status: 'pending', offered: true, action: null, confirmation: '' }
  const project = async data => {
    frame = { state: 'idle', proposals: [{ ...proposal, ...data }] }
    return (await service.call('status')).proposals[0]
  }
  const respond = async (decision, confirmation) => (await service.call('proposal', { type: 'proposal_respond', id, decision, confirmation })).accepted
  try {
    await service.start()
    if (!mode || mode === '--ride-start-only') {
      const ride = { ruleId: 'intent-' + randomUUID(), ruleVersion: JSON.stringify({ scheduledRide: true }),
        rideStartAvailable: true, rideStartLabel: '打车', rideEstimateAvailable: true, advice: '午间出行提醒。' }
      const projected = await project(ride)
      assert.deepEqual(projected.continuation, { id: 'ride-start', decision: 'ride_start', label: '打车' })
      assert.equal(projected.rideStartAvailable, undefined)
      assert.equal(await respond('ride_start', 'confirm'), false)
      assert.equal(await respond('ride_estimate', 'confirm'), false)
      assert.equal(await respond(projected.continuation.decision), true)
      assert.deepEqual(commands, [{ type: 'proposal_respond', id, decision: 'ride_start' }])
      assert.deepEqual((await project({ ...ride, rideContinued: true })).continuation, { completed: true })
      assert.equal((await project({ continuation: projected.continuation })).continuation, undefined)
      console.log('RIDE_START_SERVICE_PASS')
    }
    if (!mode || mode === '--long-advice-only' || mode === '--reading-wrap-only') {
      const advice = '<script>untrusted reading</script> ' + '检查盆土。'.repeat(180)
      const ui = { type: 'Readings', props: {}, children: [{ type: 'Reading', props: { label: 'Reading', value: '当前气温'.repeat(40) } }] }
      const projected = await project({ advice, ui })
      assert.equal(projected.advice, advice)
      assert.deepEqual(projected.ui, ui)
    }
    if (!mode || mode === '--source-only') {
      const messageId = 'fixture-message'
      const source = { sources: [{ kind: 'gmail', label: 'Gmail', messageId }] }
      const open = (proposalId = id, message = messageId) => service.call('gmail-open', proposalId, message)
      await project(source)
      assert.equal(await open(randomUUID()), false)
      assert.equal(await open(id, 'other'), false)
      assert.equal(await open(), true)
      for (const fields of [{ status: 'expired' }, { offered: false }, { snoozedUntil: Date.now() + 60000 },
        { action: { tool: 'memory_update' } }, { scheduleExpiresAt: new Date(0).toISOString() }]) {
        await project({ ...source, ...fields })
        assert.equal(await open(), false)
      }
      await project(source)
      frame.proposalCapabilities = { read: false }
      assert.equal(await open(), false)
      frame.state = 'unavailable'
      assert.equal(await open(), false)
      assert.deepEqual(opened, ['https://mail.google.com/mail/#all/' + messageId])
    }
    assert.equal(await respond('unknown'), false)
    assert.equal(await respond('accept', 'x'.repeat(2049)), false)
    assert.equal((await service.call('proposal', { type: 'proposal_presented', ids: ['invalid'] })).accepted, false)
    console.log('PROACTIVE_SERVICE_PASS')
  } finally {
    await service.close()
  }
}

const modes = new Map([
  ...['', '--ride-start-only', '--source-only', '--long-advice-only', '--reading-wrap-only'].map(mode => [mode, () => verifyProposals(mode)]),
  ['--reconnect-only', () => require('./helpers/proactive-reconnect').verifyProactiveReconnect()],
  ['--schedule-conflict-only', () => require('./helpers/schedule-conflict').verifyScheduleConflict()],
  ['--gmail-routine-only', () => require('./helpers/gmail-routine').verifyGmailRoutine()],
  ['--mail-reply-only', () => require('./helpers/mail-reply').verifyMailReply()],
  ['--weather-intent-only', () => require('./helpers/weather-intent').verifyWeatherIntent()],
  ['--weather-routine-idea-only', () => require('./helpers/weather-intent').verifyWeatherIntent({ pinIdea: true })],
  ['--weather-interval-routine-only', () => require('./helpers/weather-intent').verifyWeatherIntent({ pinIdea: true, useInterval: true })],
  ['--weather-sag2-routine-only', () => require('./helpers/weather-intent').verifyWeatherIntent({ pinIdea: true, useInterval: true, useNamedNotes: true })],
])

const mode = process.argv[2] ?? ''
if (process.argv.length > 3 || !modes.has(mode)) {
  console.error('Invalid check. Select one acceptance mode.')
  process.exitCode = 2
} else {
  const timer = setTimeout(() => { console.error('Acceptance deadline exceeded'); process.exit(1) },
    /^--(weather|mail|gmail)/.test(mode) ? 750000 : 120000)
  Promise.resolve().then(modes.get(mode)).catch(error => {
    console.error(error)
    process.exitCode = 1
  }).finally(() => clearTimeout(timer))
}
