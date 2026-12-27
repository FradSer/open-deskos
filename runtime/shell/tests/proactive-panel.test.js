const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { projectConversationFrame } = require('../src/personal-agent-frame')

test('the composer keeps voice and keyboard controls while suggestions use the conversation', () => {
  let page, markup
  const captured = new Error('Mounted markup captured')
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/plugins/personal-agent.js'), 'utf8'), {
    window: { odkPlugins: { register: value => { page = value } } } },
  )
  assert.throws(() => page.mount({ set innerHTML(value) { markup = value; throw captured } }, {}), error => error === captured)
  const notice = markup.indexOf('class="agent-input-notice"')
  const controls = markup.indexOf('class="agent-input-row"')
  const form = markup.match(/<form class="agent-composer"[\s\S]*?<\/form>/)?.[0]
  assert.ok(notice >= 0 && controls > notice, 'delivery and recovery notices stay above the controls row')
  assert.ok(form?.includes('class="agent-mic"') && form.includes('<textarea') && form.includes('class="agent-keys"'))
  assert.ok(!form.includes('agent-suggestions') && !form.includes('agent-composer-controls'), 'recommendations and extra wrappers stay out of the input')
  assert.ok(!form.includes('class="agent-command-toggle"') && !markup.includes('class="agent-pi-command"'), 'no command button or separate dropdown remains in the composer')
  assert.ok(!markup.includes('agent-command-popup') && !markup.includes('aria-haspopup'), 'the composer contains no popup entry point')
})

class Element {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.children = []; this.hidden = false; this.dataset = {}; this.style = {}; this.events = {}; this.attributes = {}; this.textContent = ''; this.scrollTop = 0; this.isConnected = true }
  append(...nodes) { for (const node of nodes) { this.children.push(node); node.parent = this } }
  appendChild(node) { this.append(node); return node }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes) }
  addEventListener(name, cb) { this.events[name] = cb }
  setAttribute(name, value) { this.attributes[name] = value }
  contains(node) { return this === node || this.children.some(child => child.contains(node)) }
  focus() { this.focused = true }
  querySelector(selector) { const action = /^\[data-proposal-action="([^"]+)"\]$/.exec(selector); return this.selectors?.[selector] ?? this.children.find(child => action ? child.dataset.proposalAction === action[1] : child.className?.split(/\s+/).includes(selector.slice(1))) ?? this.children.map(child => child.querySelector(selector)).find(Boolean) ?? null }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1) }
  scrollBy() {}
  async click() { await this.events.click?.() }
}
function fixture({ readiness = false, hidden = false, startTime = Date.now() } = {}) {
  let now = startTime
  let timerId = 0
  const timers = new Map()
  class Clock extends Date { static now() { return now } }
  const surface = new Element(); surface.hidden = true
  const content = new Element()
  const local = new Element('textarea'), commands = [], ready = [], events = {}, observers = [], markdown = []
  const document = { hidden, visibilityState: hidden ? 'hidden' : 'visible', addEventListener(name, cb) { events[name] = cb }, removeEventListener() {}, querySelector: () => null, getElementById: () => surface, activeElement: local, body: { children: [local, surface, content] }, createElement: tag => new Element(tag) }
  const window = { odkPersonalAgent: { proposalCommand: async command => { commands.push(command); return { accepted: true } } },
    odkPersonalAgentReply: { render: (target, message) => { markdown.push({ target, message }); target.textContent = message } } }
  if (readiness) window.odkPersonalAgent.consumerReady = id => { ready.push(id); return Promise.resolve({ accepted: true }) }
  let sequence = 0
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/core/personal-agent-suggestions.js'), 'utf8'), {
    window, document, crypto: { randomUUID: () => `11111111-1111-4111-8111-${String(++sequence).padStart(12, '0')}` }, console, Date: Clock,
    setTimeout(callback, delay) { timers.set(++timerId, { callback, at: now + delay }); return timerId },
    clearTimeout(id) { timers.delete(id) },
    IntersectionObserver: class { constructor(callback) { this.callback = callback; this.nodes = new Set(); observers.push(this) } observe(node) { this.nodes.add(node) } disconnect() { this.nodes.clear() } unobserve(node) { this.nodes.delete(node) } },
  })
  // The identity capsule owns state text; record every report so tests can assert it.
  const states = []
  const record = value => { states.push(value || { caption: '', detail: '' }); return value }
  const originalMount = window.odkPersonalAgentSuggestions.mount
  window.odkPersonalAgentSuggestions.mount = (...args) => originalMount(args[0], { ...(args[1] || {}), onState: record })
  const controller = window.odkPersonalAgentSuggestions.mount(content, { focusInput: () => local.focus() })
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/core/openui-dom.js'), 'utf8'),
    { window, document, console })
  const render = status => controller.update(projectConversationFrame(status))

  return { controller, surface, content, local, commands, ready, render, window, events, document, observers, states, markdown,
    state() { return states.at(-1) || { caption: '', detail: '' } },
    advance(ms) {
      now += ms
      for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.callback()
    },
    visible(node, ratio = 1, { height = 44, viewportHeight = 200 } = {}) { for (const observer of observers) if (observer.nodes.has(node)) observer.callback([{ target: node, isIntersecting: ratio > 0, intersectionRatio: ratio, boundingClientRect: { width: 100, height }, rootBounds: { width: 100, height: viewportHeight }, intersectionRect: { width: ratio > 0 ? 100 : 0, height: height * ratio } }]) } }
}
const proposal = () => ({ id: 'e311a280-c0b9-4411-96cd-4e1e92385349', ruleId: 'dry', status: 'pending', offered: true, presented: false, confirmation: '记住 watering：检查盆土', advice: '<script>不可信文本</script>', action: { tool: 'memory_update' }, evidence: [{ readingId: 'hydra', field: 'soil', value: 10, state: 'live', measuredAt: '2026-10-02T10:00:00Z' }] })
const flatten = node => [node, ...node.children.flatMap(flatten)]
test('incoming recommendations are individual Personal Agent conversation messages', () => {
  const f = fixture()
  f.render({ state: 'idle', proposals: [proposal()], proposalPopup: true })
  const message = f.content.querySelector('.agent-message')
  assert.ok(message?.className.includes('agent-message-assistant'))
  assert.ok(message.querySelector('.agent-message-bubble')?.querySelector('.personal-agent-proposal-advice'))
  assert.ok(message.querySelector('.personal-agent-proposal-actions'))
  assert.equal(f.surface.hidden, true, 'Recommendations do not open a popup')
  assert.equal(f.document.activeElement, f.local, 'Incoming recommendations preserve input focus')
})
test('a sourced recommendation offers one bound review action without a source disclosure', async () => {
  const f = fixture(), p = { ...proposal(), action: null, confirmation: '', sources: [
    { kind: 'gmail', label: 'Gmail', messageId: 'a123' },
    { kind: 'calendar', label: 'Calendar', readingId: 'calendar.events' },
    { kind: 'gmail', label: 'Gmail', messageId: 'b234' },
  ] }
  const opened = []
  f.window.odkPersonalAgent.openProposalGmail = async (...args) => { opened.push(args); return true }
  f.render({ state: 'idle', proposals: [p] })
  const byAction = action => flatten(f.content).find(node => node.dataset.proposalAction === action)
  assert.equal(f.content.querySelector('.personal-agent-proposal-sources'), null)
  assert.equal(flatten(f.content).some(node => node.textContent === 'Calendar'), false)
  const primary = flatten(f.content).filter(node => node.className === 'personal-agent-proposal-primary')
  assert.equal(primary.length, 1)
  assert.equal(primary[0].dataset.proposalAction, 'open-gmail')
  assert.equal(byAction('execute'), undefined)
  assert.ok(byAction('snooze'))
  await byAction('open-gmail').click()
  assert.deepEqual(opened, [[p.id, 'a123']])
  assert.deepEqual(f.commands, [])
  await byAction('ignore').click()
  assert.equal(f.commands[0]?.decision, 'ignore')
})
test('read-only Intent advice omits evidence disclosures and raw source identifiers', () => {
  const f = fixture(), p = { ...proposal(), ruleId: 'intent-f34352ab-094e-4efa-aa9e-cbe5ad904351', action: null,
    confirmation: '', nextStep: 'Take a coat.', evidence: [
      { readingId: 'odk.tile.weather', field: 'temperatureC', value: 5, state: 'live', measuredAt: '2026-11-06T08:30:00Z' },
      { readingId: 'intent.f34352ab-094e-4efa-aa9e-cbe5ad904351', field: 'wish', value: 'Private wish context', state: 'live', measuredAt: '2026-11-06T08:30:00Z' },
      { readingId: 'odk.tile.weather', field: 'digest', value: 'a'.repeat(64), state: 'live', measuredAt: '2026-11-06T08:30:00Z' },
    ] }
  f.render({ state: 'idle', proposals: [p] })
  assert.equal(f.content.querySelector('.personal-agent-proposal-evidence'), null)
  const shown = flatten(f.content).map(node => node.textContent).join(' ')
  assert.doesNotMatch(shown, /Source evidence|odk\.tile\.weather|temperatureC|2026-11-06|Private wish context/)
  assert.equal(f.content.querySelector('.personal-agent-proposal-next-step').textContent, 'Take a coat.')
  assert.equal(flatten(f.content).some(node => ['execute', 'open-gmail', 'ride-quote'].includes(node.dataset.proposalAction)), false)
  assert.deepEqual(f.commands, [])

  f.render({ state: 'idle', proposals: [{ ...p, presented: true }] })
  assert.equal(f.content.querySelector('.personal-agent-proposal-evidence'), null)
})

test('a generated scheduled ride has one next step with or without a fresh preview', async () => {
  const f = fixture()
  const nextStep = '查看前往健身房的最新行程方案。'
  const p = { ...proposal(), ruleId: 'intent-f34352ab-094e-4efa-aa9e-cbe5ad904351',
    ruleVersion: JSON.stringify({ scheduledRide: true }), action: null, confirmation: '',
    advice: '午间健身计划可以查看。', nextStep,
    ui: { type: 'Suggestion', props: {}, children: [
      { type: 'Advice', props: { text: '午间健身计划可以查看。' }, children: [] },
      { type: 'OwnerStep', props: { text: nextStep }, children: [] },
    ] },
    ridePreview: { handle: 'preview-handle', expiresAt: Date.now() + 60000, from: [], to: [],
      items: [{ productName: 'Fixture ride', priceText: '20' }] },
  }
  f.render({ state: 'idle', proposals: [p] })
  const nodes = flatten(f.content)
  assert.deepEqual(nodes.filter(n => n.className === 'personal-agent-proposal-next-step').map(n => n.textContent), [nextStep])
  assert.equal(f.content.querySelector('.personal-agent-preview-fields'), null)
  assert.equal(nodes.some(n => n.textContent === 'Get current quote'), false)

  f.render({ state: 'idle', proposals: [{ ...p, status: 'expired', ridePreview: undefined, rideEstimateAvailable: true, rideEstimateLabel: '查询最新预估价' }] })
  const steps = flatten(f.content).filter(node => node.className?.split(/\s+/).includes('personal-agent-proposal-next-step'))
  assert.equal(steps.length, 1)
  assert.equal(steps[0].tagName, 'BUTTON')
  assert.equal(steps[0].textContent, '查询最新预估价')
  await steps[0].click()
  assert.deepEqual(JSON.parse(JSON.stringify(f.commands)), [{ type: 'proposal_respond', id: p.id, decision: 'ride_estimate' }])
  assert.equal(f.content.querySelector('[data-proposal-action="confirm"]'), null)
  assert.doesNotMatch(f.state().caption, /expired/i)
})

test('an owner-only estimate stays in its reminder, replaces earlier prices and expires locally', () => {
  const now = Date.now(), f = fixture({ startTime: now })
  f.window.odkOpenUIDOM = require('../src/renderer/core/openui-dom.js')
  const p = { ...proposal(), ruleId: 'intent-f34352ab-094e-4efa-aa9e-cbe5ad904351',
    ruleVersion: JSON.stringify({ scheduledRide: true }), action: null, confirmation: '',
    status: 'expired', rideEstimateAvailable: true, nextStep: 'Check the estimate' }
  const openUI = value => ({ text: 'Estimate', ui: { type: 'Suggestion', props: {},
    children: [{ type: 'Readings', props: {}, children: [
      { type: 'Reading', props: { label: 'Standard', value }, children: [] },
    ] }] } })
  const frame = { state: 'idle', ownerOnly: true, proposals: [p],
    proposalReply: { id: p.id, expiresAt: now + 30000, validUntil: 'Valid until 12:00' } }
  const price = () => f.content.querySelector('.personal-agent-proposal-reply')?.querySelector('.personal-agent-preview-value')?.textContent
  f.render({ ...frame, replyPresentation: openUI('20') })
  assert.equal(price(), '20')
  f.render({ ...frame, replyPresentation: openUI('21') })
  assert.equal(price(), '21')
  assert.equal(flatten(f.content).filter(n => n.className === 'personal-agent-proposal-reply').length, 1)
  f.render({ state: 'idle', proposals: [p] })
  assert.equal(price(), '21', 'Another turn leaves the valid estimate attached')
  f.advance(30001)
  assert.equal(price(), undefined, 'Expiry clears the price without another status update')
  assert.equal(f.content.querySelector('[data-proposal-action="ride-estimate"]').disabled, false)
  assert.doesNotMatch(f.state().caption, /expired/i)
  f.render({ state: 'unavailable' })
  assert.equal(f.content.querySelector('.personal-agent-proposal-reply'), null)
})

for (const decision of ['ignore', 'mute']) test('read-only Intent ' + decision + ' sends one exact reminder response without conflicting commands', async () => {
  const f = fixture(), p = { ...proposal(), ruleId: 'intent-f34352ab-094e-4efa-aa9e-cbe5ad904351', action: null, confirmation: '' }
  const render = extra => f.render({ state: 'idle', proposals: [p], ...extra })
  render()
  const buttons = () => flatten(f.content).filter(node => node.tagName === 'BUTTON')
  assert.deepEqual(buttons().map(node => node.textContent), ['Later', 'Ignore', 'Pause reminder'])
  const control = buttons().find(node => node.dataset.proposalAction === decision)
  await control.click()
  await control.click()
  await buttons().find(node => node.dataset.proposalAction === (decision === 'ignore' ? 'mute' : 'ignore')).click()
  render({ proposals: [{ ...p, presented: true }] })
  await buttons().find(node => node.dataset.proposalAction === decision).click()
  assert.equal(f.commands.length, 1)
  assert.equal(f.commands[0].id, p.id)
  assert.equal(f.commands[0].decision, decision)
  render({ proposals: [{ ...p, status: 'ignored' }] })
  assert.equal(f.content.querySelector('.personal-agent-proposal'), null)
  await control.click()
  assert.equal(f.commands.length, 1, 'Detached controls cannot send feedback')
  render({ proposalCapabilities: { read: true, respond: false, acknowledge: false } })
  assert.equal(buttons().length, 0)
})
test('a confirmed Intent snooze releases feedback controls when the same reminder returns', async () => {
  const f = fixture(), p = { ...proposal(), ruleId: 'intent-f34352ab-094e-4efa-aa9e-cbe5ad904351', action: null, confirmation: '' }
  const render = value => f.render({ state: 'idle', proposals: [value] })
  const control = action => flatten(f.content).find(node => node.dataset.proposalAction === action)
  render(p)
  await control('snooze').click()
  render({ ...p, offered: false, presented: false, feedback: 'snooze', snoozedUntil: Date.now() + 60000 })
  assert.equal(f.content.querySelector('.personal-agent-proposal'), null)
  f.advance(60000)
  render({ ...p, feedback: 'snooze' })
  assert.equal(control('ignore').disabled, false)
  await control('ignore').click()
  assert.deepEqual(f.commands.map(command => command.decision), ['snooze', 'ignore'])
})
test('a pre-delivery refusal releases Intent feedback while an ambiguous response remains reserved', async () => {
  const f = fixture(), p = { ...proposal(), ruleId: 'intent-f34352ab-094e-4efa-aa9e-cbe5ad904351', action: null, confirmation: '' }
  let accepted = false
  f.window.odkPersonalAgent.proposalCommand = async command => { f.commands.push(command); if (accepted) throw Error('Lost transport receipt'); return { accepted } }
  f.render({ state: 'idle', proposals: [p] })
  const pause = () => flatten(f.content).find(node => node.dataset.proposalAction === 'mute')
  await pause().click()
  assert.equal(pause().disabled, false)
  accepted = true
  await pause().click()
  await pause().click()
  assert.equal(f.commands.length, 2)
})
test('recommendations preserve the draft and selection during arrival and feedback updates', () => {
  const f = fixture(), p = proposal()
  f.local.value = 'A draft with 未完成输入'; f.local.selectionStart = 4; f.local.selectionEnd = 9
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  f.render({ state: 'idle', proposals: [{ ...p, feedback: 'useful' }], proposalPopup: false })
  assert.equal(f.local.value, 'A draft with 未完成输入')
  assert.equal(f.local.selectionStart, 4); assert.equal(f.local.selectionEnd, 9)
  assert.equal(f.document.activeElement, f.local)
  assert.equal(f.surface.hidden, true)
})
test('confirmation metadata updates do not steal focus from the message draft', async () => {
  const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note' }
  f.render({ state: 'idle', proposals: [p] })
  await flatten(f.content).find(n => n.dataset.proposalAction === 'execute').click()
  assert.equal(flatten(f.content).find(n => n.dataset.proposalAction === 'confirm').focused, true)
  f.document.activeElement = f.local
  f.render({ state: 'idle', proposals: [{ ...p, presented: true }] })
  assert.equal(flatten(f.content).find(n => n.dataset.proposalAction === 'confirm').focused, undefined)
  assert.equal(f.document.activeElement, f.local)
})
test('page replacement retains uncertain execution reservations and releases old controls', async () => {
  const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note' }
  f.window.odkPersonalAgent.proposalCommand = async command => { f.commands.push(command); throw Error('Receipt lost') }
  f.render({ state: 'idle', proposals: [p] })
  const later = flatten(f.content).find(n => n.dataset.proposalAction === 'snooze')
  await flatten(f.content).find(n => n.dataset.proposalAction === 'execute').click()
  await flatten(f.content).find(n => n.dataset.proposalAction === 'confirm').click()
  await f.controller.destroy()
  await later.click()
  const replacement = f.window.odkPersonalAgentSuggestions.mount(f.content)
  replacement.update(projectConversationFrame({ state: 'idle', proposals: [p] }))
  assert.equal(flatten(f.content).find(n => n.dataset.proposalAction === 'execute').disabled, true)
  assert.equal(f.commands.length, 1)
  assert.match(f.state().detail, /do not repeat an uncertain action/)
  await replacement.destroy()
})
test('a released page cannot recreate confirmation through a detached execution control', async () => {
  const f = fixture(), p = proposal()
  f.render({ state: 'idle', proposals: [p] })
  const article = f.content.querySelector('.personal-agent-proposal')
  const execute = flatten(article).find(n => n.dataset.proposalAction === 'execute')
  await f.controller.destroy()
  await execute.click()
  const confirmation = flatten(article).find(n => n.dataset.proposalAction === 'confirm')
  await confirmation?.click()
  assert.equal(f.commands.length, 0)
  assert.equal(confirmation, undefined)
})
test('optional readiness failures cannot prevent the input surface from mounting or releasing', async () => {
  const f = fixture({ readiness: true })
  await f.controller.destroy()
  f.window.odkPersonalAgent.consumerReady = () => { throw Error('Unavailable optional readiness') }
  const replacement = f.window.odkPersonalAgentSuggestions.mount(f.content)
  replacement.update({ state: 'idle', proposals: [proposal()] })
  assert.ok(f.content.querySelector('.personal-agent-proposal-advice'))
  f.document.visibilityState = 'hidden'; f.events.visibilitychange()
  await replacement.destroy()
  assert.equal(f.content.children.length, 0)
})
test('an unavailable command bridge preserves readable advice without response controls', async () => {
  const f = fixture()
  await f.controller.destroy()
  const replacement = f.window.odkPersonalAgentSuggestions.mount(f.content, { api: {} })
  replacement.update({ state: 'idle', proposals: [{ ...proposal(), nextStep: 'Save the watering note' }], proposalCapabilities: { read: true, respond: true, acknowledge: true } })
  assert.ok(f.content.querySelector('.personal-agent-proposal-advice'))
  assert.equal(flatten(f.content).some(n => n.tagName === 'BUTTON'), false)
  assert.match(f.state().detail, /read-only/i)
  await replacement.destroy()
})
test('resident feedback learning stays on the wire without adding message controls', () => {
  const { projectPersonalAgentFrame } = require('../src/personal-agent-frame')
  for (const status of ['queued', 'running', 'applied', 'failed', 'unavailable', 'stale']) {
    const p = { ...proposal(), feedback: 'useful', feedbackLearning: { revision: 1, decision: 'useful', status } }
    const f = fixture()
    f.render({ state: 'idle', proposals: [p] })
    assert.equal(f.content.querySelector('.personal-agent-proposal-memory'), null, 'learning status is not a message control')
    assert.equal(flatten(f.content).some(node => /Feedback saved\./.test(node.textContent || '')), false)
    assert.equal(projectPersonalAgentFrame({ state: 'idle', proposals: [p] }).proposals[0].feedbackLearning.status, status)
  }
})

test('a desk-projected next step stays readable on the read-only Android surface', () => {
  const { projectPersonalAgentFrame } = require('../src/personal-agent-frame')
  const p = { ...proposal(), advice: 'Keep a soil inspection note.', nextStep: 'Save a soil inspection note' }
  const frame = projectPersonalAgentFrame({ state: 'idle', proposals: [p], proposalPopup: true, proposalCapabilities: { read: true, respond: true, acknowledge: true } })
  const f = fixture()
  f.render(frame)
  assert.ok(flatten(f.content).some(n => n.className === 'personal-agent-proposal-next-step' && n.textContent === p.nextStep))
  assert.equal(f.state().caption, 'Read-only preview')
  assert.ok(!f.state().detail.includes('Earlier suggestion'))
  assert.equal(flatten(f.content).filter(n => n.tagName === 'BUTTON' && n.dataset.proposalAction).length, 0)
  assert.ok(!flatten(f.content).some(n => n.className === 'personal-agent-proposal-confirm'))
  f.visible(f.content.querySelector('.personal-agent-proposal-advice'))
  assert.equal(f.commands.length, 0)
})
test('advice renders through the safe shared Markdown renderer, not raw textContent', () => {
  const f = fixture(), p = { ...proposal(), advice: 'Gmail 连接状态：**未配置**。' }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const advice = f.content.querySelector('.personal-agent-proposal-advice')
  assert.ok(advice)
  const call = f.markdown.find(entry => entry.target === advice)
  assert.ok(call, 'advice must go through odkPersonalAgentReply.render')
  assert.equal(call.message, 'Gmail 连接状态：**未配置**。')
})

test('technical advice remains private and cannot acknowledge an unread original', () => {
  const f = fixture(), p = { ...proposal(), action: null, advice: `Inspect expectedSHA256 ${'a'.repeat(64)}` }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  assert.equal(f.content.querySelector('.personal-agent-proposal-sources'), null)
  assert.ok(!flatten(f.content).some(n => n.textContent.includes('a'.repeat(64))))
  f.visible(f.content.querySelector('.personal-agent-proposal-advice'))
  assert.equal(f.commands.length, 0)
})

for (const revoked of [{ state: 'unavailable' }, { state: 'idle', proposalCapabilities: { read: false, respond: false, acknowledge: false } }]) {
test(`suggestion ${revoked.state === 'unavailable' ? 'provider' : 'read capability'} withdrawal clears old content and observers`, () => {
  const f = fixture(), p = proposal()
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const section = f.content.querySelector('.personal-agent-proposals')
  const advice = flatten(section).find(node => node.className === 'personal-agent-proposal-advice')
  assert.ok(advice)
  f.render(revoked)
  assert.equal(f.content.querySelector('.personal-agent-proposal'), null)
  assert.equal(f.surface.hidden, true)
  assert.ok(f.observers.every(observer => observer.nodes.size === 0))
  f.render({ state: 'starting' })
  assert.equal(f.content.querySelector('.personal-agent-proposal'), null, 'legacy replacement status cannot revive the withdrawn view')
  f.visible(advice)
  assert.equal(f.commands.length, 0)
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const current = f.content.querySelector('.personal-agent-proposal-advice')
  assert.notEqual(current, advice)
  f.visible(current)
  assert.deepEqual(f.commands.map(command => command.type), ['proposal_presented'])
})
}

test('a withdrawn provider command cannot overwrite replacement suggestion feedback', async () => {
  const f = fixture(), p = { ...proposal(), action: null, confirmation: '' }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  let reject
  f.window.odkPersonalAgent.proposalCommand = () => new Promise((_resolve, fail) => { reject = fail })
  const pending = flatten(f.content).find(node => node.tagName === 'BUTTON' && node.textContent === 'Later').click()
  f.render({ state: 'unavailable' })
  f.render({ state: 'idle', proposals: [{ ...p, id: '11111111-1111-4111-8111-111111111111', advice: 'Current provider suggestion' }], proposalPopup: true })
  reject(Error('Withdrawn provider failure'))
  await pending
  assert.ok(!/not delivered|generation_unavailable|do not repeat/.test(f.state().detail))
  assert.ok(flatten(f.content).some(node => node.textContent === 'Current provider suggestion'))
})

test('composer recommendations preserve local focus and input authority without a popup', () => {
  const f = fixture(); f.render({ state: 'idle', proposals: [proposal()], proposalPopup: true })
  assert.equal(f.surface.hidden, true)
  assert.equal(f.content.hidden, false)
  assert.equal(f.local.inert, undefined); assert.equal(f.document.activeElement, f.local)
  assert.equal(f.commands.length, 0)
  f.visible(f.content.querySelector('.personal-agent-proposal-advice'))
  assert.equal(f.commands[0].type, 'proposal_presented')
  assert.ok(flatten(f.content).some(n => n.textContent === '<script>不可信文本</script>'))
})

test('touch acceptance shows the exact phrase before a separate confirmation', async () => {
  const f = fixture(); const p = proposal(); f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const buttons = flatten(f.content).filter(n => n.tagName === 'BUTTON')
  await buttons.find(n => n.textContent === 'Run action').click()
  assert.equal(f.commands.filter(c => c.type === 'proposal_respond').length, 0)
  await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation).click()
  assert.equal(f.commands.at(-1).confirmation, p.confirmation)
})
test('expiry removes execution and status cannot open a recommendation popup', () => {
  const f = fixture(); f.render({ state: 'idle', proposals: [proposal()], proposalPopup: false })
  assert.equal(f.surface.hidden, true)
  f.render({ state: 'idle', proposals: [{ ...proposal(), status: 'expired' }], proposalPopup: true })
  assert.ok(!flatten(f.content).some(n => n.dataset.proposalAction === 'execute'))
  f.render({ state: 'recording' })
  assert.equal(f.surface.hidden, true)
})
test('a recovered service error clears without replacing the same suggestion controls', () => {
  const f = fixture(), status = { state: 'idle', proposals: [proposal()], proposalHiddenCount: 1, proposalPopup: true }
  f.render({ ...status, proposalError: 'generation_unavailable' })
  assert.equal(f.state().detail, 'generation_unavailable')
  const section = f.content.children[0], controls = flatten(section).filter(n => n.tagName === 'BUTTON')
  f.render({ ...status, proposalPopup: false })
  assert.equal(f.state().detail, '')
  assert.equal(f.content.children[0], section)
  assert.deepEqual(flatten(section).filter(n => n.tagName === 'BUTTON'), controls)
  assert.equal(f.content.hidden, false)
  assert.equal(f.surface.hidden, true)
  f.render({ ...status, proposalError: 'checkpoint_failed' })
  assert.equal(f.state().detail, 'checkpoint_failed')
})

test('unchanged service status preserves an uncertain command warning and prevents retry', async () => {
  const f = fixture(), p = proposal(), status = { state: 'idle', proposals: [p], proposalHiddenCount: 0, proposalPopup: true }
  f.render(status)
  f.window.odkPersonalAgent.proposalCommand = async command => { f.commands.push(command); throw Error('Controlled offline delivery failure') }
  await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Run action').click()
  const confirmation = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation)
  await confirmation.click()
  assert.match(f.state().detail, /not delivered.*do not repeat an uncertain action/)
  assert.equal(confirmation.disabled, true)
  const count = f.commands.length
  f.render({ ...status, proposalPopup: false, proposalError: 'generation_unavailable' })
  f.render({ ...status, proposalPopup: false })
  assert.match(f.state().detail, /not delivered.*do not repeat an uncertain action/)
  assert.equal(confirmation.disabled, true)
  assert.equal(flatten(f.content).find(n => n.dataset.proposalAction === 'execute').disabled, true)
  assert.equal(f.commands.length, count)
})

test('ride details are read-only and explicit endpoint selection enters the ordinary owner channel', async () => {
  const f = fixture(), turns = []
  f.window.odkPersonalAgent.sendText = async text => { turns.push(text); return { accepted: true } }
  const ride = { ...proposal(), action: null, confirmation: '', ridePreview: { handle: 'preview-handle', status: 'choose_places', sandbox: true, expiresAt: Date.now() + 60000, measuredAt: new Date().toISOString(), from: [{ handle: 'from-a', name: '<script>起点甲</script>', city: '测试市', address: '测试路' }, { handle: 'from-b', name: '起点乙', city: '测试市' }], to: [{ handle: 'to-a', name: '终点', city: '测试市' }] } }
  f.render({ state: 'idle', proposals: [ride], proposalPopup: true })
  assert.equal(f.content.querySelector('.personal-agent-preview-fields').hidden, true);  assert.equal(turns.length, 0); assert.equal(f.commands.filter(c => c.type === 'proposal_respond').length, 0)
  assert.match(f.state().detail, /Sandbox preview, so no real trip\./)
  assert.ok(flatten(f.content).some(n => n.textContent.includes('<script>起点甲</script>')))
  const selects = flatten(f.content).filter(n => n.tagName === 'SELECT')
  const quote = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Get current quote')
  await quote.click(); assert.equal(turns.length, 0, 'ambiguous pickup must not default to the first place')
  selects[0].value = 'from-b'; selects[1].value = 'to-a'; await quote.click()
  assert.equal(turns[0], '查看报价 preview-handle from-b to-a'); assert.equal(quote.disabled, true)
  f.render({ state: 'idle', proposals: [{ ...ride, ridePreview: { ...ride.ridePreview, expiresAt: 0 } }], proposalPopup: true })
  const expired = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Get current quote')
  assert.equal(expired, undefined)
  const refresh = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Refresh preview')
  assert.ok(refresh); await refresh.click(); assert.equal(turns.at(-1), '刷新行程 preview-handle')
})

test('actual service, private socket and Shell client refresh a restored legacy ride preview', { timeout: 10000 }, async t => {
  const { integrationURL } = require('./helpers/repo-root')
  const { tmpdir } = require('node:os')
  const load = file => import(integrationURL(`personal-agent/src/${file}`, __dirname))
  const { PersonalAgentService } = await load('service.mjs'), { listen } = await load('socket.mjs')
  const { createIntentStore, createIntentRuntime, proposalStateStore, ProactiveWatch, ROUTINE_FILENAME } = await load('recommendations/index.mjs')
  const { createRidePreview } = await load('didi/preview.mjs')
  const { createProposalTools } = await load('proactive-tools.mjs'), { guardTurnTools } = await load('turn-tools.mjs')
  const { protectProactivePath } = await load('proactive-private.mjs')
  const { createPersonalAgentClient } = require('../src/personal-agent-client.js')
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'odk-ride-wire-'))); protectProactivePath(dir)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = createIntentStore(path.join(dir, ROUTINE_FILENAME)), checkpoint = proposalStateStore(path.join(dir, 'state.json'))
  let now = Date.now(), turns = [], calls = 0, watch, currentText = ''
  const at = new Date(now).toISOString().slice(11, 16)
  store.save({ wish: '查看午间行程', condition: '每天提醒', at, timeZone: 'UTC', windowMinutes: 10, memoryKeys: [], observations: [], ride: { city: '测试市', from: '测试办公楼', to: '测试健身馆' } })
  const f = fixture()
  const service = new PersonalAgentService({ record: async () => assert.fail('No capture'), transcribe: async () => assert.fail('No transcription'), prompt: async text => {
    turns.push(text); currentText = text
    const tool = guardTurnTools(createProposalTools(() => watch, () => currentText, { intentPreviews: true }), () => new Set(['personal_agent_ride_preview'])).find(t => t.name === 'personal_agent_ride_preview')
    await tool.execute('owner-refresh', { handle: text.split(' ')[1] }, new AbortController().signal)
    return '新预览已刷新，请重新选择地点。'
  } })
  const make = () => {
    const previews = createRidePreview({ now: () => now, call: async (name, args) => { calls++; return name === 'maps_textsearch' ? [{ display_name: args.keywords, city: args.city, location: { lng: 1, lat: 2 } }] : { traceId: 'never-expose-this-trace', phoneNumberSuffix: 'never-expose-account', items: [{ productName: '测试车型', productCategory: '1', priceText: '20元' }] } } })
    const intents = createIntentRuntime({ store, memory: async () => ({}), read: async () => null, judge: async () => ({ status: 'true', model: 'jev-test' }), previewRide: previews.search, now: () => now })
    return { previews, watch: new ProactiveWatch({ config: { version: 2, pollMs: 60000, maxAgeMs: 300000, cooldownMs: 60000, maxCandidates: 8, maxPush: 3, rules: [], suppressed: [], snoozed: {} }, intents, now: () => now,
      loadState: checkpoint.load, saveState: checkpoint.save, publish: frame => service.propose(frame), save: async () => {}, read: async () => null,
      generate: async ({ topics }) => ({ suggestions: [{ topicId: topics[0].id, key: 'ride', advice: '查看行程。', nextStep: '选择起点和终点后查看报价。', evidenceIds: topics[0].evidence.map(e => e.id) }] }),
    }) }
  }
  watch = make().watch; service.attachWatch(watch); service.setState('idle', 'Ready')
  await watch.tick(); const old = watch.list()[0].ridePreview; await watch.presented([watch.list()[0].id]); await watch.close()
  const legacy = checkpoint.load()
  const ruleVersion = JSON.parse(legacy.proposals[0].ruleVersion)
  delete ruleVersion.scheduledRide
  delete ruleVersion.intentCondition
  legacy.proposals[0].ruleVersion = JSON.stringify(ruleVersion)
  delete legacy.ridePublications
  checkpoint.save(legacy)
  now += 20 * 60000 // Manual refresh remains possible outside the scheduled offer window.
  const restarted = make(); watch = restarted.watch; service.attachWatch(watch)
  t.after(() => watch.close())
  assert.throws(() => restarted.previews.route({ handle: old.handle, from: old.from[0].handle, to: old.to[0].handle }), /expired/)
  await watch.tick(); assert.equal(calls, 3, 'Restart cannot repeat scheduled MCP discovery')
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\odk-ride-wire-' + process.pid : path.join(dir, 'agent.sock')
  const token = 'a'.repeat(64), server = await listen(endpoint, service, { token })
  t.after(() => server.close())
  const client = createPersonalAgentClient({ socketPath: endpoint, token, reconnectDelayMs: 60000 })
  t.after(() => client.stop())
  f.window.odkPersonalAgent.sendText = async text => ({ accepted: await client.sendText(text) })
  f.window.odkPersonalAgent.proposalCommand = async cmd => ({ accepted: client.proposalCommand(cmd) })
  client.subscribe(frame => f.render(frame))
  const until = predicate => new Promise(resolve => { let off = () => {}; off = client.subscribe(frame => { if (predicate(frame)) { off(); resolve(frame) } }) })
  const connected = until(frame => frame.state === 'idle'); client.start(); await connected
  const shown = until(frame => frame.proposalPopup === true); await watch.readProposals(); await shown
  assert.equal(watch.list()[0].status, 'expired')
  const updated = until(frame => frame.proposals?.[0]?.ridePreview?.handle && frame.proposals[0].ridePreview.handle !== old.handle)
  await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Refresh preview').click()
  const frame = await updated
  assert.deepEqual(turns, [`刷新行程 ${old.handle}`]); assert.equal(calls, 6)
  assert.notEqual(frame.proposals[0].ridePreview.from[0].handle, old.from[0].handle)
  assert.equal(frame.proposals[0].action, null); assert.equal(frame.proposals[0].confirmation, '')
  assert.equal(frame.proposals[0].offered, true); assert.equal(frame.proposals[0].presented, true)
  assert.equal(checkpoint.load().intentClaims.length, 1); assert.equal(frame.proposalPopup, false)
  assert.equal(JSON.stringify(frame).includes('never-expose'), false)
  assert.ok(flatten(f.content).some(n => n.textContent === 'Get current quote'))
})


test('only an offered pending suggestion visible in the current viewport is acknowledged', () => {
  const f = fixture(), first = proposal(), second = { ...proposal(), id: 'd311a280-c0b9-4411-96cd-4e1e92385349' }
  f.render({ state: 'idle', proposals: [first, second], proposalPopup: true })
  assert.equal(f.commands.length, 0)
  const advice = flatten(f.content).filter(n => n.className === 'personal-agent-proposal-advice')
  f.visible(advice[0], 0); assert.equal(f.commands.length, 0)
  f.document.hidden = true; f.visible(advice[0]); assert.equal(f.commands.length, 0)
  f.document.hidden = false; f.visible(advice[0])
  assert.deepEqual(Array.from(f.commands[0].ids), [first.id])
  f.visible(advice[0]); assert.equal(f.commands.length, 1)
  f.content.hidden = true; f.visible(advice[1]); assert.equal(f.commands.length, 1)
})

test('unoffered and snoozed suggestions stay out of the conversation', () => {
  const f = fixture()
  f.render({ state: 'idle', proposals: [{ ...proposal(), offered: false }, { ...proposal(), id: 'd311a280-c0b9-4411-96cd-4e1e92385349', snoozedUntil: Date.now() + 60000 }], proposalPopup: true })
  assert.equal(flatten(f.content).filter(n => n.className === 'personal-agent-proposal-advice').length, 0)
  assert.equal(f.commands.length, 0)
})

test('earlier actionless advice offers Later and no rating control', async () => {
  const f = fixture(), p = { ...proposal(), action: null, nextStep: 'Touch the soil before deciding whether to water.', reason: 'Observed soil is below the selected threshold.' }
  f.render({ state: 'idle', proposals: [p, { ...p, id: 'd311a280-c0b9-4411-96cd-4e1e92385349', status: 'completed' }], proposalPopup: true })
  assert.ok(!flatten(f.content).some(n => n.className === 'personal-agent-proposal-reason' || n.textContent.includes(p.reason)))
  assert.ok(!flatten(f.content).some(n => n.className === 'personal-agent-proposal-next-step'))
  assert.ok(f.state().detail.includes('No executable action'))
  const article = f.content.querySelector('.personal-agent-proposal')
  assert.equal(article.querySelector('.personal-agent-proposal-sources'), null)
  assert.equal(flatten(f.content).filter(n => n.className?.includes('agent-message-assistant')).length, 2)
  const labels = () => flatten(f.content).filter(n => n.tagName === 'BUTTON').map(n => n.textContent)
  for (const label of ['Feedback', 'Done', 'Useful', 'Not relevant', 'Incorrect', 'Ignore', 'Never suggest this category']) assert.ok(!labels().includes(label), label)
  assert.deepEqual(labels(), ['Later'], 'the only control on an actionless pending card is Later')
  await flatten(f.content).find(n => n.textContent === 'Later').click()
  assert.equal(f.commands.at(-1).type, 'proposal_respond'); assert.equal(f.commands.at(-1).id, p.id); assert.equal(f.commands.at(-1).decision, 'snooze')
})

test('read-only suggestion capabilities preserve advice and hide every response control', async () => {
  const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note', reason: 'Actual observation.' }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true, proposalCapabilities: { read: true, respond: false, acknowledge: false } })
  for (const node of flatten(f.content).filter(n => n.className === 'personal-agent-proposal-advice')) f.visible(node)
  assert.equal(f.commands.length, 0)
  const labels = flatten(f.content).filter(n => n.tagName === 'BUTTON').map(n => n.textContent)
  for (const label of ['Accept', 'Run action', p.nextStep, 'Done', 'Later', 'Useful', 'Not relevant', 'Incorrect', 'Ignore', 'Never suggest this category', 'Feedback']) assert.ok(!labels.includes(label), label)
  assert.match(f.state().detail, /read-only/i)
  assert.equal(flatten(f.content).find(n => n.className === 'personal-agent-proposal-next-step').textContent, p.nextStep)
})


test('visibility acknowledgement retries are bounded and recover after a lost connection', () => {
  const f = fixture(), status = { state: 'idle', proposals: [proposal()], proposalPopup: true }
  f.render(status)
  const advice = flatten(f.content).find(n => n.className === 'personal-agent-proposal-advice')
  f.visible(advice); assert.equal(f.commands.length, 1)
  for (let i = 0; i < 10; i++) f.render(status)
  assert.equal(f.commands.length, 1, 'Meter updates do not resend visibility')
  f.advance(5001); f.render(status); assert.equal(f.commands.length, 2, 'Unconfirmed resident state can retry after the limit')
  f.advance(5001); f.render(status); assert.equal(f.commands.length, 3)
  f.advance(5001); f.render(status); assert.equal(f.commands.length, 3, 'Retries stop after three attempts per connection')
  f.render({ state: 'unavailable' }); f.render(status)
  f.visible(flatten(f.content).find(n => n.className === 'personal-agent-proposal-advice'))
  assert.equal(f.commands.length, 4, 'Reconnection can recover an acknowledgement the resident never saved')
  f.render({ ...status, proposals: [{ ...proposal(), presented: true }] })
  f.advance(5001)
  for (const node of flatten(f.content).filter(n => n.className === 'personal-agent-proposal-advice')) f.visible(node)
  assert.equal(f.commands.length, 4, 'A resident-confirmed visible state never resends')
})

test('reminder controls remain inline without a More menu', () => {
  const f = fixture()
  f.render({ state: 'idle', proposals: [proposal()] })
  const primary = flatten(f.content).filter(node => node.className === 'personal-agent-proposal-primary')
  assert.equal(primary.length, 1)
  assert.equal(f.content.querySelector('.personal-agent-proposal-more'), null)
  assert.equal(flatten(f.content).some(node => ['DETAILS','SUMMARY'].includes(node.tagName)), false)
  assert.deepEqual(flatten(f.content).filter(node => node.tagName === 'BUTTON').map(node => node.textContent), ['Run action','Later'])
  assert.deepEqual(f.commands, [])
})
test('a recommendation offers its action and Later without rating controls', () => {
  const f = fixture(); f.render({ state: 'idle', proposals: [proposal()], proposalPopup: true })
  const labels = flatten(f.content).filter(n => n.tagName === 'BUTTON').map(n => n.textContent)
  assert.deepEqual(labels, ['Run action', 'Later'])
  for (const label of ['Feedback', 'Done', 'Useful', 'Not relevant', 'Incorrect', 'Ignore', 'Never suggest this category']) assert.ok(!labels.includes(label), label)
  assert.equal(f.content.querySelector('.personal-agent-proposal-feedback-options'), null, 'no rating disclosure exists')
})


test('an explicit resident visibility failure can recover without replaying responses', () => {
  const f = fixture(), status = { state: 'idle', proposals: [proposal()], proposalPopup: true }
  f.render(status); f.visible(flatten(f.content).find(n => n.className === 'personal-agent-proposal-advice'))
  assert.equal(f.commands.length, 1)
  f.render({ ...status, proposalError: 'Private state could not be saved' })
  f.advance(6000); f.render({ ...status, proposalError: 'Private state could not be saved' })
  assert.equal(f.commands.length, 1)
  f.render(status)
  assert.equal(f.commands.length, 2)
  assert.ok(f.commands.every(row => row.type === 'proposal_presented'))
})

test('an unrelated topic failure does not suppress a visible card acknowledgement', () => {
  const f = fixture()
  f.render({ state: 'idle', proposals: [proposal()], proposalError: 'Some suggestions could not be generated', proposalPartialFailure: true })
  f.visible(f.content.querySelector('.personal-agent-proposal-advice'))
  assert.deepEqual(f.commands.map(command => [command.type, command.ids[0]]), [['proposal_presented', proposal().id]])
})

test('an expired data Intent leaves the current conversation', () => {
  const f = fixture()
  const intent = { ...proposal(), ruleId: 'intent-22222222-2222-4222-8222-222222222222', action: null, confirmation: '',
    nextStep: 'Check the current reading.', evidence: [{ readingId: 'odk.tile.hydra' }] }
  f.render({ state: 'idle', proposals: [intent] })
  assert.ok(f.content.querySelector('.personal-agent-proposal'))
  f.render({ state: 'idle', proposals: [{ ...intent, status: 'expired' }] })
  assert.equal(f.content.querySelector('.personal-agent-proposal'), null)
})


test('long advice uses the visible viewport while a heading-only glimpse is insufficient', () => {
  const f = fixture(); f.render({ state: 'idle', proposals: [{ ...proposal(), advice: '测'.repeat(1000) }], proposalPopup: true })
  const body = flatten(f.content).find(n => n.className === 'personal-agent-proposal-advice')
  f.visible(body, 0.01, { height: 1000, viewportHeight: 200 })
  assert.equal(f.commands.length, 0, 'Ten visible pixels below a heading do not establish a visible body')
  f.visible(body, 0.1, { height: 1000, viewportHeight: 200 })
  assert.equal(f.commands.length, 1, 'Half the available viewport is meaningful even for a very long paragraph')
})

test('Home and End reach both ends of the focused full recommendation', () => {
  const f = fixture(); f.render({ state: 'idle', proposals: [{ ...proposal(), advice: '测'.repeat(1000) }] })
  const body = f.content.querySelector('.personal-agent-proposal-advice')
  body.clientHeight = 144; body.scrollHeight = 2196
  f.document.activeElement = body
  const press = key => {
    const event = { key, target: body, currentTarget: body, defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.propagationStopped = true } }
    body.events.keydown?.(event)
    return event
  }
  assert.equal(body.attributes.role, 'region'); assert.equal(body.attributes.tabindex, '0')
  const end = press('End')
  assert.equal(end.defaultPrevented, true); assert.equal(end.propagationStopped, true)
  assert.ok(body.scrollTop + body.clientHeight >= body.scrollHeight, 'End must expose the end of the recommendation')
  const home = press('Home')
  assert.equal(home.defaultPrevented, true); assert.equal(home.propagationStopped, true)
  assert.equal(body.scrollTop, 0)
  assert.equal(f.document.activeElement, body)
  assert.equal(f.commands.length, 0, 'Keyboard scrolling cannot execute or acknowledge a recommendation')
})

test('full recommendation scrolling preserves input keys and modified shortcuts', () => {
  const f = fixture(); f.render({ state: 'idle', proposals: [{ ...proposal(), advice: '测'.repeat(1000) }] })
  const body = f.content.querySelector('.personal-agent-proposal-advice')
  body.clientHeight = 144; body.scrollHeight = 2196
  f.local.value = 'Keep this draft'; f.local.selectionStart = 4; f.local.selectionEnd = 8
  for (const key of ['Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown']) {
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'isComposing']) {
      body.scrollTop = 72
      const event = { key, [modifier]: true, target: body, currentTarget: body, defaultPrevented: false, propagationStopped: false,
        preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.propagationStopped = true } }
      body.events.keydown?.(event)
      assert.equal(body.scrollTop, 72, `${modifier}+${key} keeps its native behavior`)
      assert.equal(event.defaultPrevented, false)
      assert.equal(event.propagationStopped, true, 'The Shell pager must not take the focused region scroll key')
    }
  }
  for (const key of ['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown']) {
    body.scrollTop = 72
    const event = { key, target: body, currentTarget: body, defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.propagationStopped = true } }
    body.events.keydown?.(event)
    assert.equal(body.scrollTop, 72, 'Vertical scrolling remains a native browser action')
    assert.equal(event.defaultPrevented, false); assert.equal(event.propagationStopped, true)
  }
  for (const [key, target] of [['End', f.local], ['Home', f.local], ['ArrowDown', f.local], ['Enter', body], ['ArrowLeft', body]]) {
    body.scrollTop = 72
    const event = { key, target, currentTarget: body, defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.propagationStopped = true } }
    body.events.keydown?.(event)
    assert.equal(body.scrollTop, 72); assert.equal(event.defaultPrevented, false); assert.equal(event.propagationStopped, false)
  }
  assert.equal(f.local.value, 'Keep this draft')
  assert.equal(f.local.selectionStart, 4); assert.equal(f.local.selectionEnd, 8)
  assert.equal(f.document.activeElement, f.local)
  assert.equal(f.commands.length, 0)
})

test('recovered offers reappear inside the composer without opening a popup', () => {
  const f = fixture(), p = proposal()
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  f.render({ state: 'unavailable' })
  f.render({ state: 'idle', proposals: [p], proposalPopup: true, proposalRecovery: true })
  assert.equal(f.surface.hidden, true)
  assert.equal(f.content.hidden, false)
  assert.ok(f.content.querySelector('.personal-agent-proposal-advice'))
})
test('only visible subscribed consumers request recovery and replacement reuses the episode identity', () => {
  const f = fixture({ readiness: true, hidden: true })
  assert.equal(f.ready.length, 0)
  f.document.hidden = false; f.document.visibilityState = 'visible'; f.events.visibilitychange()
  assert.equal(f.ready.length, 1)
  const first = f.ready[0]
  f.render({ state: 'unavailable' }); f.render({ state: 'idle', proposals: [] })
  assert.equal(f.ready.at(-1), first, 'replacement clients receive the same visible episode ID')
  f.document.hidden = true; f.document.visibilityState = 'hidden'; f.events.visibilitychange()
  assert.equal(f.ready.at(-1), null, 'hidden consumers clear reconnect readiness')
  f.document.hidden = false; f.document.visibilityState = 'visible'; f.events.visibilitychange()
  assert.notEqual(f.ready.at(-1), first)
  assert.equal(f.commands.length, 0, 'readiness never fabricates a presented command')
})

test('watch capability replacement on the same resident starts a new readiness episode', () => {
  const f = fixture({ readiness: true })
  const first = f.ready.at(-1)
  f.render({ state: 'idle', proposals: [], proposalCapabilities: { read: false } })
  f.render({ state: 'idle', proposals: [], proposalCapabilities: { read: true } })
  assert.notEqual(f.ready.at(-1), first)
  const restored = f.ready.at(-1)
  f.render({ state: 'idle', proposals: [], proposalCapabilities: { read: true } })
  assert.equal(f.ready.at(-1), restored)
})

test('sources, action parameters and technical next steps never appear in composer recommendations', () => {
  const f = fixture(), hash = 'b'.repeat(64), p = { ...proposal(), action: null, confirmation: '', nextStep: `Compare SHA256 ${hash}`, advice: 'Inspect the soil reading.', reason: 'Private reasoning', evidence: [{ value: hash }] }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  assert.equal(f.content.querySelector('.personal-agent-proposal-sources'), null)
  assert.ok(!flatten(f.content).some(n => /Sources|details|Private reasoning/.test(n.textContent) || n.textContent.includes(hash)))
  assert.equal(f.content.querySelector('.personal-agent-proposal-advice').textContent, p.advice)
  assert.equal(flatten(f.content).some(n => n.textContent === 'Feedback'), false)
})

for (const nextStep of ['', ' '.repeat(240) + 'Check soil.', 'Check\u0000soil.']) {
  test(`invalid next step ${JSON.stringify(nextStep).slice(0, 40)} cannot appear as the current action`, () => {
    const f = fixture(); f.render({ state: 'idle', proposals: [{ ...proposal(), nextStep }], proposalPopup: true })
    assert.ok(!flatten(f.content).some(n => n.className === 'personal-agent-proposal-next-step'))
  })
}

test('concrete execution requires exact confirmation and dispatches only once until authoritative settlement', async () => {
  const f = fixture(), p = { ...proposal(), actionId: 'save-note', nextStep: 'Save the watering note' }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const execute = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep)
  assert.ok(execute, 'The concrete next step must be the execution control')
  assert.equal(execute.className, 'personal-agent-proposal-primary')
  assert.ok(!flatten(f.content).some(n => n.className === 'personal-agent-proposal-next-step'), 'The current execution button must carry the next step without a duplicate caption')
  await execute.click()
  assert.equal(f.commands.length, 0)
  let settle
  f.window.odkPersonalAgent.proposalCommand = cmd => { f.commands.push(cmd); return new Promise(resolve => { settle = resolve }) }
  const confirm = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation)
  assert.equal(confirm.className, 'personal-agent-proposal-primary')
  assert.equal(confirm.focused, true)
  const pending = confirm.click()
  await confirm.click()
  assert.equal(f.commands.length, 1)
  assert.equal(f.commands[0].decision, 'accept')
  assert.equal(f.commands[0].confirmation, p.confirmation)
  settle({ accepted: true }); await pending
  assert.ok(confirm.disabled)
  assert.notEqual(f.state().caption, 'Completed')
  for (const status of ['executing', 'unknown', 'completed']) {
    f.render({ state: 'idle', proposals: [{ ...p, status }], proposalPopup: true })
    assert.ok(!flatten(f.content).some(n => n.tagName === 'BUTTON' && [p.nextStep, p.confirmation, 'Run action'].includes(n.textContent)), status)
  }
})

for (const nextStep of ['Save the watering note', '']) {
  test(`cancel returns to the concrete action without sending a plugin command (${nextStep || 'legacy action'})`, async () => {
    const f = fixture(), p = { ...proposal(), nextStep }
    f.render({ state: 'idle', proposals: [p], proposalPopup: true })
    await flatten(f.content).find(n => n.dataset.proposalAction === 'execute').click()
    const cancel = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Cancel')
    assert.equal(cancel.className, 'personal-agent-proposal-secondary')
    await cancel.click()
    assert.equal(f.commands.length, 0)
    assert.equal(flatten(f.content).find(n => n.dataset.proposalAction === 'execute').focused, true)
    assert.ok(!flatten(f.content).some(n => n.dataset.proposalAction === 'view-sources' && n.focused))
  })
}

test('completed and uncertain actions retain next-step context without an execution button', () => {
  for (const update of [{ status: 'completed' }, { status: 'unknown' }]) {
    const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note', ...update }
    f.render({ state: 'idle', proposals: [p], proposalPopup: true })
    assert.equal(flatten(f.content).find(n => n.className === 'personal-agent-proposal-next-step').textContent, p.nextStep)
    assert.ok(!flatten(f.content).some(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep))
  }
})

test('an action without exact confirmation cannot masquerade as an executable next step', () => {
  const f = fixture(), p = { ...proposal(), confirmation: '', nextStep: 'Save the watering note' }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  assert.ok(!flatten(f.content).some(n => n.className === 'personal-agent-proposal-next-step'))
  assert.ok(!flatten(f.content).some(n => n.tagName === 'BUTTON' && [p.nextStep, 'Run action'].includes(n.textContent)))
  assert.equal(flatten(f.content).some(n => n.tagName === 'BUTTON' && [p.nextStep, 'Run action'].includes(n.textContent)), false)
})

test('execution receipts remain private without asserting completion', () => {
  const f = fixture(), p = { ...proposal(), status: 'unknown', result: 'The plugin accepted the operation.', execution: { outcome: 'accepted', receipt: { taskId: 'fixture-task', sha256: 'a'.repeat(64) } } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  assert.equal(f.content.querySelector('.personal-agent-proposal-sources'), null)
  assert.ok(!flatten(f.content).some(n => n.textContent.includes('fixture-task') || n.textContent.includes('a'.repeat(64))))
  assert.equal(f.state().caption, 'Outcome not confirmed')
  assert.notEqual(f.state().caption, 'Completed')
})

test('uncertain accept remains reserved across other-card redraw and service reconnect', async () => {
  const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note' }
  f.window.odkPersonalAgent.proposalCommand = async cmd => { f.commands.push(cmd); throw Error('Controlled transport failure') }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep).click()
  const confirm = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation)
  await confirm.click()
  const other = { ...p, id: '11111111-1111-4111-8111-111111111111', advice: 'Another suggestion changed.' }
  for (const reconnect of [false, true]) {
    if (reconnect) f.render({ state: 'unavailable' })
    f.render({ state: 'idle', proposals: [p, { ...other, advice: other.advice + reconnect }], proposalPopup: true })
    const first = flatten(f.content).find(n => n.className === 'personal-agent-proposal' && n.dataset.proposalId === p.id)
    const execute = flatten(first).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep)
    assert.ok(!execute || execute.disabled, 'A redraw cannot make an uncertain action repeatable')
    if (execute) await execute.click()
    await confirm.click()
    assert.equal(f.commands.length, 1)
    assert.match(f.state().detail, /do not repeat an uncertain action/)
  }
  for (const status of ['completed', 'unknown']) {
    f.render({ state: 'idle', proposals: [{ ...p, status }], proposalPopup: true })
    assert.ok(!flatten(f.content).some(n => n.tagName === 'BUTTON' && [p.nextStep, p.confirmation].includes(n.textContent)))
  }
})

test('a pending execution reservation survives redraw before its transport receipt settles', async () => {
  const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note' }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep).click()
  let reject
  f.window.odkPersonalAgent.proposalCommand = cmd => { f.commands.push(cmd); return new Promise((_resolve, fail) => { reject = fail }) }
  const pending = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation).click()
  f.render({ state: 'idle', proposals: [p], proposalHiddenCount: 1, proposalPopup: true })
  const execute = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep)
  assert.ok(execute.disabled)
  await execute.click()
  assert.equal(f.commands.length, 1)
  assert.match(f.state().detail, /Waiting for the result/)
  f.render({ state: 'idle', proposals: [{ ...p, status: 'completed' }], proposalPopup: true })
  reject(Error('Late lost transport receipt'))
  await pending
  assert.ok(!/do not repeat an uncertain action/.test(f.state().detail), 'A late transport failure cannot override an authoritative terminal outcome')
})

test('a late uncertain receipt after reconnect warns the same reserved suggestion', async () => {
  const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note' }
  const status = { state: 'idle', proposals: [p], proposalPopup: true }
  f.render(status)
  await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep).click()
  let reject
  f.window.odkPersonalAgent.proposalCommand = cmd => { f.commands.push(cmd); return new Promise((_resolve, fail) => { reject = fail }) }
  const pending = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation).click()
  f.render({ state: 'unavailable' }); f.render(status)
  reject(Error('Lost receipt from the previous connection'))
  await pending
  assert.match(f.state().detail, /do not repeat an uncertain action/)
  assert.equal(f.commands.length, 1)
  assert.ok(flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep).disabled)
})

for (const rawResult of [
  `Saved SHA256 ${'a'.repeat(64)}`,
  'b'.repeat(32),
  ' { "target": "cm5", "project": "/workspace/example", "taskId": "fixture", "html": "<script>untrusted</script>" } ',
  '[{"target":"cm5","status":"accepted"}]',
]) {
  test(`technical legacy results remain private: ${rawResult.slice(0, 30)}`, () => {
    const f = fixture(), p = { ...proposal(), status: 'unknown', result: rawResult }
    f.render({ state: 'idle', proposals: [p], proposalPopup: true })
    const article = flatten(f.content).find(n => n.className === 'personal-agent-proposal')
    assert.equal(article.querySelector('.personal-agent-proposal-sources'), null)
    assert.equal(flatten(article).some(n => n.textContent === rawResult), false)
    assert.match(f.state().detail, /Result recorded\./)
    assert.equal(flatten(article).some(n => n.tagName === 'SCRIPT'), false)
    assert.equal(f.state().caption, 'Outcome not confirmed')
    assert.notEqual(f.state().caption, 'Completed')
  })
}
for (const rawResult of ['Memory updated.', 'The request was accepted; completion remains unconfirmed.', '"Saved a note."', '42', '{not valid JSON}']) {
  test(`human-readable legacy result remains primary without inventing completion: ${rawResult}`, () => {
    const f = fixture(), p = { ...proposal(), status: 'unknown', result: rawResult }
    f.render({ state: 'idle', proposals: [p], proposalPopup: true })
    assert.ok(f.state().detail.includes(rawResult))
    assert.equal(f.state().caption, 'Outcome not confirmed')
  })
}

for (const update of ['presented receipt', 'another suggestion']) {
  test(`exact confirmation survives ${update} redraw without duplicate acceptance`, async () => {
    const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note' }
    f.render({ state: 'idle', proposals: [p], proposalPopup: true })
    await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep).click()
    const original = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation)
    assert.ok(original)
    const proposals = update === 'presented receipt' ? [{ ...p, presented: true }] : [p, { ...p, id: '11111111-1111-4111-8111-111111111111', advice: 'An independent suggestion changed.' }]
    f.render({ state: 'idle', proposals, proposalPopup: false })
    const retained = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation)
    assert.ok(retained, 'Unchanged authorized confirmation must survive metadata and peer redraws')
    assert.equal(retained.className, 'personal-agent-proposal-primary')
    await retained.click()
    await original.click()
    await retained.click()
    assert.equal(f.commands.length, 1)
    assert.equal(f.commands[0].id, p.id)
    assert.equal(f.commands[0].decision, 'accept')
    assert.equal(f.commands[0].confirmation, p.confirmation)
  })
}
for (const invalidation of ['confirmation changed', 'action changed', 'unavailable', 'read withdrawn', 'respond withdrawn', 'proposal removed', 'completed', 'unknown', 'expired', 'ignored']) {
  test(`an earlier exact confirmation cannot execute after ${invalidation}`, async () => {
    const f = fixture(), p = { ...proposal(), nextStep: 'Save the watering note', action: { tool: 'memory_update', params: { category: 'watering', value: 'Inspect soil.' } } }
    f.render({ state: 'idle', proposals: [p], proposalPopup: true })
    await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.nextStep).click()
    const earlier = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === p.confirmation)
    let status = { state: 'idle', proposals: [p], proposalPopup: true }
    if (invalidation === 'confirmation changed') status.proposals = [{ ...p, confirmation: '记住 watering：New confirmation.' }]
    else if (invalidation === 'action changed') status.proposals = [{ ...p, action: { tool: 'memory_update', params: { category: 'watering', value: 'Changed action.' } } }]
    else if (invalidation === 'unavailable') status = { state: 'unavailable' }
    else if (invalidation === 'read withdrawn') status.proposalCapabilities = { read: false, respond: false, acknowledge: false }
    else if (invalidation === 'respond withdrawn') status.proposalCapabilities = { read: true, respond: false, acknowledge: true }
    else if (invalidation === 'proposal removed') status.proposals = []
    else status.proposals = [{ ...p, status: invalidation }]
    f.render(status)
    await earlier.click()
    assert.equal(f.commands.length, 0, 'A stale or detached confirmation cannot send a proposal acceptance')
  })
}

test('prepared ride quote is primary and reachable before collapsed details or feedback', async () => {
  const f = fixture(), turns = []
  f.window.odkPersonalAgent.sendText = async text => { turns.push(text); return { accepted: true } }
  const p = { ...proposal(), action: null, confirmation: '', advice: 'Go to the gym.', ridePreview: { handle: 'preview-handle', expiresAt: Date.now() + 60000, measuredAt: new Date().toISOString(), from: [{ handle: 'from-a', name: 'Office' }], to: [{ handle: 'to-a', name: 'Gym' }] } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const article = f.content.querySelector('.personal-agent-proposal')
  const details = f.content.querySelector('.personal-agent-preview-fields')
  const quote = flatten(article).find(n => n.tagName === 'BUTTON' && n.textContent === 'Get current quote')
  assert.equal(details.hidden, true)
  assert.equal(details.contains(quote), false, 'The next action cannot require discovering a disclosure')
  assert.equal(quote.className, 'personal-agent-proposal-primary')
  assert.equal(flatten(article).some(n => n.tagName === 'BUTTON' && n.textContent === 'View sources'), false)
  await quote.click()
  assert.deepEqual(turns, ['查看报价 preview-handle from-a to-a'])
  assert.equal(quote.disabled, true)
})

test('quote action opens ambiguous place selection without dispatching a turn', async () => {
  const f = fixture(), turns = []
  f.window.odkPersonalAgent.sendText = async text => { turns.push(text); return { accepted: true } }
  const p = { ...proposal(), action: null, confirmation: '', advice: 'Go to the gym.', ridePreview: { handle: 'preview-handle', expiresAt: Date.now() + 60000, measuredAt: new Date().toISOString(), from: [{ handle: 'from-a', name: 'Office A' }, { handle: 'from-b', name: 'Office B' }], to: [{ handle: 'to-a', name: 'Gym' }] } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  await flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Get current quote').click()
  assert.equal(turns.length, 0)
  assert.equal(f.content.querySelector('.personal-agent-preview-fields').hidden, false)
  assert.equal(flatten(f.content).find(n => n.tagName === 'SELECT').focused, true)
})

test('long recommendation remains complete in a keyboard-readable scroll region', () => {
  const f = fixture(), advice = '请带好运动装备，准备去健身房。'.repeat(30)
  f.render({ state: 'idle', proposals: [{ ...proposal(), advice }], proposalPopup: true })
  const text = f.content.querySelector('.personal-agent-proposal-advice')
  assert.equal(text.textContent, advice)
  assert.equal(text.dataset.long, 'true')
  assert.equal(text.attributes.tabindex, '0')
  assert.equal(text.attributes['aria-label'], 'Full message; scroll to read')
})

test('quote delivery failure is visible outside collapsed details without claiming success', async () => {
  const f = fixture()
  f.window.odkPersonalAgent.sendText = async () => { throw Error('Transport lost') }
  const p = { ...proposal(), action: null, confirmation: '', advice: 'Go to the gym.', ridePreview: { handle: 'preview-handle', expiresAt: Date.now() + 60000, measuredAt: new Date().toISOString(), from: [{ handle: 'from-a', name: 'Office' }], to: [{ handle: 'to-a', name: 'Gym' }] } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const quote = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Get current quote')
  await quote.click()
  const status = f.content.querySelector('.personal-agent-proposal-request-status')
  assert.match(status.textContent, /Delivery is unconfirmed/)
  assert.equal(status.attributes.role, 'status')
  assert.equal(f.content.querySelector('.personal-agent-preview-fields').contains(status), false)
  assert.equal(quote.disabled, true)
})
test('feedback memory redraw and page replacement cannot replay a submitted ride quote', async () => {
  const f = fixture(), turns = []
  f.window.odkPersonalAgent.sendText = async text => { turns.push(text); return { accepted: true } }
  const p = { ...proposal(), action: null, confirmation: '', advice: 'Go to the gym.', ridePreview: { handle: 'preview-handle', expiresAt: Date.now() + 60000, from: [{ handle: 'from-a', name: 'Office' }], to: [{ handle: 'to-a', name: 'Gym' }] } }
  f.render({ state: 'idle', proposals: [p] })
  await flatten(f.content).find(n => n.textContent === 'Get current quote').click()
  f.render({ state: 'idle', proposals: [{ ...p, feedbackLearning: { revision: 1, decision: 'useful', status: 'applied' } }] })
  assert.equal(flatten(f.content).find(n => n.textContent === 'Get current quote').disabled, true)
  await f.controller.destroy()
  const replacement = f.window.odkPersonalAgentSuggestions.mount(f.content)
  replacement.update(projectConversationFrame({ state: 'idle', proposals: [p] }))
  assert.equal(flatten(f.content).find(n => n.textContent === 'Get current quote').disabled, true)
  assert.match(f.content.querySelector('.personal-agent-proposal-request-status').textContent, /Quote requested/)
  assert.equal(turns.length, 1)
  replacement.update(projectConversationFrame({ state: 'idle', proposals: [{ ...p, ridePreview: { ...p.ridePreview, handle: 'fresh-preview' } }] }))
  assert.equal(flatten(f.content).find(n => n.textContent === 'Get current quote').disabled, false)
  await replacement.destroy()
})

test('read-only ride previews expose no quote or refresh action', () => {
  const f = fixture()
  const p = { ...proposal(), action: null, confirmation: '', ridePreview: { handle: 'preview-handle', expiresAt: Date.now() + 60000, from: [{ handle: 'from-a', name: 'Office' }], to: [{ handle: 'to-a', name: 'Gym' }] } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true, proposalCapabilities: { read: true, respond: false, acknowledge: false } })
  assert.equal(flatten(f.content).some(n => n.tagName === 'BUTTON' && ['Get current quote', 'Refresh preview'].includes(n.textContent)), false)
})

test('expired ride preview exposes refresh as the primary recovery action', async () => {
  const f = fixture(), turns = []
  f.window.odkPersonalAgent.sendText = async text => { turns.push(text); return { accepted: true } }
  const p = { ...proposal(), status: 'expired', action: null, confirmation: '', ridePreview: { handle: 'preview-handle', expiresAt: 0, from: [], to: [] } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const refresh = flatten(f.content).find(n => n.tagName === 'BUTTON' && n.textContent === 'Refresh preview')
  assert.equal(refresh.className, 'personal-agent-proposal-primary')
  assert.equal(f.content.querySelector('.personal-agent-preview-fields').contains(refresh), false)
  await refresh.click()
  assert.deepEqual(turns, ['刷新行程 preview-handle'])
})

test('malformed preview cannot hide source inspection behind an unusable quote button', () => {
  const f = fixture()
  const p = { ...proposal(), action: null, confirmation: '', ridePreview: { handle: 'invalid handle', expiresAt: Date.now() + 60000, from: [], to: [] } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const buttons = flatten(f.content).filter(n => n.tagName === 'BUTTON')
  assert.equal(buttons.some(n => ['Get current quote', 'Refresh preview'].includes(n.textContent)), false)
  assert.equal(buttons.some(n => n.textContent === 'View sources'), false)
})


test('live acceptance entry follows the actual inline route and quote controller', async () => {
  const f = fixture(), turns = []
  f.window.odkPersonalAgent.sendText = async text => { turns.push(text); return { accepted: true } }
  const p = { ...proposal(), action: null, confirmation: '', advice: 'Go to the gym.', ridePreview: { handle: 'preview-handle', expiresAt: Date.now() + 60000, from: [{ handle: 'from-a', name: 'Office' }], to: [{ handle: 'to-a', name: 'Gym' }] } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const all = selector => flatten(f.content).filter(node => selector.startsWith('.') ? node.className?.split(/\s+/).includes(selector.slice(1)) : node.tagName === selector.toUpperCase())
  f.document.querySelectorAll = all
  for (const node of flatten(f.content)) {
    node.querySelectorAll = selector => flatten(node).slice(1).filter(child => selector.startsWith('.') ? child.className?.split(/\s+/).includes(selector.slice(1)) : child.tagName === selector.toUpperCase())
    node.getAttribute = name => node.attributes[name]
    node.checkVisibility = () => { for (let current = node; current; current = current.parent) if (current.hidden) return false; return true }
    node.scrollIntoView = () => {}
  }
  const entry = fs.readFileSync(path.join(__dirname, 'acceptance/ride-recommendation-live.cjs'), 'utf8')
  const load = name => {
    const source = entry.match(new RegExp('function ' + name + '\\([^]*?\n}'))?.[0]
    assert.ok(source, 'Use the actual acceptance entry function')
    return vm.runInNewContext('(' + source + ')', { document: f.document })
  }
  const routeVisible = load('rideRouteVisibility'), quoteAction = load('rideQuoteAction')
  assert.equal(routeVisible(p), true)
  const route = f.content.querySelector('.personal-agent-preview-fields')
  assert.equal(route.hidden, true, 'A unique actual route needs no disclosure')
  assert.equal(routeVisible({ ...p, ridePreview: { ...p.ridePreview, from: [{ handle: 'from-a', name: 'Wrong office' }] } }), false)
  assert.throws(() => quoteAction({ ...p, ridePreview: { ...p.ridePreview, from: [{ handle: 'forged-handle', name: 'Office' }] } }, true), /quote|route/i)
  assert.throws(() => quoteAction({ ...p, ridePreview: { ...p.ridePreview, from: [...p.ridePreview.from, { handle: 'from-b', name: 'Other office' }] } }, true), /quote|route/i)
  assert.equal(quoteAction(p), true)
  assert.deepEqual(turns, [])
  assert.equal(quoteAction(p, true), true)
  await Promise.resolve()
  assert.deepEqual(turns, ['查看报价 preview-handle from-a to-a'])
  assert.throws(() => quoteAction(p, true), /quote|route/i)
  assert.equal(turns.length, 1)
  assert.equal(f.commands.filter(command => command.type === 'proposal_respond').length, 0)
})

test('a completed recommendation keeps its result without reviving operation or rating controls', async () => {
  const f = fixture(), p = { ...proposal(), status: 'completed', result: 'Review completed', completedAt: new Date().toISOString() }
  f.local.value = 'Keep this draft'; f.local.selectionStart = 2; f.local.selectionEnd = 5
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const message = f.content.querySelector('.agent-message')
  assert.ok(message, 'the completed result stays in the conversation')
  assert.ok(f.state().detail.includes('Review completed'))
  assert.deepEqual(flatten(message).filter(n => n.tagName === 'BUTTON').map(n => n.textContent), [], 'no control survives completion')
  f.render({ state: 'idle', proposals: [{ ...p, feedback: 'useful', feedbackLearning: { revision: 1, decision: 'useful', status: 'applied' } }] })
  assert.equal(f.content.querySelector('.agent-message') === message || flatten(f.content).some(n => n.textContent === 'Review completed'), true)
  assert.equal(f.commands.length, 0)
  assert.ok(!flatten(f.content).some(n => ['execute', 'confirm', 'done', 'snooze', 'ignore', 'mute', 'useful', 'irrelevant', 'incorrect'].includes(n.dataset.proposalAction)))
  assert.equal(f.local.value, 'Keep this draft'); assert.equal(f.local.selectionStart, 2); assert.equal(f.local.selectionEnd, 5)
  await f.controller.destroy()
})

test('a composed OpenUI bubble states its advice exactly once across the real DOM', () => {
  const f = fixture()
  // Load the real component renderer into the same window the bubble module uses.
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/core/openui-dom.js'), 'utf8'),
    { window: f.window, document: f.document, console })
  const sentence = '通勤比平时多了28分钟。'
  const ui = { type: 'Suggestion', props: { topicId: 'commute', key: 'k', evidenceIds: ['e0'], children: [
    { type: 'Advice', props: { value: sentence }, children: [] },
    { type: 'Readings', props: { children: [
      { type: 'Reading', props: { label: '通勤用时', value: '52分钟' }, children: [] },
      { type: 'Reading', props: { label: '平时用时', value: '24分钟' }, children: [] },
    ] }, children: [] },
  ] }, children: [] }
  f.render({ state: 'idle', proposals: [{ ...proposal(), advice: sentence, ui }], proposalPopup: true })
  const bubble = f.content.querySelector('.agent-message-bubble')
  assert.ok(bubble, 'the real bubble mounted')
  // The stub's textContent holds each node's own value, so leaf text is exact.
  const text = flatten(bubble).map(node => node.textContent).join(' ')
  assert.equal(text.split(sentence).length - 1, 1, 'the sentence appears once; the renderer suppresses the tree Advice node')
  assert.ok(text.includes('通勤用时') && text.includes('52分钟') && text.includes('平时用时') && text.includes('24分钟'), 'distinct readings stay visible')
  assert.equal(flatten(bubble).filter(node => node.className?.split(/\s+/).includes('personal-agent-preview-card')).length, 1, 'one card surface')
})

test('an OpenUI heading can reuse advice only with grounded numbers', async () => {
  const { integrationURL } = require('./helpers/repo-root')
  const { parseSuggestionDocument } = await import(integrationURL('personal-agent/src/recommendations/index.mjs'))
  const { validateGeneratedBatch } = await import(integrationURL('personal-agent/src/recommendations/index.mjs'))
  const sentence = '通勤比平时多了28分钟。'
  const doc = `root = Suggestions([s1])
s1 = Suggestion([a1, h1, r1, b1],"commute","k",["e0","e1"])
a1 = Advice("${sentence}")
h1 = Heading("${sentence}")
r1 = Readings([c1, c2])
c1 = Reading("通勤用时","52分钟")
c2 = Reading("平时用时","24分钟")
b1 = ApprovedAction("open")`
  const { suggestions } = parseSuggestionDocument(doc)
  const topics = [{ id: 'commute', actions: [{ id: 'open', label: '查看通勤安排' }],
    evidence: [
      { id: 'e0', readingId: 'commute.traffic', field: 'minutes', value: 52, state: 'live', measuredAt: new Date().toISOString() },
      { id: 'e1', readingId: 'commute.traffic', field: 'baselineMinutes', value: 24, state: 'live', measuredAt: new Date().toISOString() },
    ] }]
  assert.throws(() => validateGeneratedBatch({ suggestions }, topics, 8), /number no cited observation supplies/i)
  topics[0].evidence.push({ id: 'e2', readingId: 'commute.traffic', field: 'delayMinutes', value: 28, state: 'live', measuredAt: new Date().toISOString() })
  const [accepted] = validateGeneratedBatch({ suggestions }, topics, 8)
  assert.equal(accepted.advice, sentence)
  assert.ok(accepted.uiText.includes(sentence))
  assert.deepEqual(accepted.ui, suggestions[0].ui)
})

test('unbound preview text cannot add content to a proposal', () => {
  const f = fixture()
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/core/openui-dom.js'), 'utf8'),
    { window: f.window, document: f.document, console })
  const sentence = '行程缺口 22 分钟。'
  const p = { ...proposal(), advice: sentence,
    preview: { summary: 'REMOVED_HEADING', items: [{ label: 'REMOVED_FIELD', value: '990' }] } }
  f.render({ state: 'idle', proposals: [p], proposalPopup: true })
  const bubble = f.content.querySelector('.agent-message-bubble')
  assert.ok(bubble)
  const text = flatten(bubble).map(node => node.textContent).join(' ')
  assert.equal(text.split(sentence).length - 1, 1)
  assert.doesNotMatch(text, /REMOVED_HEADING|REMOVED_FIELD|990/)
})

test('an offered OpenUI ride reminder starts a ride through one primary button without submitting an order', async () => {
  const f = fixture(), p = { ...proposal(), ruleId: 'intent-f34352ab-094e-4efa-aa9e-cbe5ad904351', ruleVersion: JSON.stringify({ scheduledRide: true }),
    action: null, confirmation: '', advice: '午间健身出行提醒。', nextStep: '查看预估价', rideStartAvailable: true, rideStartLabel: '打车', rideEstimateAvailable: true }
  f.render({ state: 'idle', proposals: [p], proposalCapabilities: { read: true, respond: true, acknowledge: false } })
  const buttons = flatten(f.content).filter(node => node.tagName === 'BUTTON' && node.className?.split(/\s+/).includes('personal-agent-proposal-primary'))
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].textContent, '打车')
  assert.equal(buttons[0].dataset.proposalAction, 'ride-start')
  await buttons[0].click()
  assert.deepEqual(JSON.parse(JSON.stringify(f.commands)), [{ type: 'proposal_respond', id: p.id, decision: 'ride_start' }])
  assert.equal(flatten(f.content).some(node => ['DIALOG', 'DETAILS', 'SELECT'].includes(node.tagName)), false)
  f.render({ state: 'idle', proposals: [{ ...p, rideStartLabel: undefined }], proposalCapabilities: { read: true, respond: true, acknowledge: false } })
  assert.equal(f.content.querySelector('[data-proposal-action="ride-start"]').textContent, 'Ride')
  const continued = { ...p, status: 'expired', rideStartAvailable: false, rideEstimateAvailable: false, rideContinued: true }
  const other = { ...p, id: '22222222-2222-4222-8222-222222222222', advice: '另一条路线。' }
  f.render({ state: 'idle', proposals: [continued, other], proposalCapabilities: { read: true, respond: true, acknowledge: false } })
  const history = flatten(f.content).find(node => node.tagName === 'SECTION' && node.dataset.proposalId === p.id)
  assert.ok(history)
  const content = flatten(history)
  assert.ok(content.some(node => node.textContent === '午间健身出行提醒。'))
  assert.ok(content.every(node => node.tagName !== 'BUTTON' && node.textContent !== '查看预估价'))
  assert.equal(f.content.querySelector('[data-proposal-action="ride-start"]').dataset.proposalId, other.id)
  f.render({ state: 'idle', proposals: [p], proposalCapabilities: { read: true, respond: false, acknowledge: false } })
  assert.equal(f.content.querySelector('[data-proposal-action="ride-start"]'), null)
})

test('the renderer does not translate stored provider objects into controls or text', () => {
  const f = fixture()
  f.window.odkPersonalAgent.sendText = async () => assert.fail('No request from provider data')
  const p = { ...proposal(), action: null, confirmation: '', ridePreview: { handle: 'p1', expiresAt: Date.now() + 60000,
    from: [{ handle: 'p2', name: 'OLD_PROVIDER_CONTENT' }], to: [{ handle: 'p3', name: 'Destination' }] } }
  f.controller.update({ state: 'idle', proposals: [p] })
  const view = flatten(f.content)
  assert.equal(view.some(n => n.tagName === 'SELECT'), false)
  assert.doesNotMatch(view.map(n => n.textContent).join(' '), /OLD_PROVIDER_CONTENT|Get current quote/)
})

test('the host owns questions and the renderer rejects unknown values and stale forms', async () => {
  const f = fixture()
  const turns = []
  f.window.odkPersonalAgent.sendText = async text => { turns.push(text); return { accepted: true } }
  const preview = { handle: 'test-preview', expiresAt: Date.now() + 10000,
    from: [{ handle: 'from-a', name: 'One' }, { handle: 'from-b', name: 'Two' }], to: [{ handle: 'to-a', name: 'Three' }] }
  const p = { ...proposal(), action: null, confirmation: '', ridePreview: preview }
  const frame = projectConversationFrame({ state: 'idle', proposals: [p] })
  assert.equal(frame.proposals[0].ridePreview, undefined)
  assert.equal(frame.proposals[0].questionForm.questions.length, 2)
  assert.equal(p.ridePreview, preview)
  const forged = { ...proposal(), questionForm: frame.proposals[0].questionForm, continuation: { decision: 'accept' } }
  const [safe] = projectConversationFrame({ proposals: [forged] }).proposals
  assert.equal(safe.questionForm, undefined)
  assert.equal(safe.continuation, undefined)
  f.controller.update(frame)
  const select = flatten(f.content).find(n => n.tagName === 'SELECT')
  const quote = flatten(f.content).find(n => n.textContent === 'Get current quote')
  select.value = 'unlisted'
  await quote.click()
  assert.deepEqual(turns, [])
  select.value = 'from-b'
  f.advance(11000)
  await quote.click()
  assert.deepEqual(turns, [])
})

test('an open question drops its readings and quote action at expiry without another status', async () => {
  const now = Date.now(), f = fixture({ startTime: now }), turns = []
  f.window.odkOpenUIDOM = require('../src/renderer/core/openui-dom.js')
  f.window.odkPersonalAgent.sendText = async text => { turns.push(text); return { accepted: true } }
  const p = { ...proposal(), action: null, confirmation: '', ridePreview: {
    handle: 'fresh', expiresAt: now + 10000, from: [{ handle: 'a', name: 'Office' }], to: [{ handle: 'b', name: 'Gym' }],
    items: [{ productName: 'Standard', priceText: '24' }],
  } }
  const frame = { state: 'idle', proposals: [p], proposalPopup: true }
  f.render(frame)
  const quote = f.content.querySelector('[data-proposal-action="ride-quote"]')
  assert.ok(quote)
  assert.equal(f.content.querySelector('.personal-agent-preview-value')?.textContent, '24')
  f.advance(10000)
  assert.equal(f.content.querySelector('.personal-agent-preview-value'), null)
  assert.equal(f.content.querySelector('[data-proposal-action="ride-quote"]'), null)
  await quote.click()
  const refresh = f.content.querySelector('[data-proposal-action="ride-refresh"]')
  assert.equal(refresh.className, 'personal-agent-proposal-primary')
  await refresh.click()
  f.render(frame)
  await f.content.querySelector('[data-proposal-action="ride-refresh"]').click()
  assert.deepEqual(turns, ['刷新行程 fresh'])
})

test('a generated OwnerStep follows its host text across topics without adding a command', () => {
  const nextStep = 'Compare the reported delays.'
  const p = { ...proposal(), action: null, confirmation: '', nextStep,
    ui: { type: 'Suggestion', props: {}, children: [
      { type: 'Stack', props: {}, children: [{ type: 'OwnerStep', props: { text: nextStep } }] },
    ] } }
  for (const [input, visible] of [[p, true], [{ ...p, nextStep: 'Unrelated stored text' }, false],
    [{ ...p, action: proposal().action }, false], [{ ...p, ui: undefined }, false]]) {
    const f = fixture()
    f.render({ state: 'idle', proposals: [input] })
    const nodes = flatten(f.content)
    const steps = nodes.filter(node => node.className === 'personal-agent-proposal-next-step')
    assert.deepEqual(steps.map(node => node.textContent), visible ? [nextStep] : [])
    assert.ok(!nodes.some(node => node.tagName === 'BUTTON' && [nextStep, 'Run action'].includes(node.textContent)))
    if (visible) assert.doesNotMatch(f.state().detail, /No executable action/)
    assert.deepEqual(f.commands, [])
  }
})
