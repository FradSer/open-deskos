const { parseConversation } = require('./conversation-frame')
const { parseReplyTo } = require('./personal-agent-reply-reference')
const { validOpenUITree, parseReplyPresentation, parseReplyActions } = require('./openui-frame')
/**
 * The Personal Agent frame the Android Shell Host receives.
 *
 * The resident Personal Agent produces every briefing, reply and notification.
 * Android holds no generator, so this projection is the only content that
 * crosses the link. It only includes the fields that the native view reads. An oversized or malformed status degrades to an explicit
 * unavailable state rather than a silently truncated one.
 */

const MAX_PERSONAL_AGENT_FRAME_BYTES = 128 * 1024
const PERSONAL_AGENT_STATES = new Set([
  'idle',
  'recording',
  'starting',
  'sending',
  'transcribing',
  'thinking',
  'unavailable',
  'error',
])

const VOICE_FAILURES = new Set(['microphone','timeout','unavailable','protocol','invalid_audio','cleanup'])
function parseVoiceFailure(status) {
  return status.state === 'error' && VOICE_FAILURES.has(status.voiceFailure) ? status.voiceFailure : undefined
}

// Only a direct owner conversation can offer Stop. Test the original frame
// before removing malformed reply references or private fields.
function canStopTurn(status) {
  return status?.state === 'thinking' && status.stopInput === true && status.replyTo === undefined
    && (status.ownerOnly === undefined || status.ownerOnly === false)
    && typeof status.ownerTurnId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(status.ownerTurnId)
}

function personalAgentUnavailable(message) {
  return { state: 'unavailable', message }
}

const isGmailMessageId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const isCalendarReadingId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)

function parseProposalSources(value) {
  if (!Array.isArray(value) || !value.length || value.length > 8) return null
  const sources = []
  for (const source of value) {
    if (source?.kind === 'gmail' && source.label === 'Gmail' && isGmailMessageId(source.messageId)) {
      sources.push({ kind: 'gmail', label: 'Gmail', messageId: source.messageId })
    } else if (source?.kind === 'calendar' && source.label === 'Calendar' && isCalendarReadingId(source.readingId)) {
      sources.push({ kind: 'calendar', label: 'Calendar', readingId: source.readingId })
    } else return null
  }
  return sources
}

function privateProposal(proposal) {
  if (proposal?.privateData === true || (Array.isArray(proposal?.sources) && proposal.sources.some(source => source?.kind === 'gmail'))) return true
  // An owner-selected reading grants the resident context, not remote display access.
  const ruleId = proposal?.ruleId
  if (proposal?.action !== null || typeof ruleId !== 'string' || !/^intent-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ruleId)
    || !Array.isArray(proposal.evidence)) return false
  const syntheticReading = 'intent.' + ruleId.slice('intent-'.length)
  return proposal.evidence.some(row => typeof row?.readingId === 'string' && row.readingId !== syntheticReading)
}

function readableProposals(value) {
  if (!Array.isArray(value) || value.length > 64) return null
  const kept = []
  for (const p of value) {
    if (!p || typeof p.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(p.id) ||
        typeof p.advice !== 'string' || p.advice.length > 1000 || !['pending', 'ignored', 'expired', 'executing', 'completed', 'unknown'].includes(p.status)) return null
    if (privateProposal(p)) continue
    const row = { id: p.id, status: p.status, advice: p.advice, action: null, confirmation: '', offered: p.offered === true, presented: p.presented === true }
    if (p.sources !== undefined) {
      const sources = parseProposalSources(p.sources)
      if (!sources || p.action !== null) return null
      row.sources = sources
    }
    if (Object.hasOwn(p, 'nextStep')) {
      if (typeof p.nextStep !== 'string' || !p.nextStep.trim() || p.nextStep.length > 240 || /[\x00-\x1f\x7f]/.test(p.nextStep)) return null
      row.nextStep = p.nextStep
    }
    for (const [key, limit] of [['ruleId', 128], ['createdAt', 40], ['completedAt', 40]]) {
      if (typeof p[key] === 'string' && p[key].length <= limit) row[key] = p[key]
    }
    if (['done', 'snooze', 'useful', 'irrelevant', 'incorrect'].includes(p.feedback)) row.feedback = p.feedback
    if (p.feedbackLearning !== undefined) {
      const learning = p.feedbackLearning
      if (!learning || !Number.isSafeInteger(learning.revision) || learning.revision < 1 ||
          !['done', 'snooze', 'useful', 'irrelevant', 'incorrect', 'ignore', 'mute'].includes(learning.decision) ||
          !['queued', 'running', 'applied', 'failed', 'unavailable', 'stale'].includes(learning.status)) return null
      row.feedbackLearning = { revision: learning.revision, decision: learning.decision, status: learning.status }
    }
    if (Number.isFinite(p.snoozedUntil) && p.snoozedUntil >= 0) row.snoozedUntil = p.snoozedUntil
    // The Android host renders the same OpenUI tree as the desk Shell. Reject a
    // malformed tree rather than projecting a proposal it cannot compose.
    if (p.ui !== undefined) {
      if (!validOpenUITree(p.ui)) return null
      row.ui = p.ui
    }
    row.evidence = []
    if (!Array.isArray(p.evidence) || p.evidence.length > 8) return null
    for (const e of p.evidence) {
      if (!e || !['string', 'number', 'boolean'].includes(typeof e.value) || (typeof e.value === 'number' && !Number.isFinite(e.value)) ||
          (typeof e.value === 'string' && e.value.length > 256) || !['readingId', 'field', 'state', 'measuredAt'].every(key => typeof e[key] === 'string' && e[key].length <= 256)) return null
      const item = Object.fromEntries(['readingId', 'field', 'value', 'state', 'measuredAt'].map(key => [key, e[key]]))
      if (typeof e.ruleId === 'string' && e.ruleId.length <= 128) item.ruleId = e.ruleId
      row.evidence.push(item)
    }
    kept.push(row)
  }
  return kept
}

function parseNotifications(notices) {
  return notices
    .filter(item => typeof item?.id === 'string' && typeof item.message === 'string')
    .map(({ id, message }) => ({ id, message }))
}

function projectPersonalAgentFrame(status) {
  if (!status || typeof status !== 'object' || !PERSONAL_AGENT_STATES.has(status.state)) {
    return personalAgentUnavailable('Personal Agent state unavailable')
  }
  const frame = { state: status.state, voiceInput: false }
  if (status.replyActions !== undefined) frame.replyActions = parseReplyActions(status)
  const ownerOnly = status.ownerOnly === true
  const voiceFailure = parseVoiceFailure(status)
  if (voiceFailure) frame.voiceFailure = voiceFailure
  for (const key of ['transcript', 'message', 'proposalError']) {
    if ((!ownerOnly || key === 'proposalError') && typeof status[key] === 'string') frame[key] = status[key]
  }
  for (const key of ['ownerTurnId', 'threadId']) {
    if (!ownerOnly && typeof status[key] === 'string' && (key === 'threadId' ? /^[a-f0-9]{64}$/.test(status[key]) : /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(status[key]))) frame[key] = status[key]
  }
  if (!ownerOnly && status.replyTo !== undefined && parseReplyTo(status.replyTo)) frame.replyTo = parseReplyTo(status.replyTo)
  const conversation = parseConversation(status.conversation)
  if (conversation) frame.conversation = conversation
  for (const key of ['textInput', 'replyInput']) if (typeof status[key] === 'boolean') frame[key] = status[key]
  if (status.judgment && typeof status.judgment === 'object') {
    frame.judgment = {}
    for (const key of ['status', 'provider', 'model']) if (typeof status.judgment[key] === 'string' && status.judgment[key].length <= 256) frame.judgment[key] = status.judgment[key]
  }
  if (!ownerOnly && Array.isArray(status.notifications)) frame.notifications = parseNotifications(status.notifications)
  for (const key of ['briefing', 'agents', 'remote']) {
    if (status[key] && typeof status[key] === 'object') frame[key] = status[key]
  }
  if (Array.isArray(status.proposals) || status.proposalCapabilities !== undefined) {
    const proposals = readableProposals(status.proposals ?? [])
    const readable = proposals !== null && (status.proposalCapabilities === undefined || status.proposalCapabilities?.read === true)
    frame.proposalCapabilities = { read: readable, respond: false, acknowledge: false }
    frame.proposals = readable ? proposals : []
    // A private-only update must not announce a suggestion on the remote display.
    const omittedPrivate = Array.isArray(status.proposals) && status.proposals.some(privateProposal)
    frame.proposalPopup = readable && status.proposalPopup === true
      && (!omittedPrivate || proposals.some(p => p.status === 'pending' && p.offered && !p.presented))
    frame.proposalInteraction = readable && status.proposalInteraction === true
    frame.proposalRecovery = readable && status.proposalRecovery === true
    frame.proposalHiddenCount = Number.isSafeInteger(status.proposalHiddenCount) && status.proposalHiddenCount >= 0 ? status.proposalHiddenCount : 0
  }
  const fits = () => Buffer.byteLength(JSON.stringify(frame), 'utf8') <= MAX_PERSONAL_AGENT_FRAME_BYTES
  const replyPresentation = parseReplyPresentation(status)
  if (replyPresentation) frame.replyPresentation = replyPresentation
  if (fits()) return frame
  for (const turn of conversation?.turns ?? []) {
    if (!turn.replyPresentation) continue
    delete turn.replyPresentation
    if (fits()) return frame
  }
  if (replyPresentation) {
    delete frame.replyPresentation
    if (fits()) return frame
  }
  return personalAgentUnavailable('Personal Agent state exceeded its bound')
}

// Adapted from yetone/alma electron/tools/askUserQuestion.ts and
// electron/acp-ask-user-question.ts at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b.
// See ../../../integrations/personal-agent/src/agent-tasks/ALMA-LICENSE.
// The label is for display. Only a listed handle can answer a question.
const optionHandle = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value)
function placeQuestion(header, places) {
  if (!Array.isArray(places) || places.length > 8 || !places.every(p => optionHandle(p?.handle) && typeof p.name === 'string')
    || new Set(places.map(p => p.handle)).size !== places.length) return null
  return {
    header, question: `Choose ${header.toLowerCase()}`,
    options: places.map(p => ({
      value: p.handle, label: p.name.slice(0, 256),
      description: [p.city, p.address].filter(s => typeof s === 'string').join(' ').slice(0, 336),
    })),
  }
}

function projectOwnerProposal(raw) {
  if (!raw || typeof raw !== 'object') return raw
  // Discard untrusted controls, including any embedded in a stored record.
  const { questionForm, continuation, preview, ridePreview, rideStartAvailable, rideEstimateAvailable,
    rideContinued, rideStartLabel, rideEstimateLabel, ...proposal } = raw
  if (proposal.action !== null || !['pending', 'expired'].includes(proposal.status)) return proposal
  let scheduled = false
  if (/^intent-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(proposal.ruleId)) {
    try { scheduled = JSON.parse(proposal.ruleVersion)?.scheduledRide === true } catch { /* No host binding. */ }
  }
  if (scheduled) {
    if (rideContinued === true) proposal.continuation = { completed: true }
    else if (rideStartAvailable === true) proposal.continuation = { id: 'ride-start', decision: 'ride_start', label: rideStartLabel || 'Ride' }
    else if (rideEstimateAvailable === true) proposal.continuation = { id: 'ride-estimate', decision: 'ride_estimate', label: rideEstimateLabel || 'Check current estimate' }
    return proposal
  }

  if (!ridePreview || !optionHandle(ridePreview.handle) || !Number.isFinite(ridePreview.expiresAt)) return proposal
  const { handle, expiresAt, from, to, sandbox, items } = ridePreview
  const questions = [placeQuestion('Pickup', from), placeQuestion('Destination', to)]
  if (questions.some(q => !q)) return proposal
  const actions = []
  if (proposal.status === 'pending' && questions.every(q => q.options.length)) {
    actions.push({ id: 'ride-quote', label: 'Get current quote', command: '查看报价', needsAnswers: true, sent: 'Quote requested.' })
  }
  actions.push({ id: 'ride-refresh', label: 'Refresh preview', command: '刷新行程', sent: 'Refresh requested.' })
  proposal.questionForm = { handle, expiresAt, questions, actions,
    ...(sandbox === true ? { notice: { caption: 'Sandbox preview', detail: 'Sandbox preview, so no real trip.' } } : {}) }
  if (!proposal.ui) {
    const route = questions.map(q => q.options.length === 1 ? q.options[0].label : 'Choose a place').join(' → ')
    const readings = (Array.isArray(items) ? items : []).slice(0, 16)
      .filter(item => typeof item?.productName === 'string' && typeof item.priceText === 'string')
      .map(item => ({ type: 'Reading', props: { label: item.productName.slice(0, 256), value: item.priceText.slice(0, 256) } }))
    proposal.ui = { type: 'Suggestion', props: {}, children: [
      { type: 'Heading', props: { value: route } },
      ...(readings.length ? [{ type: 'Readings', props: {}, children: readings }] : []),
    ] }
  }
  return proposal
}

/** Only the trusted local Shell receives interactive questions. Link uses its own read-only projection. */
function projectConversationFrame(status) {
  if (!Array.isArray(status?.proposals)) return status
  return { ...status, proposals: status.proposals.map(projectOwnerProposal) }
}

module.exports = {
  canStopTurn,
  projectConversationFrame,
  projectPersonalAgentFrame,
  parseProposalSources,
  isGmailMessageId,
  parseVoiceFailure,
  parseNotifications,
  parseReplyPresentation,
  MAX_PERSONAL_AGENT_FRAME_BYTES,
  PERSONAL_AGENT_STATES,
}
