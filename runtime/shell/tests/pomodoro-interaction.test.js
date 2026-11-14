const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const renderer = path.join(__dirname, '../src/renderer/plugins')

// The Tile stays a display-only instrument and owns no session, so only the
// built-in view module loads. Time is a controlled clock, the way the other
// harnesses in this repository control it.
function clock(start = Date.parse('2026-01-01T00:00:00Z')) {
  let now = start
  const ControlledDate = class extends Date {
    static now() { return now }
  }
  ControlledDate.now = () => now
  return { ControlledDate, advance: (ms) => { now += ms } }
}

function setup(implementation = 'default') {
  const plugins = new Map()
  const time = clock()
  const services = new Map()
  const sandbox = {
    Date: time.ControlledDate,
    odkServices: { get: id => services.get(id), registerService: (id, value) => services.set(id, value) },
    console: { error() {} },
    odkPlugins: {
      register(plugin) {
        plugins.set(plugin.id, plugin)
      },
    },
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  const file = implementation === 'default' ? path.join(renderer, 'apps.js') : path.join(__dirname, 'fixtures/builtin-view-replacements.js')
  vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox)
  for (const plugin of sandbox.odkBuiltinViewReplacements || []) plugins.set(plugin.id, plugin)
  vm.runInContext(fs.readFileSync(path.join(renderer, 'pomodoro.js'), 'utf8'), sandbox)
  time.plugins = plugins
  time.focus = services.get('odk.service.focus')
  return time
}

function element() {
  const classes = new Set()
  const listeners = new Map()
  return {
    textContent: '',
    hidden: false,
    dataset: {},
    children: [],
    ownerDocument: { createElement: () => element() },
    append(...children) { this.children.push(...children) },
    querySelector(selector) {
      for (const child of this.children) {
        if (selector === `#${child.id}`) return child
        const match = child.querySelector(selector)
        if (match) return match
      }
      return null
    },
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
      contains: (value) => classes.has(value),
      toggle: (value, force) => (force ? classes.add(value) : classes.delete(value)),
    },
    addEventListener(type, handler) { listeners.set(type, handler) },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type) },
    click() { listeners.get('click')?.() },
    change(value) { this.value = value; listeners.get('change')?.() },
  }
}

function mountApp(existing, implementation = 'default') {
  const time = existing ?? setup(implementation)
  const app = time.plugins.get('odk.app.pomodoro')
  assert.ok(app, 'odk.app.pomodoro must be registered')
  const nodes = new Map()
  const container = {
    ...element(),
    innerHTML: '',
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, element().querySelector.call(this, selector) || element())
      return nodes.get(selector)
    },
  }
  const cleanups = []
  let tick
  const mount = app.lifecycle?.mount || app.mount
  mount(container, {
    trackCleanup(callback) { cleanups.push(callback) },
    onTick(callback) { tick = callback },
  })
  return {
    app, container, cleanups, focus: time.focus, tile: time.plugins.get('odk.tile.pomodoro'), advance: time.advance, tick: () => tick(),
    dial: container.querySelector('#pomodoro-dial'),
    state: container.querySelector('#pomodoro-state'),
    toggle: container.querySelector('#pomodoro-toggle'),
    reset: container.querySelector('#pomodoro-reset'),
    duration: container.querySelector('#pomodoro-duration'),
    next: container.querySelector('#pomodoro-next'),
    rounds: container.querySelector('#pomodoro-rounds'),
    stats: container.querySelector('#pomodoro-stats'),
    skip: container.querySelector('#pomodoro-skip'),
    reopen: () => mountApp(time),
  }
}

for (const implementation of ['default', 'independent']) {
const mount = () => mountApp(undefined, implementation)
const scenario = (name, run) => test(`${implementation}: ${name}`, run)

scenario('the Pomodoro App starts, pauses, resumes, and resets one session', () => {
  const app = mount()

  assert.ok(app.dial)
  assert.equal(app.dial.textContent, '25:00')
  assert.equal(app.state.textContent, 'Focus')
  assert.equal(app.toggle.textContent, 'Start')
  assert.equal(app.reset.hidden, true)

  app.toggle.click()
  assert.equal(app.state.textContent, 'Focusing')
  assert.equal(app.toggle.textContent, 'Pause')
  assert.equal(app.reset.hidden, false)
  assert.equal(app.dial.classList.contains('is-running'), true)

  app.toggle.click()
  assert.equal(app.state.textContent, 'Paused')
  assert.equal(app.toggle.textContent, 'Resume')
  assert.equal(app.reset.hidden, false)
  assert.equal(app.dial.classList.contains('is-running'), false)

  app.toggle.click()
  assert.equal(app.state.textContent, 'Focusing')
  assert.equal(app.toggle.textContent, 'Pause')

  app.reset.click()
  assert.equal(app.dial.textContent, '25:00')
  assert.equal(app.state.textContent, 'Focus')
  assert.equal(app.toggle.textContent, 'Start')
  assert.equal(app.reset.hidden, true)
})

scenario('the App selects an idle duration without changing an active session', () => {
  const app = mount()
  assert.equal(app.duration.value, '25')
  assert.equal(app.duration.disabled, false)

  app.duration.change('45')
  assert.equal(app.dial.textContent, '45:00')
  assert.equal(app.focus.snapshot().duration, 2700)
  app.toggle.click()
  assert.equal(app.duration.disabled, true)
  app.duration.change('15')
  assert.equal(app.duration.value, '45')
  assert.equal(app.focus.snapshot().duration, 2700)

  app.advance(60000)
  app.toggle.click()
  app.duration.change('15')
  assert.equal(app.dial.textContent, '44:00')
  assert.equal(app.duration.value, '45')
  assert.equal(app.duration.disabled, true)

  for (const cleanup of app.cleanups) cleanup()
  const reopened = app.reopen()
  assert.equal(reopened.dial.textContent, '44:00')
  assert.equal(reopened.duration.value, '45')
  reopened.toggle.click()
  reopened.advance(44 * 60000)
  reopened.tick()
  assert.equal(reopened.state.textContent, 'Completed')
  assert.equal(reopened.duration.disabled, true)
  reopened.reset.click()
  assert.equal(reopened.dial.textContent, '45:00')
  assert.equal(reopened.duration.disabled, false)
  reopened.duration.change('90')
  assert.equal(reopened.duration.value, '45')
  reopened.duration.change('15')
  assert.equal(reopened.dial.textContent, '15:00')
  assert.equal(reopened.focus.snapshot().duration, 900)
})

scenario('the shared Tick counts a running session down and completes it at zero', () => {
  const app = mount()
  app.toggle.click()
  assert.equal(app.dial.textContent, '25:00')

  app.advance(2000)
  app.tick()
  assert.equal(app.dial.textContent, '24:58')
  assert.equal(app.state.textContent, 'Focusing')

  app.advance(1498 * 1000)
  app.tick()
  assert.equal(app.dial.textContent, '00:00')
  assert.equal(app.state.textContent, 'Completed')
  assert.equal(app.toggle.textContent, 'Start short break')
  assert.equal(app.reset.hidden, false)
})

scenario('a paused session keeps its remaining time while time passes', () => {
  const app = mount()
  app.toggle.click()
  app.advance(60 * 1000)
  app.tick()
  assert.equal(app.dial.textContent, '24:00')

  app.toggle.click()
  app.advance(10 * 60 * 1000)
  app.tick()
  assert.equal(app.dial.textContent, '24:00')
  assert.equal(app.state.textContent, 'Paused')

  app.toggle.click()
  assert.equal(app.state.textContent, 'Focusing')
  app.advance(1000)
  app.tick()
  assert.equal(app.dial.textContent, '23:59')
})

scenario('a session keeps its remaining time after the App is closed and reopened', () => {
  const first = mount()
  first.toggle.click()
  first.advance(300 * 1000)
  first.tick()
  assert.equal(first.dial.textContent, '20:00')

  for (const cleanup of first.cleanups.splice(0)) cleanup()

  const reopened = first.reopen()
  assert.equal(reopened.dial.textContent, '20:00')
  assert.equal(reopened.state.textContent, 'Focusing')
  assert.equal(reopened.toggle.textContent, 'Pause')
})

scenario('a session that ended while the App was closed reads as completed', () => {
  const first = mount()
  first.toggle.click()
  first.advance(30 * 60 * 1000)
  for (const cleanup of first.cleanups.splice(0)) cleanup()

  const reopened = first.reopen()
  assert.equal(reopened.dial.textContent, '00:00')
  assert.equal(reopened.state.textContent, 'Completed')
  assert.equal(reopened.toggle.textContent, 'Start short break')
  assert.equal(reopened.stats.textContent, 'This run: 1 focus block · 25 min')
  assert.equal(reopened.reset.hidden, false)
})

scenario('closing the App releases its view, its Tick, and its listeners', () => {
  const app = mount()
  for (const cleanup of app.cleanups.splice(0)) cleanup()

  // The released view can no longer be written by the shared session state.
  app.app.handleAction({ action: 'start' })
  assert.equal(app.state.textContent, 'Focus')
  assert.equal(app.toggle.textContent, 'Start')
})

scenario('App actions drive the same session the controls do', () => {
  const app = mount()
  assert.equal(typeof app.app.handleAction, 'function')

  assert.equal(app.app.handleAction({ action: 'resume' }), false)
  assert.equal(app.state.textContent, 'Focus')
  assert.equal(app.app.handleAction({ action: 'start' }), true)
  assert.equal(app.state.textContent, 'Focusing')
  assert.equal(app.toggle.textContent, 'Pause')

  app.app.handleAction({ action: 'pause' })
  assert.equal(app.state.textContent, 'Paused')
  assert.equal(app.toggle.textContent, 'Resume')

  assert.equal(app.app.handleAction({ action: 'resume' }), true)
  assert.equal(app.state.textContent, 'Focusing')

  app.app.handleAction({ action: 'stop' })
  assert.equal(app.dial.textContent, '25:00')
  assert.equal(app.state.textContent, 'Focus')
  assert.equal(app.reset.hidden, true)
})

scenario('repeating Start retains the original deadline', () => {
  const app = mount()
  app.app.handleAction({ action: 'start' })
  app.advance(100)
  app.app.handleAction({ action: 'start' })
  app.advance(1499900)
  app.tick()
  assert.equal(app.state.textContent, 'Completed')
  assert.equal(app.dial.textContent, '00:00')
})

scenario('the Start App action begins a new focus session after an unobserved completion', () => {
  const app = mount()
  app.toggle.click()
  app.advance(26 * 60 * 1000)
  assert.equal(app.app.handleAction({ action: 'start' }), true)
  assert.equal(app.state.textContent, 'Focusing')
  assert.equal(app.dial.textContent, '25:00')
  assert.equal(app.toggle.textContent, 'Pause')
})

scenario('clicking a stale Pause at expiry does not start the next phase', () => {
  const app = mount()
  app.toggle.click()
  app.advance(25 * 60000)
  assert.equal(app.toggle.textContent, 'Pause')
  app.toggle.click()
  assert.equal(app.toggle.textContent, 'Start short break')
  assert.equal(app.dial.textContent, '00:00')
})

scenario('four completed focus blocks lead to a long break and a new cycle', () => {
  const app = mount()
  app.duration.change('15')
  app.toggle.click()
  for (let round = 1; round <= 4; round += 1) {
    app.advance(15 * 60000)
    app.tick()
    app.tick()
    assert.equal(app.rounds.textContent, `${round} of 4 focus rounds`)
    assert.equal(app.focus.snapshot().completedFocus, round)
    if (round < 4) {
      assert.equal(app.next.textContent, 'Next: Short break · 5 min')
      assert.equal(app.toggle.textContent, 'Start short break')
      assert.equal(app.skip.hidden, false)
      app.skip.click()
    }
  }

  assert.equal(app.next.textContent, 'Next: Long break · 15 min')
  assert.equal(app.stats.textContent, 'This run: 4 focus blocks · 60 min')
  app.toggle.click()
  assert.equal(app.state.textContent, 'Long break · On break')
  assert.equal(app.dial.textContent, '15:00')
  app.advance(15 * 60000)
  app.tick()
  assert.equal(app.toggle.textContent, 'Start focus')
  app.toggle.click()
  assert.equal(app.rounds.textContent, '0 of 4 focus rounds')
  app.advance(60000)
  app.reset.click()
  assert.equal(app.stats.textContent, 'This run: 4 focus blocks · 60 min')
})

scenario('unsupported actions leave the session unchanged', () => {
  const app = mount()
  assert.equal(app.app.handleAction({ action: 'unknown' }), false)
  assert.equal(app.state.textContent, 'Focus')
  assert.equal(app.dial.textContent, '25:00')
})

scenario('the resting Home Widget makes no stale session-state claim', () => {
  const app = mount()
  app.toggle.click()
  const el = { innerHTML: '' }
  app.tile.mount(el)
  assert.equal(app.tile.state, 'App timer')
  assert.match(el.innerHTML, /pomodoro-context">Focus/)
  assert.doesNotMatch(el.innerHTML, /Not started/)
  // The dial identifies the instrument: no title repeats the App name, and no label
  // claims that a session has started.
  assert.doesNotMatch(el.innerHTML, /widget-heading|pomodoro-head|Ready/)
})
scenario('the Widget reads the App session and releases its read-only subscription', () => {
  const app = mount()
  const nodes = new Map()
  const el = { innerHTML: '', dataset: {}, querySelector(selector) {
    if (!nodes.has(selector)) nodes.set(selector, { textContent: '', hidden: false, style: {} })
    return nodes.get(selector)
  } }
  const cleanups = []
  let tick
  app.tile.mount(el, { focus: app.focus, onTick(callback) { tick = callback }, trackCleanup(fn) { cleanups.push(fn) } })
  const read = selector => nodes.get(selector).textContent
  const states = selector => ({ text: nodes.get(selector).textContent, hidden: nodes.get(selector).hidden })
  assert.equal(read('.ring-mmss'), '25:00')
  assert.deepEqual(states('.pomodoro-state'), { text: '', hidden: true })
  assert.deepEqual(Object.keys(app.focus).sort(), ['snapshot', 'subscribe'])
  app.duration.change('15')
  assert.equal(read('.ring-mmss'), '15:00')
  app.toggle.click()
  // A running session states the App's own word; only the removed Ready label is gone.
  assert.deepEqual(states('.pomodoro-state'), { text: 'Focusing', hidden: false })
  app.advance(61000)
  tick()
  assert.equal(read('.ring-mmss'), '13:59')
  app.toggle.click()
  assert.deepEqual(states('.pomodoro-state'), { text: 'Paused', hidden: false })
  app.advance(60000)
  tick()
  assert.equal(read('.ring-mmss'), '13:59')
  app.toggle.click()
  for (const cleanup of app.cleanups) cleanup()
  app.advance(1000)
  tick()
  assert.equal(read('.ring-mmss'), '13:58')
  app.advance(14 * 60000)
  tick()
  const reopened = app.reopen()
  assert.equal(reopened.stats.textContent, 'This run: 1 focus block · 15 min')
  reopened.toggle.click()
  assert.equal(read('.pomodoro-context'), 'Short break')
  assert.equal(read('.ring-mmss'), '05:00')
  reopened.advance(60 * 1000)
  reopened.toggle.click()
  assert.deepEqual(states('.pomodoro-state'), { text: 'Paused', hidden: false })
  assert.equal(read('.ring-mmss'), '04:00')
  reopened.skip.click()
  assert.equal(read('.pomodoro-context'), 'Focus')
  assert.equal(read('.ring-mmss'), '15:00')
  for (const cleanup of cleanups) cleanup()
  reopened.advance(60 * 1000)
  tick()
  assert.equal(read('.ring-mmss'), '15:00')
})

scenario('the Widget follows a replaced focus reader and rejects late readings', () => {
  const app = mount()
  const nodes = new Map(), callbacks = []
  const el = { innerHTML: '', querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, { textContent: '', style: {} }); return nodes.get(selector) } }
  let current = app.focus, tick, oldCallback, released = 0
  const old = current
  current = { snapshot: old.snapshot, subscribe(callback) { oldCallback = callback; return () => { released += 1 } } }
  app.tile.mount(el, { get focus() { return current }, onTick(fn) { tick = fn }, trackCleanup(fn) { callbacks.push(fn) } })
  current = { snapshot: () => ({ mode: 'paused', state: 'Paused', time: '12:34', remaining: 754, duration: 1500 }), subscribe: () => () => {} }
  oldCallback({ mode: 'running', state: 'Focusing', time: '00:01', remaining: 1, duration: 1500 })
  assert.equal(nodes.get('.ring-mmss').textContent, '25:00')
  tick()
  assert.equal(released, 1)
  assert.equal(nodes.get('.ring-mmss').textContent, '12:34')
  current = null
  tick()
  assert.equal(nodes.get('.ring-mmss').textContent, '--:--')
  for (const cleanup of callbacks) cleanup()
})

}
