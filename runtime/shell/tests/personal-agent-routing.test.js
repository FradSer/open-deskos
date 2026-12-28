'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createPluginHost } = require('../src/plugin-host')
const { createSystemChannelPlugins } = require('../src/plugins/system-channels')

test('Remote MIC requests a Shell decision and the service rejects busy or duplicate toggles', async t => {
  let onInput, onRemoteMic, publishStatus
  let toggles = 0
  let connected = true
  let state = 'idle'
  const sent = []
  const handlers = new Map()
  const host = createPluginHost({ capabilities: {
    ipc: { handle: (id, fn) => handlers.set(id, fn), removeHandler: id => handlers.delete(id) },
    broadcast: (...args) => sent.push(args),
    'shell.frames': { subscribe: () => () => {} },
    'system.remote-link': { create: options => {
      onRemoteMic = options.onRemoteMic
      return {
        onLinkState: () => () => {}, onNavigation: () => () => {}, onInput(fn) { onInput = fn; return () => {} },
        start() {}, stop() {}, getLinkState: () => 'disconnected',
      }
    } },
    'system.personal-agent': { create: () => ({
      subscribe(fn) { publishStatus = fn; return () => {} },
      start() {}, stop() {}, toggle() { toggles++; return connected },
      snapshot: () => ({ state: connected ? state : 'unavailable' }),
    }) },
    'system.app-manager': { create: () => ({}) },
  } })
  t.after(() => host.stop())
  for (const plugin of createSystemChannelPlugins()) host.register(plugin)
  assert.ok((await host.start()).every(record => record.state === 'running'))
  assert.deepEqual(sent, [
    ['odk-personal-agent-status', { state: 'unavailable' }],
    ['odk-personal-agent-status', { state: 'idle' }],
  ], 'Provider startup revokes the previous view before publishing its snapshot')
  sent.length = 0
  onRemoteMic()
  assert.equal(toggles, 0)
  assert.equal(sent[0][0], 'odk-personal-agent-mic')
  sent.length = 0
  const toggle = handlers.get('odk-personal-agent-toggle')
  const result = toggle()
  assert.equal(result.accepted, true)
  assert.equal(sent[0][1].state, 'starting')
  assert.equal(toggles, 1)
  assert.equal(toggle().accepted, false)
  assert.equal(toggles, 1, 'Pending start is not toggled twice')
  sent.length = 0
  publishStatus({ state: 'idle' })
  assert.equal(sent.length, 0, 'Immediate old idle acknowledgement cannot hide Preparing')
  assert.equal(toggle().accepted, false)
  for (const busy of ['transcribing', 'thinking']) {
    state = busy
    publishStatus({ state, transcript: 'Input', message: 'Partial' })
    sent.length = 0
    assert.equal(toggle().accepted, false)
    assert.equal(toggles, 1)
    assert.equal(sent.length, 0, 'Busy request is not replaced by Preparing')
  }
  state = 'recording'
  publishStatus({ state })
  sent.length = 0
  assert.equal(toggle().accepted, true)
  assert.equal(sent[0][1].state, 'sending')
  assert.equal(toggle().accepted, false)
  sent.length = 0
  publishStatus({ state: 'recording' })
  assert.equal(sent.length, 0, 'Immediate old recording acknowledgement cannot reopen Listening')
  assert.equal(toggle().accepted, false)
  assert.equal(toggles, 2)
  state = 'idle'
  publishStatus({ state, message: 'Complete' })
  sent.length = 0
  connected = false
  assert.equal(toggle().accepted, false)
  assert.equal(sent[0][1].state, 'unavailable')
  assert.equal(sent[0][1].activated, true)
  sent.length = 0
  onInput('right')
  assert.equal(sent[0][0], 'odk-remote-input')
  assert.equal(sent[0][1].input, 'right')
  onInput({ input: 'action', action: 'select' })
  assert.deepEqual(sent.at(-1), ['odk-remote-input', { input: 'action', action: 'select' }])
})
