const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

class Element {
  constructor() { this.children = []; this.text = ''; this.disabled = false; this.style = {}; this.attributes = {}; this.classList = {add() {}, remove() {}, toggle() {}}; this.clientWidth = 600; this.clientHeight = 600; this.offsetHeight = 100; this.scrollHeight = 100 }
  set textContent(text) { this.text = String(text); this.children = [] }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(' ') }
  replaceWith() {}
  append(...children) { this.children.push(...children) }
  replaceChildren(...children) { this.text = ''; this.children = children }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  closest(selector) { return this.className?.split(' ').includes(selector.slice(1)) ? this : null }
  focus() { this.focused = true }
  addEventListener(event, handler) { this[event] = handler }
  querySelector(selector) { return this.children.find(child => child.className?.split(' ').includes(selector.slice(1))) || null }
}
async function renderApp(appId, snapshot, options = {}) {
  const plugins = []
  const nodes = new Map()
  let resize, tick
  const el = { querySelector(selector) {
    if (selector === '.reading-refresh' && !this.innerHTML.includes('reading-refresh')) return null
    if (!nodes.has(selector)) nodes.set(selector, Object.assign(new Element(), selector === '.reading-content' ? options.contentGeometry : {}))
    return nodes.get(selector)
  } }
  const sandbox = {
    odkPlugins: { register: plugin => plugins.push(plugin) },
    odkPlatform: { getHydraStatus: async () => snapshot, getWeatherStatus: options.readWeather || (async () => snapshot), getWeReadHighlight: options.read || (async () => snapshot) },
    document: { createElement: () => Object.assign(new Element(), options.viewportGeometry) },
    ResizeObserver: class { constructor(callback) { resize = callback } observe() {} disconnect() {} },
    getSelection: () => ({isCollapsed: !options.selected}),
    getComputedStyle: () => ({paddingTop:'0',paddingBottom:'0',rowGap:'20'}),
  }
  const context = vm.createContext(sandbox)
  vm.runInContext(fs.readFileSync('src/renderer/plugins/weread/typography.js', 'utf8'), context)
  vm.runInContext(fs.readFileSync('src/renderer/plugins/reading-apps.js', 'utf8'), context)
  const cleanups = []
  plugins.find(plugin => plugin.appId === appId).mount(el, { trackCleanup(fn) {cleanups.push(fn)}, onTick(listener) { tick = listener } })
  await new Promise(resolve => setImmediate(resolve))
  return { markup: el.innerHTML, status: nodes.get('.reading-status').textContent, content: nodes.get('.reading-content').textContent, contentNode: nodes.get('.reading-content'), surface: nodes.get('.reading-app'), refresh: nodes.get('.reading-refresh'), tick: () => tick?.(), resize: () => resize?.(), release: () => cleanups.forEach(fn => fn()) }
}

test('Hydra App marks controller loss and never presents a retained pump as current watering', async () => {
  const rendered = await renderApp('hydra', { configured: true, connected: true, mainOnline: false,
    env: { tempC: 24, stale: true }, nodes: [{ id: 1, online: true, stale: true, pump: true, soilPercent: 63 }] })
  assert.match(rendered.status, /Offline/)
  assert.match(rendered.content, /Stale.*63%/)
  assert.doesNotMatch(rendered.content, /Watering/)
})

test('Hydra App shows watering only for a current online plant', async () => {
  const rendered = await renderApp('hydra', { configured: true, connected: true, mainOnline: true,
    env: { stale: false }, nodes: [{ id: 1, online: true, stale: false, pump: true, soilPercent: 63 }] })
  assert.match(rendered.content, /Watering/)
})

for (const id of ['weather', 'weread']) {
  test(`${id} explains authorization and setup without raw state identifiers`, async () => {
    const auth = await renderApp(id, {status:'needs-auth',highlight:null,current:null})
    assert.doesNotMatch(auth.status,/needs-auth/)
    assert.match(auth.status,/authorization/)
    assert.match(auth.status,id === 'weread' ? /[Cc]lick/ : /Refresh/)
    const setup = await renderApp(id, {status:'unconfigured',highlight:null,current:null})
    assert.match(setup.status,/Connect/)
  })
  test(`${id} marks malformed live readings unavailable`, async () => {
    const rendered = await renderApp(id,{status:'live',highlight:'invalid',current:{temperature:'invalid'}})
    assert.match(rendered.status,/unavailable|incomplete/)
  })
}


test('WeRead App keeps its no-cover wrapper and title fallback', async () => {
  const rendered = await renderApp('weread', {status:'live',highlight:{markText:'A complete excerpt',title:'《 》',author:'Writer'}})
  const book = rendered.contentNode.children[1]
  assert.equal(book.children[0].children[0].textContent, 'WeRead')
  assert.equal(book.children[1].className, 'weread-cover-wrap')
  assert.equal(book.children[1].hidden, true)
  assert.doesNotMatch(rendered.markup, /reading-refresh|reading-head/)
})

test('WeRead clicks and keyboard refresh share a pending guard and stop after release', async () => {
  const snapshot = {status:'live',highlight:{markText:'Read this',title:'Book'}}
  let calls = 0
  let complete
  const rendered = await renderApp('weread', snapshot, {read() {
    calls++
    return calls === 1 ? Promise.resolve(snapshot) : new Promise(resolve => { complete = resolve })
  }})
  const surface = rendered.surface
  surface.click()
  surface.click()
  assert.equal(calls, 2)
  complete(snapshot)
  await new Promise(resolve => setImmediate(resolve))
  for (const key of ['Enter', ' ']) {
    let prevented = false
    surface.keydown({key,target:surface,preventDefault() {prevented=true},stopPropagation() {}})
    assert.equal(prevented,true)
    complete(snapshot)
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(calls,4)
  surface.keydown({key:' ',target:rendered.contentNode,preventDefault() {assert.fail('Only the focused App refreshes')}})
  assert.equal(calls,4)
  surface.click()
  const beforeRelease = rendered.contentNode.textContent
  rendered.release()
  complete({status:'live',highlight:{markText:'Late response must stay hidden'}})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(rendered.contentNode.textContent,beforeRelease)
  surface.click()
  assert.equal(calls,5)
})

test('Selecting WeRead text does not refresh its reading', async () => {
  let calls = 0
  const rendered = await renderApp('weread', {}, {selected:true,read:async () => {calls++;return {status:'live',highlight:{markText:'Selected text'}}}})
  rendered.surface.click()
  assert.equal(calls,1)
})

test('WeRead paginates without source requests and resets changed readings', async () => {
  let calls = 0
  let snapshot = { status: 'live', highlight: { markText: 'Complete reading', title: 'Book' } }
  const rendered = await renderApp('weread', snapshot, {
    read: async () => { calls++; return snapshot },
    viewportGeometry: { clientWidth: 200, clientHeight: 100 },
    contentGeometry: { clientHeight: 100, scrollHeight: 600, scrollWidth: 600 },
  })
  const pagination = rendered.surface.children.find(child => child.className === 'weread-pagination')
  assert.ok(pagination)
  const [previous, label, next] = pagination.children
  assert.equal(pagination.hidden, false)
  assert.equal(previous.attributes['aria-label'], 'Previous reading page')
  assert.equal(next.attributes['aria-label'], 'Next reading page')
  assert.equal(label.textContent, 'Page 1 of 3')
  assert.equal(previous.disabled, true)
  next.click({ stopPropagation() {} })
  assert.equal(label.textContent, 'Page 2 of 3')
  const navigate = key => rendered.surface.keydown({ key, target: rendered.contentNode, preventDefault() {}, stopPropagation() {} })
  navigate('End')
  assert.equal(label.textContent, 'Page 3 of 3')
  assert.equal(next.disabled, true)
  navigate('PageUp')
  assert.equal(label.textContent, 'Page 2 of 3')
  navigate('Home')
  assert.equal(label.textContent, 'Page 1 of 3')
  navigate('PageDown')
  for (const modifier of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey', 'isComposing']) {
    rendered.surface.keydown({ key: 'End', target: rendered.contentNode, [modifier]: true,
      preventDefault() { assert.fail('Modified keys retain native selection and shortcuts') },
      stopPropagation() { assert.fail('Modified keys retain native selection and shortcuts') },
    })
    assert.equal(label.textContent, 'Page 2 of 3')
  }
  rendered.surface.click({ target: pagination })
  assert.equal(calls, 1)
  rendered.resize()
  assert.equal(label.textContent, 'Page 2 of 3')
  for (let index = 0; index < 60; index++) rendered.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1, 'background ticks must not replace the open reading')
  const retained = rendered.contentNode.children[0]
  rendered.surface.click()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(label.textContent, 'Page 2 of 3')
  assert.equal(rendered.contentNode.children[0], retained, 'unchanged reading keeps its nodes')
  snapshot = { status: 'live', highlight: { markText: 'Changed reading', title: 'Book' } }
  rendered.surface.click()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 3)
  assert.equal(label.textContent, 'Page 1 of 3')
  const transform = rendered.contentNode.style.transform
  rendered.release()
  navigate('End')
  assert.equal(rendered.contentNode.style.transform, transform)
  assert.equal(calls, 3)
})


test('Weather App uses the cache on periodic checks and forces only startup and deliberate refresh', async () => {
  const requests = []
  const rendered = await renderApp('weather', null, { async readWeather(request) { requests.push(request.force); return null } })
  for (let index = 0; index < 30; index++) rendered.tick()
  await new Promise(resolve => setImmediate(resolve))
  rendered.refresh.click()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests, [true, false, true])
})

test('Hydra App marks independently stale soil and suppresses watering on controller disconnect', async () => {
  const plant = { id: 1, online: true, stale: false, soilStale: true, pump: true, soilPercent: 63 }
  const current = await renderApp('hydra', { configured: true, connected: true, mainOnline: true, nodes: [plant] })
  assert.match(current.content, /Stale: 63%.*Watering/)
  const waiting = await renderApp('hydra', { configured: true, connected: false, mainOnline: true, nodes: [{ ...plant, soilStale: false }] })
  assert.match(waiting.status, /Waiting/)
  assert.match(waiting.content, /Stale: 63%/)
  assert.doesNotMatch(waiting.content, /Watering/)
})

test('WeRead preserves a valid excerpt and hides malformed or failed covers', async () => {
  for (const cover of [123, 'data:image/png;base64,broken']) {
    const rendered = await renderApp('weread', { status: 'live', highlight: { markText: 'Complete excerpt', title: 'Book', cover } })
    assert.match(rendered.content, /Complete excerpt/)
    assert.match(rendered.content, /Book/)
    const wrap = rendered.contentNode.children[1].children[1]
    if (wrap.children.length) wrap.children[0].error()
    assert.equal(wrap.hidden, true)
  }
})

test('Weather App shows dated forecasts, labels stale data, and keeps a legacy range', async () => {
  const snapshot = { status: 'live', place: 'Taipei', current: { temperature: 25, unit: '°C', condition: 'Partly cloudy' }, daily: { low: 21, high: 27 } }
  const legacy = await renderApp('weather', snapshot)
  assert.match(legacy.content, /Low 21° High 27°/)
  assert.doesNotMatch(legacy.content, /forecast/i)
  const forecast = [
    { date: '2026-11-07', condition: 'Partly cloudy', low: 21, high: 27 },
    { date: '2026-11-08', condition: 'Slight rain', low: 18, high: 23 },
    { date: '2026-11-09', condition: 'Clear sky', low: 19, high: 25 },
  ]
  const current = await renderApp('weather', { ...snapshot, forecast })
  assert.match(current.content, /Daily forecast/)
  assert.match(current.content, /Nov 8.*Slight rain.*18°.*23°/)
  assert.match(current.content, /Nov 9.*Clear sky.*19°.*25°/)
  const previous = await renderApp('weather', { ...snapshot, status: 'stale', forecast })
  assert.match(previous.content, /Previous forecast/)
  assert.match(previous.status, /previous reading/i)
})
