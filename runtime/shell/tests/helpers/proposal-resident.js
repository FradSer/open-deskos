'use strict'

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { createInterface } = require('node:readline')
const { integrationPath } = require('./repo-root')
const { createPersonalAgentClient } = require('../../src/personal-agent-client')
const { personalAgentService, until } = require('./personal-agent-service')

// The fixture pipe controls the test clock and data. Proposal operations
// always travel through the Shell service and the authenticated socket.
async function withProposalResident(file, run, { timeout = 10000 } = {}) {
  const child = spawn(process.execPath, [integrationPath('personal-agent/tests/fixtures/' + file)], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const lines = createInterface({ input: child.stdout })
  const replies = new Map()
  const opened = []
  let ready, failure, channel, serial = 0
  const exit = new Promise(resolve => child.once('close', code => {
    failure ??= Error('Resident exited with code ' + code)
    resolve(code)
  }))
  child.once('error', error => { failure = error })
  child.stdin.on('error', error => { failure = error })
  lines.on('line', line => {
    try {
      const row = JSON.parse(line)
      if (row.type === 'ready') ready = row
      else if (Number.isSafeInteger(row.requestId)) replies.set(row.requestId, row)
    } catch { failure = Error('Invalid response from the test resident') }
  })
  const wait = (check, label, ms = timeout) => until(() => {
    if (failure) throw failure
    return check()
  }, label, ms)
  async function request(type, fields, ms) {
    const id = ++serial
    child.stdin.write(JSON.stringify({ requestId: id, type, ...fields }) + '\n')
    const reply = await wait(() => replies.get(id), 'No test resident reply for ' + type, ms)
    replies.delete(id)
    assert.equal(reply.ok, true, 'Resident refused ' + type)
    return reply
  }
  try {
    const startup = await wait(() => ready, 'Resident did not start')
    const client = createPersonalAgentClient({ socketPath: startup.socketPath, token: startup.token, reconnectDelayMs: 25 })
    channel = personalAgentService(client, { openExternal: url => opened.push(url) })
    await channel.start()
    await wait(() => channel.snapshot().proposalCapabilities?.read, 'Proposal channel unavailable', 10000)
    assert.equal((await channel.call('consumer-ready', randomUUID())).accepted, true)
    await run({ channel, opened, request, wait, startup })
  } finally {
    try {
      await channel?.close()
      if (!failure) await request('shutdown', {}, 5000)
    } finally {
      lines.close()
      child.stdin.end()
      const kill = setTimeout(() => child.kill('SIGKILL'), 5000)
      const code = await exit
      clearTimeout(kill)
      assert.equal(code, 0, 'The resident must stop cleanly')
    }
  }
}

module.exports = { withProposalResident }
