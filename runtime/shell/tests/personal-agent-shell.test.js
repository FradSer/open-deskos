const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

test('voice preload exposes bounded control and status separately from monitoring', async () => {
  const exposed = {}
  const calls = []
  const listeners = new Map()
  vm.runInNewContext(fs.readFileSync('src/preload.js', 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api } },
      ipcRenderer: {
        invoke: async (channel) => { calls.push(channel); return { state: 'idle' } },
        on: (channel, handler) => listeners.set(channel, handler),
        removeListener: (channel) => listeners.delete(channel),
      },
    }),
  })
  await exposed.odkPersonalAgent.toggle()
  await exposed.odkPersonalAgent.cancelRecording()
  await exposed.odkPersonalAgent.getStatus()
  assert.deepEqual(calls, ['odk-personal-agent-toggle', 'odk-personal-agent-cancel', 'odk-personal-agent-status'])
  let state
  const unsubscribe = exposed.odkPersonalAgent.subscribe((update) => { state = update.state })
  listeners.get('odk-personal-agent-status')(null, { state: 'recording' })
  assert.equal(state, 'recording')
  unsubscribe()
  assert.equal(listeners.size, 0)
  let micCalls = 0
  const stopMic = exposed.odkPersonalAgent.onMic((...args) => {
    assert.equal(args.length, 0, 'MIC exposes no IPC event or payload')
    micCalls += 1
  })
  listeners.get('odk-personal-agent-mic')({ sender: 'private' }, { ignored: true })
  assert.equal(micCalls, 1)
  stopMic()
  assert.equal(listeners.size, 0)
})

function inputHarness(toggle = async () => ({ accepted: true })) {
  let listener,micListener,toggles=0,subscriptions=0;const events=new Map()
  const window={addEventListener:(name,callback)=>events.set(name,callback),odkPersonalAgent:{
    subscribe:callback=>{listener=callback;return()=>{subscriptions++}},onMic:callback=>{micListener=callback;return()=>{subscriptions++}},
    toggle:()=>{toggles++;return toggle()},
  }}
  vm.runInNewContext(fs.readFileSync('src/renderer/core/personal-agent-status.js','utf8'),{
    window,document:new Proxy({}, {get(){throw Error('The input controller must not create a popup or inspect focus')}}),
  })
  return {window,events,status:value=>listener(value),mic:()=>micListener(),toggles:()=>toggles,released:()=>subscriptions}
}

test('voice control never creates a dialog or captures App input',async()=>{
 const f=inputHarness()
 for(const state of ['idle','starting','recording','sending','transcribing','thinking','error','unavailable'])f.status({state,activated:true,message:'Actual reply'})
 assert.equal(f.window.odkPersonalAgentStatus,undefined)
 assert.equal(f.events.has('keydown'),false)
 assert.equal(f.events.has('odk-personal-agent-visibility'),false)
 assert.equal((await f.mic()).accepted,true);assert.equal(f.toggles(),1)
 f.events.get('pagehide')();assert.equal(f.released(),2)
})

test('microphone control preserves pending and busy guards without popup state',async()=>{
 let resolve;const f=inputHarness(()=>new Promise(done=>{resolve=done}));f.status({state:'idle'})
 const pending=f.mic();assert.equal(f.toggles(),1)
 assert.equal((await f.mic()).accepted,false);assert.equal(f.toggles(),1)
 resolve({accepted:true});await pending
 for(const state of ['starting','sending','transcribing','thinking']){f.status({state});assert.equal((await f.mic()).accepted,false)}
 assert.equal(f.toggles(),1)
 f.status({state:'recording'});const submitted=f.mic();assert.equal(f.toggles(),2);resolve({accepted:true});await submitted
})

test('a refused or failed microphone toggle is recoverable without opening feedback',async()=>{
 for(const toggle of [async()=>false,async()=>({accepted:false}),async()=>{throw Error('Offline')}]) {
  const f=inputHarness(toggle);f.status({state:'idle'})
  assert.equal((await f.mic()).accepted,false);assert.equal((await f.mic()).accepted,false)
  assert.equal(f.toggles(),2);assert.equal(f.window.odkPersonalAgentStatus,undefined)
 }
})

// This DOM surface only mounts the real plugin and dispatches public events.
// Production code owns the requests, revision checks and cleanup behavior.
function nativeConfigPageHarness(configure, openAuthUrl = async () => true, controls = {}) {
  const elements = new Map(), cleanups = [], shellListeners = new Map(), sent = []
  const record = (name, handler) => { if (!shellListeners.has(name)) shellListeners.set(name, []); shellListeners.get(name).push(handler) }
  const forget = (name, handler) => { const list = shellListeners.get(name) || []; const index = list.indexOf(handler); if (index >= 0) list.splice(index, 1) }
  const document = { hidden: false, activeElement: null, addEventListener: record, removeEventListener: forget, getElementById() { return null } }
  const initiallyHidden = new Set(['.agent-pi-form', '.agent-pi-secret-label'])
  function element(key = '') {
    if (elements.has(key)) return elements.get(key)
    const handlers = new Map()
    const node = {
      value: '', textContent: '', hidden: initiallyHidden.has(key), disabled: false,
      dataset: {}, childNodes: [], children: [], scrollHeight: 46, scrollTop: 0,
      style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
      setAttribute(name, value) { this[name] = value }, removeAttribute(name) { delete this[name] },
      focus() { document.activeElement = this }, contains(target) { for (let node = target; node; node = node.parentElement) if (node === this) return true; return false },
      addEventListener(type, handler) { handlers.set(type, handler) },
      removeEventListener(type, handler) { if (handlers.get(type) === handler) handlers.delete(type) },
      querySelector(selector) {
        if (selector === 'input:checked') return this.querySelectorAll('input').find(child => child.checked) || null
        const child = element(`${key} ${selector}`); child.parentElement = this; return child
      },
      querySelectorAll(selector) { return this.children.flatMap(child => [...(child.tagName === selector.toUpperCase() ? [child] : []), ...child.querySelectorAll(selector)]) },
      closest(selector) { return this.tagName === selector.toUpperCase() ? this : this.parentElement?.closest(selector) || null },
      replaceChildren(...children) { this.children = this.childNodes = []; this.append(...children) },
      append(...children) { for (const child of children) { child.remove(); child.parentElement = this; this.children.push(child) } },
      prepend(child) { child.remove(); child.parentElement = this; this.children.unshift(child) },
      remove() { const siblings = this.parentElement?.children; if (siblings) siblings.splice(siblings.indexOf(this), 1); this.parentElement = null },
      scrollTo() {}, getBoundingClientRect() { return { top: 0, bottom: 46, width: 320, height: 46 } },
      requestSubmit() { return this.fire('submit') },
      fire(type, extra = {}) {
        const event = { target: this, key: '', preventDefault() { this.defaultPrevented = true },
          stopPropagation() { this.propagationStopped = true }, stopImmediatePropagation() { this.immediatePropagationStopped = true }, ...extra }
        const result = handlers.get(type)?.(event)
        return result === undefined ? event : result
      },
    }
    elements.set(key, node)
    return node
  }
  document.createElement = tag => { const node = element(`created-${tag}-${elements.size}`); node.tagName = tag.toUpperCase(); return node }
  let plugin, render
  const window = {
    document, addEventListener: record, removeEventListener: forget,
    odkPlugins: { register(value) { plugin = value } },
    odkPersonalAgentAvatar: { mount: () => ({ engage() {}, destroy() {}, update() {}, intent: () => 'fixture-intent', fail() {} }), phaseFor: () => 'idle' },
    odkPersonalAgentReply: { render(target, message) { target.textContent = message } },
    odkPersonalAgent: { supportsVoiceInput: false, configure, openAuthUrl, ...controls,
      sendText: async text => { sent.push(text); return { accepted: true } },
      subscribe: listener => { render = listener; return () => {} }, getStatus: () => new Promise(() => {}) },
  }
  vm.runInNewContext(fs.readFileSync('src/renderer/plugins/personal-agent.js', 'utf8'), {
    window, document, localStorage: { getItem: () => null }, setTimeout, clearTimeout, TextEncoder,
    getComputedStyle: () => ({ lineHeight: '20', paddingTop: '0', paddingBottom: '0' }),
  })
  const page = element('page')
  page.querySelector = selector => element(selector)
  plugin.mount(page, { trackCleanup: fn => cleanups.push(fn) })
  return {
    element, sent, render,
    stopControl() { return element('.agent-composer').children.find(node => node.className?.split(' ').includes('agent-stop')) },
    type(value) { const input = element('textarea'); input.value = value; return input.fire('input') },
    press(key, extra = {}) {
      const event = { key, target: document.activeElement || element('textarea'), preventDefault() { this.defaultPrevented = true },
        stopPropagation() { this.propagationStopped = true }, stopImmediatePropagation() { this.immediatePropagationStopped = true }, ...extra }
      for (const handler of [...(shellListeners.get('keydown') || [])]) handler(event)
      return event
    },
    focused() { return document.activeElement },
    open(mode) { this.type(`/${mode}`); return element('.agent-composer').fire('submit') },
    close() { return element('.agent-pi-close').fire('click') },
    release() { for (const fn of [...cleanups].reverse()) fn() },
  }
}
const configSnapshot = id => ({ providers: [], models: [{ provider: 'fixture', id, name: id }], selected: { provider: 'fixture', id }, thinkingLevels: ['off'], thinkingLevel: 'off', busy: false })
const flushConfigPage = async () => { for (let n = 0; n < 6; n++) await Promise.resolve() }

test('the composer binds Stop to the displayed response and ignores old controls and late receipts', async t => {
  const calls = []
  const { promise, resolve } = Promise.withResolvers()
  const f = nativeConfigPageHarness(undefined, undefined, {
    stopTurn(id) { calls.push(id); return calls.length === 1 ? promise : { sent: true } },
  })
  t.after(() => f.release())
  const id = '473ff80b-3f0a-44f7-a474-fe7526bb4f98'
  const next = 'ed951197-7200-4cab-8828-9f4f33a48556'
  const active = { state: 'thinking', ownerTurnId: id, stopInput: true }
  f.type('Draft stays here')
  for (const invalid of [{ state: 'idle' }, { state: 'unavailable' }, { state: 'recording' },
    { stopInput: false }, { ownerOnly: true }, { replyTo: {} }, { ownerTurnId: id.toUpperCase() }]) {
    f.render({ ...active, ...invalid })
    assert.equal(f.stopControl(), undefined)
  }
  f.render(active)
  const old = f.stopControl()
  assert.equal(old?.['aria-label'], 'Stop response')
  assert.equal(old.type, 'button')
  assert.match(old.innerHTML, /data-tabler="player-stop"/)
  assert.equal(f.element('.agent-send').hidden, true)
  const pending = old.fire('click')
  assert.equal(old.disabled, true)
  f.render(active)
  assert.equal(f.stopControl(), old)
  old.fire('click')
  assert.deepEqual(calls, [id])
  f.render({ ...active, ownerTurnId: next })
  const current = f.stopControl()
  assert.notEqual(current, old)
  resolve({ sent: false })
  await pending
  assert.equal(current.disabled, false)
  assert.equal(f.element('.agent-input-notice').hidden, true)
  old.fire('click')
  await current.fire('click')
  assert.deepEqual(calls, [id, next])
  assert.equal(current.disabled, true)
  assert.equal(f.element('.agent-state').textContent, 'Thinking...')
  f.render({ state: 'idle', ownerTurnId: next })
  assert.equal(f.stopControl(), undefined)
  assert.equal(f.element('.agent-send').hidden, false)
  assert.equal(f.element('textarea').value, 'Draft stays here')
  assert.deepEqual(f.sent, [])
})

test('completion returns keyboard focus and retires a Stop button before a delayed click', async t => {
  const calls = []
  const f = nativeConfigPageHarness(undefined, undefined, { stopTurn(id) { calls.push(id); return { sent: true } } })
  t.after(() => f.release())
  const active = { state: 'thinking', ownerTurnId: '473ff80b-3f0a-44f7-a474-fe7526bb4f98', stopInput: true }
  f.render(active)
  const old = f.stopControl()
  old.focus()
  f.render({ state: 'idle', ownerTurnId: active.ownerTurnId })
  assert.equal(f.focused() === f.element('textarea'), true)
  f.render({ ...active, ownerTurnId: 'ed951197-7200-4cab-8828-9f4f33a48556' })
  await old.fire('click')
  assert.deepEqual(calls, [])
  assert.equal(f.stopControl().disabled, false)
})

test('dismissed Stop controls and older preload versions cannot send a pending turn', async () => {
  const active = { state: 'thinking', ownerTurnId: '473ff80b-3f0a-44f7-a474-fe7526bb4f98', stopInput: true }
  const legacy = nativeConfigPageHarness()
  legacy.render(active)
  assert.equal(legacy.stopControl(), undefined)
  legacy.release()
  const calls = []
  const f = nativeConfigPageHarness(undefined, undefined, { stopTurn(id) { calls.push(id); return { sent: false } } })
  f.render(active)
  const button = f.stopControl()
  await button.fire('click')
  assert.equal(button.disabled, false)
  assert.equal(f.element('.agent-input-notice').hidden, false)
  f.release()
  button.fire('click')
  assert.deepEqual(calls, [active.ownerTurnId])
})

test('native configuration reloads a reopened mode after an older list settles', async () => {
  let resolveOld, resolveNew, lists = 0
  const f = nativeConfigPageHarness(command => {
    if (command.action !== 'list') return Promise.resolve({})
    if (++lists === 1) return new Promise(resolve => { resolveOld = resolve })
    return new Promise(resolve => { resolveNew = resolve })
  })
  try {
    const old = f.open('login')
    f.close()
    const reopened = f.open('model')
    resolveOld(configSnapshot('obsolete-model'))
    await old; await flushConfigPage()
    assert.equal(lists, 2, 'reopened mode must receive its own current list')
    assert.equal(f.element('.agent-pi-form [type="submit"]').disabled, true, 'old finally cannot release a newer pending request')
    resolveNew(configSnapshot('current-model'))
    await reopened; await flushConfigPage()
    assert.equal(f.element('.agent-pi-form').hidden, false)
    assert.equal(f.element('.agent-pi-choice').value, JSON.stringify(['fixture', 'current-model']))
    assert.equal(f.element('.agent-pi-form [type="submit"]').disabled, false)
    assert.doesNotMatch(f.element('.agent-pi-status').textContent, /Loading|obsolete/)
  } finally { f.release() }
})

test('native authentication navigation cannot publish stale results after a mode change or release', async t => {
  for (const outcome of ['false', 'reject']) for (const boundary of ['new-mode', 'release']) await t.test(`${outcome} after ${boundary}`, async () => {
    let settle
    const oldUrl = 'https://provider.example/stale-login'
    const f = nativeConfigPageHarness(async () => ({ ...configSnapshot('current-model'),
      login: { state: 'prompt', event: { url: oldUrl } } }), () => new Promise((resolve, reject) => {
      settle = () => outcome === 'reject' ? reject(Error('Fixture navigation rejected')) : resolve(false)
    }))
    let released = false
    try {
      await f.open('login')
      assert.equal(f.element('.agent-pi-auth-link').hidden, false)
      assert.equal(f.element('.agent-pi-auth-link').href, oldUrl)
      f.element('.agent-pi-auth-link').fire('click')
      if (boundary === 'release') { f.release(); released = true }
      else { f.close(); await f.open('model') }
      const status = f.element('.agent-pi-status'), before = status.textContent
      settle(); await flushConfigPage()
      assert.equal(status.textContent, before, 'superseded navigation must not mutate current or released status')
      assert.ok(!status.textContent.includes(oldUrl), 'old login URL stays out of the current status')
    } finally { if (!released) f.release() }
  })
})

test('slash drafts do not open menus or intercept navigation keys', async () => {
  const calls = []
  const f = nativeConfigPageHarness(async command => { calls.push(command); return configSnapshot('current-model') })
  try {
    const input = f.element('textarea')
    for (const value of ['/', '/mo', '/zz', 'Keep this draft', 'path/to/file', 'ask /model']) {
      f.type(value)
      for (const key of ['ArrowDown', 'ArrowUp', 'Tab', 'Escape']) {
        const event = input.fire('keydown', { key })
        assert.ok(!event.defaultPrevented, key + ' keeps its normal behavior')
      }
      assert.equal(input.value, value)
      assert.equal(input['aria-haspopup'], undefined)
      assert.equal(input['aria-activedescendant'], undefined)
      assert.equal(f.element('.agent-pi-form').hidden, true)
    }
    assert.deepEqual(calls, [])
    assert.deepEqual(f.sent, [])
  } finally { f.release() }
})

test('ordinary slash text submits without becoming configuration', async () => {
  const f = nativeConfigPageHarness(async () => configSnapshot('current-model'))
  try {
    f.type('/model/extra')
    const enter = f.element('textarea').fire('keydown', { key: 'Enter' })
    assert.equal(enter.defaultPrevented, true)
    await flushConfigPage()
    assert.deepEqual(f.sent, ['/model/extra'])
    assert.equal(f.element('.agent-pi-form').hidden, true)
  } finally { f.release() }
})

test('exact configuration commands use an ephemeral conversation row and inline choices', async () => {
  const f = nativeConfigPageHarness(async () => ({ ...configSnapshot('current-model'), providers: [{ id: 'fixture', name: 'Fixture', methods: ['api_key'] }] }))
  try {
    for (const mode of ['login', 'model', 'thinking']) {
      await f.open(mode)
      const form = f.element('.agent-pi-form'), article = form.closest('article')
      assert.equal(form.hidden, false)
      assert.ok(article, 'configuration belongs to a conversation message')
      assert.ok(f.element('.agent-conversation').contains(form))
      const radios = f.element('.agent-pi-choice').querySelectorAll('input')
      assert.ok(radios.length > 0)
      assert.ok(radios.every(radio => radio.type === 'radio'))
      assert.equal(f.element('textarea').value, '')
      f.element('.agent-pi-value').value = 'synthetic-secret'
      f.close()
      assert.equal(form.hidden, true)
      assert.equal(f.element('.agent-pi-value').value, '')
      assert.equal(article.parentElement, null, 'closing removes the transient row')
      assert.ok(!f.element('.agent-conversation').contains(form))
    }
    assert.deepEqual(f.sent, [], 'configuration never enters persisted chat')
  } finally { f.release() }
})
