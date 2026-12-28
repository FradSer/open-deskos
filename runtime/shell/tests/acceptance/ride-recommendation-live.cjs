#!/usr/bin/env node
'use strict'

const argv = process.argv.slice(2)
if (!argv.includes('--live')) {
  process.stderr.write('LIVE_SERVICE phase=authorization_required\n')
  process.exit(2)
}

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function options() {
  const flags = new Map()
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (!['--live', '--endpoint', '--token-file', '--out', '--timeout-ms', '--theme'].includes(flag) || flags.has(flag)) throw Error()
    const value = flag === '--live' ? true : argv[++i]
    if (!value || String(value).startsWith('--')) throw Error()
    flags.set(flag, value)
  }
  const endpoint = flags.get('--endpoint'), tokenFile = flags.get('--token-file'), out = flags.get('--out')
  const timeout = Number(flags.get('--timeout-ms') ?? 180000)
  const theme = flags.get('--theme') ?? 'system'
  if (![endpoint, tokenFile, out].every(value => typeof value === 'string' && path.isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value))
    || !Number.isSafeInteger(timeout) || timeout < 10000 || timeout > 600000
    || !['system', 'instrument', 'pixel', 'border-beam', 'liquid-glass'].includes(theme)) throw Error()
  if (typeof process.getuid !== 'function' || !fs.lstatSync(endpoint).isSocket()) throw Error()
  const fd = fs.openSync(tokenFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  let token
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 || info.size > 8192) throw Error()
    token = fs.readFileSync(fd, 'utf8').trim()
    if (!token || /\s/.test(token)) throw Error()
  } finally { fs.closeSync(fd) }
  fs.mkdirSync(out, { recursive: true, mode: 0o700 })
  const info = fs.lstatSync(out)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 || fs.readdirSync(out).length) throw Error()
  return { endpoint, token, out, timeout, theme }
}

async function run({ endpoint, token, out, timeout, theme }) {
  const { createPersonalAgentClient } = require('../../src/personal-agent-client.js')
  const { personalAgentService, until } = require('../helpers/personal-agent-service')
  const channel = personalAgentService(createPersonalAgentClient({ socketPath: endpoint, token, reconnectDelayMs: 100 }))
  const write = (name, value) => fs.writeFileSync(path.join(out, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  const report = { transport: 'private-ndjson', requestedTheme: theme, providerReceiptVerified: false,
    noOrderConfirmationSent: true, ownerTurnCount: 0, feedbackCommandCount: 0 }
  const deadline = Date.now() + timeout
  let phase = 'connecting', sequence = 0, expectedText, turnId, reply
  const wait = async (label, check) => {
    phase = label
    const value = await until(check, label, deadline - Date.now())
    process.stdout.write('LIVE_SERVICE step=' + label + ' pass=true\n')
    return value
  }
  channel.subscribe(frame => {
    sequence++
    if (!expectedText || frame.transcript !== expectedText || !frame.ownerTurnId) return
    if (frame.state === 'thinking') turnId ??= frame.ownerTurnId
    if (frame.ownerTurnId === turnId && frame.state === 'idle' && frame.message?.trim()) {
      reply = { message: frame.message, observedAt: new Date().toISOString(), state: frame.state, ownerTurnId: turnId }
    }
  })
  function current() {
    const frame = channel.snapshot()
    const candidates = frame.proposals?.filter(p => p.status === 'pending' && p.questionForm) ?? []
    if (candidates.length > 1) { phase = 'ambiguous_ride_proposals'; throw Error() }
    const proposal = candidates[0]
    if (!proposal) return
    if (frame.state !== 'idle' || !frame.textInput || !frame.proposalCapabilities?.read || !frame.proposalCapabilities.respond
      || proposal.action !== null || !proposal.offered || proposal.snoozedUntil > Date.now() || proposal.questionForm.expiresAt <= Date.now()) {
      phase = 'proposal_unavailable'
      throw Error()
    }
    return proposal
  }
  try {
    await channel.start()
    await wait('connected', () => channel.snapshot().state === 'idle')
    if (!(await channel.call('consumer-ready', randomUUID())).accepted) throw Error()
    const proposal = await wait('proposal_received', current)
    const { id, advice, nextStep, questionForm } = proposal
    report.proposalId = id
    write('proposal.json', { id, advice, nextStep, questionForm })

    phase = 'feedback_command'
    if (proposal.feedback || current()?.id !== id) throw Error()
    const command = { type: 'proposal_respond', id, decision: 'useful' }
    const submittedFrameSequence = sequence
    write('feedback-command.json', { command, submittedAt: new Date().toISOString() })
    report.feedbackCommandCount++
    if (!(await channel.call('proposal', command)).accepted) throw Error()
    await wait('feedback_observed', () => {
      const latest = current()
      return sequence > submittedFrameSequence && latest?.id === id && latest.feedback === 'useful'
    })
    write('feedback.json', { id, status: 'pending', feedback: 'useful', submittedFrameSequence, observedFrameSequence: sequence })
    if (questionForm.questions.some(question => question.options.length !== 1)) {
      write('result.json', { ...report, phase: 'needs_selection', passed: false, endpointChoiceRequired: true })
      process.stderr.write('LIVE_SERVICE phase=needs_selection\n')
      return 3
    }

    // The service projection exposes only listed place handles. Never send
    // order confirmation, a proposal execution request, or an arbitrary label.
    phase = 'route_changed'
    const latest = current()
    if (latest?.id !== id || latest.feedback !== 'useful' || JSON.stringify(latest.questionForm) !== JSON.stringify(questionForm)
      || !questionForm.actions.some(action => action.id === 'ride-quote' && action.command === '查看报价')) throw Error()
    const [from, to] = questionForm.questions.map(question => question.options[0].value)
    phase = 'owner_quote_turn'
    expectedText = ['查看报价', questionForm.handle, from, to].join(' ')
    write('owner-turn.json', { text: expectedText, submittedAt: new Date().toISOString() })
    report.ownerTurnCount++
    if (!(await channel.call('text', expectedText)).accepted) throw Error()
    await wait('reply_observed', () => reply)
    write('reply.json', reply)
    write('result.json', { ...report, phase, passed: true })
    return 0
  } catch {
    write('failure.json', { ...report, phase })
    process.stderr.write('LIVE_SERVICE phase=' + phase + '\n')
    return 1
  } finally {
    await channel.close()
  }
}

Promise.resolve().then(options).then(run).then(code => { process.exitCode = code }, () => {
  process.stderr.write('LIVE_SERVICE phase=initialization_failed\n')
  process.exitCode = 1
})
