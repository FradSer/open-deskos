const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { projectFutuPresentation } = require('../src/plugins/readings/futu')

const registrySource = fs.readFileSync('src/renderer/core/registry.js', 'utf8')
const tileSource = fs.readFileSync('src/renderer/plugins/futu.js', 'utf8')

function mountWith(reading, height = 400, app = false, read) {
  let current = reading
  const nodes = new Map()
  const attributes = new Map()
  const el = {
    innerHTML: '',
    dataset: {},
    clientHeight: height,
    querySelector(selector) {
      if (!nodes.has(selector)) {
        nodes.set(selector, {
          textContent: '',
          dataset: {},
          value: '',
          events: new Map(),
          addEventListener(type, listener) { this.events.set(type, listener) },
          removeEventListener(type) { this.events.delete(type) },
          className: '',
          style: {},
          scrollWidth: 0,
          clientWidth: 100,
          parentElement: null,
          querySelectorAll: () => [],
          classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
          setAttribute: (name, value) => attributes.set(`${selector}:${name}`, value),
        })
      }
      return nodes.get(selector)
    },
  }
  const listeners = new Set()
  const root = { odkPluginHost: require('../src/plugin-host'), odkPlatform: {
    getFutuHoldings: async () => projectFutuPresentation(read ? await read() : current),
    onDataChanged(callback) { listeners.add(callback); return () => listeners.delete(callback) },
  } }
  const sandbox = { window: root, globalThis: root }
  vm.runInContext(registrySource, vm.createContext(sandbox))
  vm.runInContext(tileSource, vm.createContext(sandbox))
  root.odkPlugins.activate(root.odkPlugins.get(app ? 'odk.app.futu' : 'odk.tile.futu'), el, { onTick: () => () => {} })
  return new Promise((resolve) => setTimeout(() => resolve({ el, nodes, attributes, listeners, setReading(value) { current = value },
    publish(value) { current = value; for (const callback of listeners) callback(['futu-poller']) },
    release: () => root.odkPlugins.deactivate(root.odkPlugins.get(app ? 'odk.app.futu' : 'odk.tile.futu'), el) }), 50))
}

test('the Widget and App show prices and returns without exposing quantities', async () => {
  const reading = { state: 'live', snapshot: { totals: { plRatio: 0.0235, dayByCcy: { USD: 1240.5 } }, positions: [
    { code: 'US.TEM', price: 64.25, qty: 781, dayRatio: 0.031 },
    { code: 'US.SDGR', price: null, dayRatio: -0.012 },
    { code: 'US.TSLA', price: 345.6, dayRatio: 0 },
    { code: 'US.PATH', price: 'NaN', dayRatio: '' },
  ] } }
  for (const expanded of [false, true]) {
    const { el, nodes, attributes } = await mountWith(reading, 220, expanded)
    assert.equal(nodes.get('#futu-value').textContent, '+2.35%')
    assert.equal(attributes.get('#futu-value:aria-label'), 'Today +2.35%')
    const rows = nodes.get('#futu-rows').innerHTML
    if (expanded) assert.match(rows, /aria-label="PATH, price unavailable, daily return unavailable"/)
    else assert.doesNotMatch(rows, /PATH/, 'the Widget retains provider-ranked positions')
    assert.match(rows, /aria-label="SDGR, price unavailable, today -1\.20%"/)
    assert.match(rows, /aria-label="TEM, price 64\.25, today \+3\.10%"/)
    assert.match(rows, /class="futu-price">64\.25<\/span>/)
    assert.doesNotMatch(rows, /781/)
    if (!expanded) assert.equal(nodes.get('#futu-detail').textContent, 'More in App')
    else {
      assert.match(el.innerHTML, /<span>Price<\/span>/)
      assert.match(rows, /aria-label="TSLA, price 345\.60, today 0\.00%"/)
    }
  }
})

test('empty positions do not imply a direction', async () => {
  const { nodes } = await mountWith({ state: 'live', snapshot: { totals: { plRatio: 0 }, positions: [] } })
  assert.equal(nodes.get('#futu-value').textContent, '--')
  assert.equal(nodes.get('#futu-detail').textContent, 'No holdings')
})

test('stale snapshot renders dimmed values with an explicit stale label', async () => {
  const updatedAt = new Date(2026, 8, 18, 14, 32).getTime()
  const { nodes } = await mountWith({ state: 'unavailable', error: 'stale snapshot', updatedAt,
    snapshot: { totals: { plRatio: 0.0235 }, positions: [{ code: 'US.TEM', marketVal: 7311, dayRatio: 0.031 }] } })
  assert.equal(nodes.get('#futu-value').textContent, '+2.35%')
  assert.match(nodes.get('#futu-value').className, /is-stale/)
  assert.match(nodes.get('#futu-detail').textContent, /Stale/)
})

test('non-live states render short honest labels without numbers', async () => {
  for (const [state, label] of [['unconfigured', 'Connect Futu'], ['needs-auth', 'Access required'], ['unavailable', 'Open to refresh'], ['syncing', 'Syncing']]) {
    const { nodes } = await mountWith({ state })
    assert.equal(nodes.get('#futu-value').textContent, '--')
    assert.equal(nodes.get('#futu-detail').textContent, label)
  }
  for (const [state, label] of [['needs-auth', 'Futu access required'], ['unavailable', 'Refresh to retry']]) {
    const { nodes } = await mountWith({ state }, 220, true)
    assert.equal(nodes.get('#futu-detail').textContent, label)
  }
})

test('malformed positions are not presented as an empty portfolio', async () => {
  const { nodes } = await mountWith({ state: 'live', snapshot: { totals: { plRatio: 0 }, positions: {} } })
  assert.equal(nodes.get('#futu-value').textContent, '--')
  assert.equal(nodes.get('#futu-detail').textContent, 'Invalid Futu data')
})

test('mixed currencies suppress only the aggregate in both Futu surfaces', async () => {
  const snapshot = { totals: { plRatio: 1 / 110, dayByCcy: { USD: 10, HKD: 0 } }, positions: [
    { code: 'US.DEMO', price: 50.75, dayRatio: 0.10 }, { code: 'HK.TEST', price: 30, dayRatio: 0 },
  ] }
  for (const app of [false, true]) for (const state of ['live', 'unavailable']) {
    const { nodes, attributes } = await mountWith({ state, snapshot, updatedAt: Date.now() }, 400, app)
    assert.equal(nodes.get('#futu-value').textContent, '--')
    assert.match(attributes.get('#futu-value:aria-label'), /mixed currencies/i)
    assert.match(nodes.get('#futu-detail').textContent, /Mixed currencies/)
    assert.match(nodes.get('#futu-rows').innerHTML, /price 50\.75, today \+10\.00%/)
    if (state === 'unavailable') assert.match(nodes.get('#futu-detail').textContent, /Stale/)
  }
})


test('Futu App searches names and symbols and keeps filters across refreshed readings', async () => {
  const positions = [
    { code: 'US.BETA', name: 'North Cloud', dayRatio: -0.05 },
    { code: 'US.GAMMA', name: 'East Cloud', dayRatio: null },
    { code: 'US.ALPHA', name: 'Alpha', dayRatio: 0.02 },
    { code: 'US.DELTA', name: 'West Cloud', dayRatio: 0.01 },
  ]
  const makeReading = state => ({ state, snapshot: { totals: { plRatio: 0.02 }, positions } })
  const { el, nodes, setReading } = await mountWith(makeReading('live'), 400, true)
  const query = nodes.get('#futu-search'), sort = nodes.get('#futu-order'), rows = nodes.get('#futu-rows')
  const summary = nodes.get('#futu-results')
  assert.match(el.innerHTML, /Search holdings/)
  query.value = 'cloud'
  query.events.get('input')()
  sort.value = 'up-first'
  sort.events.get('change')()
  assert.match(rows.innerHTML, /DELTA.*BETA.*GAMMA/)
  assert.doesNotMatch(rows.innerHTML, /ALPHA/)
  assert.equal(summary.textContent, 'Matching holdings')
  assert.equal(nodes.get('#futu-value').textContent, '+2.00%')

  setReading(makeReading('unavailable'))
  await nodes.get('.reading-refresh').events.get('click')()
  assert.match(rows.innerHTML, /DELTA.*BETA.*GAMMA/)
  assert.match(nodes.get('#futu-detail').textContent, /Stale/)
  setReading(makeReading('live'))
  await nodes.get('.reading-refresh').events.get('click')()
  assert.match(rows.innerHTML, /DELTA.*BETA.*GAMMA/)

  query.value = 'us.alpha'
  query.events.get('input')()
  assert.match(rows.innerHTML, /ALPHA/)
  assert.equal(summary.textContent, 'Matching holdings')
  query.value = 'does not exist'
  query.events.get('input')()
  assert.equal(rows.innerHTML, '')
  assert.equal(summary.textContent, 'No matching holdings')
  assert.equal(nodes.get('#futu-value').textContent, '+2.00%')
})

test('a pushed holding refreshes immediately and released callbacks cannot change the tile', async () => {
  const reading = value => ({ state: 'live', snapshot: { totals: { plRatio: value }, positions: [{ code: 'US.TEM', dayRatio: value }] } })
  const tile = await mountWith(reading(0.01))
  const callbacks = [...tile.listeners]
  tile.publish(reading(-0.02))
  await new Promise(setImmediate)
  assert.equal(tile.nodes.get('#futu-value').textContent, '-2.00%')
  await tile.release()
  assert.equal(tile.listeners.size, 0)
  tile.publish(reading(0.03))
  for (const callback of callbacks) callback(['futu-poller'])
  await new Promise(setImmediate)
  assert.equal(tile.nodes.get('#futu-value').textContent, '-2.00%')
})

test('a source push during a pending holding read requests the newer snapshot before drawing', async () => {
  const reading = value => ({ state: 'live', snapshot: { totals: { plRatio: value }, positions: [{ code: 'US.TEM', dayRatio: value }] } })
  let finish, calls = 0
  const tile = await mountWith(null, 400, false, () => {
    if (++calls === 1) return new Promise(resolve => { finish = resolve })
    return Promise.resolve(reading(0.03))
  })
  tile.publish(null)
  finish(reading(0.01))
  await new Promise(setImmediate)
  assert.equal(tile.nodes.get('#futu-value').textContent, '+3.00%')
  assert.equal(calls, 2)
  await tile.release()
})
