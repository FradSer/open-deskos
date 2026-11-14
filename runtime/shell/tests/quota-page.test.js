'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const { normalizeAntigravityQuota, normalizeCodexQuota } = require('../src/opencode-go')
const source = fs.readFileSync(path.join(__dirname, '../src/renderer/plugins/quota-page.js'), 'utf8')

function mount(status, refresh = () => Promise.resolve()) {
  const nodes = new Map()
  const cleanups = []
  const node = () => ({ textContent: '', innerHTML: '', disabled: false, attrs: {}, listeners: {},
    setAttribute(k, v) { this.attrs[k] = v }, removeAttribute(k) { delete this.attrs[k] },
    addEventListener(k, v) { this.listeners[k] = v }, removeEventListener(k) { delete this.listeners[k] } })
  const el = { innerHTML: '', querySelector(key) { if (!nodes.has(key)) nodes.set(key, node()); return nodes.get(key) } }
  let plugin, notify
  vm.runInNewContext(source, { document: { createElement: () => ({ textContent: '', get innerHTML() { return this.textContent.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;') } }) }, window: { odkPlugins: { register(p) { plugin = p } } } })
  plugin.mount(el, { trackCleanup(fn) { cleanups.push(fn) }, subscription: {
    status: () => status, lastCheck: () => 'Last checked 12:00', refresh,
    subscribe(fn) { notify = fn; fn(status); return () => {} },
  } })
  return { el, nodes, update(next) { status = next; notify(next) }, settle: () => new Promise(setImmediate), cleanups }
}
const account = (remainingPct) => ({ provider: 'codex', fileName: 'work-account.json', plan: 'Pro', groups: [{ title: 'Codex limits', quotas: [{ label: 'Weekly limit', remainingPct, resetAt: '2027-01-01T00:00:00Z' }] }] })
const live = (value) => ({ state: 'available', snapshot: { accounts: [account(value)] } })

test('subscription cards communicate actionable states without merging percentages', async () => {
  for (const [value, state] of [[0, 'Exhausted'], [12, 'Running low'], [80, 'Available'], [null, 'Quota unknown']]) {
    const item = { ...account(value), account: 'work@example.com', resetCredits: { available: 2, expiresAt: [] } }
    const page = mount({ state: 'available', snapshot: { accounts: [item] } }); await page.settle()
    const html = page.nodes.get('#quota-metrics').innerHTML
    assert.match(html, new RegExp(state))
    assert.match(html, /work@example.com/)
    assert.match(html, /<details[^>]*class="provider-details"/)
    assert.ok(html.indexOf('Weekly limit') < html.indexOf('Reset credits'))
  }
})

test('Widget cycles account identity together with its quota every six seconds', () => {
  const status = windows([['Weekly limit', 58], ['Weekly limit', 80]])
  status.snapshot.accounts[0].account = 'fradser@gmail.com'
  status.snapshot.accounts[1].account = 'work@example.com'
  const tile = mountTile(status)
  assert.equal(tile.text('.quota-tile-account'), 'fradser@gmail.com')
  tile.tick(Date.now() + 6100)
  assert.equal(tile.text('.quota-tile-account'), 'work@example.com')
  assert.equal(tile.text('.quota-tile-value'), '80%')
  assert.equal(tile.text('.quota-tile-position'), '2 / 2')
  tile.tick(Date.now() + 12200)
  assert.equal(tile.text('.quota-tile-account'), 'fradser@gmail.com')
})

test('Codex Pro hides 5h while Plus, Team, and Antigravity retain both windows', async () => {
  for (const [provider, plan, shortVisible] of [['codex', 'Pro', false], ['codex', 'Plus', true], ['codex', 'Team', true], ['antigravity', 'Pro', true]]) {
    const item = { ...account(58), provider, plan, account: 'fradser@gmail.com' }
    item.groups[0].quotas.push({ label: '5 hour limit', horizon: 'short', remainingPct: 86 })
    const status = { state: 'available', snapshot: { accounts: [item] } }
    const page = mount(status); await page.settle()
    const html = page.nodes.get('#quota-metrics').innerHTML
    assert.equal(html.includes('5 hour limit'), shortVisible)
    assert.match(html, /Weekly limit/)
    const tile = mountTile(status)
    assert.equal(tile.text('.quota-tile-secondary').includes('5h'), shortVisible)
  }
})

test('Antigravity model groups display the 5h and weekly windows the provider reports', async () => {
  const antigravity = normalizeAntigravityQuota({ name: 'antigravity.json', email: 'me@example.test' }, {
    subscription: { plan: 'Google AI Pro' },
    groups: [{ displayName: 'Gemini models', buckets: [
      { displayName: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.85 },
      { displayName: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.6 },
    ] }],
  })
  const status = { state: 'available', snapshot: { accounts: [antigravity] } }
  const page = mount(status); await page.settle()
  const html = page.nodes.get('#quota-metrics').innerHTML
  assert.match(html, /Five Hour Limit Remaining/)
  assert.match(html, /Weekly Limit Remaining/)
  assert.equal((html.match(/class="provider-quota-row"/g) || []).length, 2)
  assert.doesNotMatch(html, /provider-quota-value is-unknown/)
  const tile = mountTile(status)
  assert.equal(tile.text('.quota-tile-secondary'), '5h · 85% remaining')
})

test('a Codex Pro response keeps its weekly allowance in the App', async () => {
  const pro = normalizeCodexQuota({ name: 'pro.json', email: 'me@example.test' }, {
    plan_type: 'pro',
    rate_limit: { primary_window: { used_percent: 30 } },
  })
  const page = mount({ state: 'available', snapshot: { accounts: [pro] } }); await page.settle()
  const html = page.nodes.get('#quota-metrics').innerHTML
  assert.match(html, /Weekly limit/)
  assert.doesNotMatch(html, /No quota windows were returned|5 hour limit/)
})

test('subscription count includes failed accounts and does not invent zero before retrieval', async () => {
  const page = mount({ state: 'unconfigured' }); await page.settle()
  assert.equal(page.el.querySelector('#quota-count').textContent, 'Subscriptions unavailable')
  page.update({ state: 'available', snapshot: { accounts: [account(58), { provider: 'xai', error: 'offline' }] } })
  assert.equal(page.el.querySelector('#quota-count').textContent, '2 subscriptions')
})

test('account state follows plan-filtered and explicitly missing visible windows', async () => {
  const pro = account(80)
  pro.groups[0].quotas.push({ label: '5 hour limit', horizon: 'short', remainingPct: 0 })
  const page = mount({ state: 'available', snapshot: { accounts: [pro] } }); await page.settle()
  assert.match(page.nodes.get('#quota-metrics').innerHTML, /provider-quota-availability">Available</)
  assert.doesNotMatch(page.nodes.get('#quota-metrics').innerHTML, /Exhausted window|5 hour limit/)
  const missing = { ...account(80), provider: 'antigravity' }
  missing.groups[0].quotas = [{ label: '5 hour limit', horizon: 'short', remainingPct: 80 }]
  page.update({ state: 'available', snapshot: { accounts: [missing] } })
  assert.match(page.nodes.get('#quota-metrics').innerHTML, /provider-quota-availability">Quota unknown</)
  assert.match(page.nodes.get('#quota-metrics').innerHTML, /Weekly limit/)
})

test('Widget secondary readings preserve a supplied non-five-hour duration', () => {
  const tile = mountTile(statedWindows([['Weekly limit', 80, 'long'], ['2 hour limit', 36, 'short']]))
  assert.equal(tile.text('.quota-tile-secondary'), '2h · 36% remaining')
  assert.equal(tile.nodes.get('.quota-tile-short-meter').getAttribute('aria-label'), '2h window')
  assert.equal(tile.nodes.get('.quota-tile-short-meter').getAttribute('aria-valuenow'), '36')
  assert.equal(tile.nodes.get('.quota-tile-short-fill').style.width, '36%')
})

test('the Home Widget draws a second meter for each reported 5h window', () => {
  for (const [provider, plan, shortLabel] of [['codex', 'Plus', '5h'], ['codex', 'Team', '5h'], ['antigravity', 'Google AI Pro', '5h'], ['codex', 'Pro', null]]) {
    const status = statedWindows(shortLabel ? [['Weekly limit', 58, 'long'], ['5 hour limit', 12, 'short']] : [['Weekly limit', 58, 'long']])
    status.snapshot.accounts[0].provider = provider
    status.snapshot.accounts[0].plan = plan
    const tile = mountTile(status)
    const short = tile.nodes.get('.quota-tile-short-meter')
    assert.equal(short.hidden, !shortLabel, `${plan} short meter visibility`)
    assert.equal(short.getAttribute('aria-valuenow'), shortLabel ? '12' : null, `${plan} short meter reading`)
    assert.equal(short.getAttribute('aria-label'), shortLabel ? `${shortLabel} window` : null, `${plan} short meter name`)
    assert.equal(tile.nodes.get('.quota-tile-short-fill').style.width, shortLabel ? '12%' : '0%', `${plan} short meter width`)
  }
})

test('an unavailable short window leaves the second meter empty and inaccessible', () => {
  const status = statedWindows([['Weekly limit', 58, 'long'], ['5 hour limit', null, 'short']])
  status.snapshot.accounts[0].plan = 'Plus'
  const tile = mountTile(status)
  const short = tile.nodes.get('.quota-tile-short-meter')
  assert.equal(short.hidden, true)
  assert.equal(short.getAttribute('aria-valuenow'), null)
  assert.equal(tile.text('.quota-tile-secondary'), '5h · Unavailable')
})

test('provider hierarchy and remaining semantics preserve account provenance', async () => {
  const page = mount(live(58)); await page.settle()
  const html = page.nodes.get('#quota-metrics').innerHTML
  assert.match(html, /<strong>Codex<\/strong>/)
  assert.match(html, /<p class="provider-plan">Codex · Pro<\/p>/)
  assert.match(html, /58%<\/span>\s*<span[^>]*>remaining/)
  assert.match(html, /aria-valuetext="58% remaining"/)
  assert.match(html, /Resets/)
})
test('invalid readings never become empty numeric meters while zero stays real', async () => {
  for (const value of [null, undefined, NaN, Infinity, -1, 101, '58']) {
    const page = mount(live(value)); await page.settle()
    const html = page.nodes.get('#quota-metrics').innerHTML
    assert.match(html, /Unavailable/)
    assert.doesNotMatch(html, /role="meter"/)
  }
  const page = mount(live(0)); await page.settle()
  assert.match(page.nodes.get('#quota-metrics').innerHTML, /aria-valuenow="0"/)
})
test('a successful empty quota response explains the current empty account list', async () => {
  const page = mount(live(58)); await page.settle()
  page.update({ state: 'available', snapshot: { accounts: [] } })
  assert.equal(page.nodes.get('#quota-count').textContent, '0 subscriptions')
  assert.match(page.nodes.get('#quota-metrics').innerHTML, /No connected accounts/)
  assert.doesNotMatch(page.nodes.get('#quota-metrics').innerHTML, /not been retrieved|role="meter"/)
})

test('refresh rejection is handled, retains accounts and restores action', async () => {
  let reject
  const page = mount(live(58), () => new Promise((_, r) => { reject = r }))
  assert.equal(page.nodes.get('#quota-refresh').disabled, true)
  assert.match(page.nodes.get('#quota-feedback').textContent, /Refreshing/)
  reject(new Error('offline')); await page.settle()
  assert.equal(page.nodes.get('#quota-refresh').disabled, false)
  assert.match(page.nodes.get('#quota-feedback').textContent, /Refresh failed.*try again/i)
  assert.match(page.nodes.get('#quota-metrics').innerHTML, /58%/)
})
test('partial failures and unauthorized snapshots cannot claim fresh data', async () => {
  const page = mount({ state: 'available', snapshot: { accounts: [account(58), { provider: 'xai', fileName: 'other.json', error: 'Unavailable upstream' }] } }); await page.settle()
  assert.match(page.nodes.get('#quota-feedback').textContent, /1 of 2 accounts available/)
  page.update({ ...live(58), state: 'unauthorized' })
  assert.match(page.nodes.get('#quota-feedback').textContent, /credential/i)
  assert.match(page.nodes.get('#quota-feedback').textContent, /previous/i)
})

// The Home Widget reads the same service. It states one reading and owns no
// control, so these cases assert the text, the meter, and the silence of an
// unchanged reading.
function mountTile(status, refresh, environment = {}) {
  const nodes = new Map()
  const cleanups = []
  const writes = []
  const node = (key) => {
    if (nodes.has(key)) return nodes.get(key)
    const classes = new Set()
    const created = {
      textContent: '', hidden: false, attrs: {}, classes, listeners: {},
      _width: '',
      style: { get width() { return this._width }, set width(value) { this._width = value; writes.push([key, 'width', value]) } },
      setAttribute(k, v) { this.attrs[k] = v },
      getAttribute(k) { return this.attrs[k] ?? null },
      removeAttribute(k) { delete this.attrs[k] },
      addEventListener(k, v) { this.listeners[k] = v },
      removeEventListener(k, v) { delete this.listeners[k] },
      classList: {
        contains: (value) => classes.has(value),
        toggle: (value, force) => { if (force) classes.add(value); else classes.delete(value) },
      },
    }
    Object.defineProperty(created, 'textContent', {
      get() { return this._text },
      set(value) { writes.push([key, 'text']); this._text = value },
    })
    nodes.set(key, created)
    return created
  }
  const visibleRect = { left: 0, top: 0, right: 348, bottom: 348, width: 348, height: 348 }
  const el = { innerHTML: '', querySelector(key) { return node(key) }, matches() { return Boolean(environment.paused) },
    getBoundingClientRect() { return environment.offscreen ? { ...visibleRect, left: 2000, right: 2348 } : visibleRect },
    closest(selector) {
      if (selector === '#pages-viewport') return { getBoundingClientRect: () => ({ left: 0, top: 0, right: 1920, bottom: 1280, width: 1920, height: 1280 }) }
      return (environment.hiddenAncestor || environment.inertAncestor || environment.ariaHiddenAncestor) ? {} : null
    },
  }
  const registered = []
  let tick
  vm.runInNewContext(source, {
    Date: class extends Date { static now() { return environment.now ?? Date.now() } },
    document: { get hidden() { return Boolean(environment.hidden) }, createElement: () => ({ textContent: '', get innerHTML() { return this.textContent } }) },
    window: { innerWidth: 1920, innerHeight: 1280, matchMedia: () => ({ matches: Boolean(environment.reducedMotion) }), odkPlugins: { register(value) { registered.push(value) } } },
  })
  const plugin = registered.find(value => value.id === 'odk.tile.quota')
  assert.ok(plugin, 'odk.tile.quota must be registered')
  const subscription = { status: () => status, refresh }
  plugin.mount(el, { trackCleanup(fn) { cleanups.push(fn) }, subscription, onTick(fn) { tick = fn } })
  const meter = () => nodes.get('.quota-tile-meter')
  return { plugin, el, nodes, writes, cleanups,
    tick(now) { tick(new Date(now)) },
    update(next) { status = next; tick(new Date(environment.now ?? Date.now())) },
    text: (key) => nodes.get(key)?.textContent,
    attr: (key, name) => nodes.get(key)?.getAttribute(name),
    // The meter is the one place this Widget could invent a reading, so every
    // case asserts its hidden state, its accessible numbers, and its fill.
    meter: () => ({
      hidden: meter()?.hidden,
      now: meter()?.getAttribute('aria-valuenow'),
      spoken: meter()?.getAttribute('aria-valuetext'),
      label: meter()?.getAttribute('aria-label'),
      width: nodes.get('.quota-tile-meter-fill')?.style.width,
      low: nodes.get('.quota-tile-meter-fill')?.classList.contains('is-low'),
      rule: nodes.get('.quota-tile-unknown')?.hidden === false,
    }) }
}

const windows = (values) => ({ state: 'available', snapshot: { accounts: values.map(([label, remainingPct], index) => ({
  provider: 'codex', fileName: `account-${index}.json`, groups: [{ title: 'Codex limits', quotas: [{ label, remainingPct, resetAt: null }] }],
})) } })

// One account states both of its Codex windows, which is what the provider does.
const statedWindows = (quotas, index = 0) => ({ state: 'available', snapshot: { accounts: [{
  provider: 'codex', fileName: `account-${index}.json`,
  groups: [{ title: 'Codex limits', quotas: quotas.map(([label, remainingPct, horizon]) => ({ label, remainingPct, resetAt: null, horizon })) }],
}] } })

test('account rotation excludes hidden, offscreen, obscured, hovered, focused, and reduced-motion ticks', () => {
  for (const pause of ['hidden', 'paused', 'reducedMotion', 'offscreen', 'hiddenAncestor', 'inertAncestor', 'ariaHiddenAncestor']) {
    const environment = { now: 0 }
    const status = windows([['Weekly limit', 58], ['Weekly limit', 80]])
    status.snapshot.accounts.forEach((account, index) => { account.account = `account-${index}@example.test` })
    const tile = mountTile(status, undefined, environment)
    tile.tick(3000)
    environment[pause] = true
    tile.tick(9000)
    tile.tick(12000)
    assert.equal(tile.text('.quota-tile-account'), 'account-0@example.test', pause)
    environment[pause] = false
    tile.tick(15000)
    assert.equal(tile.text('.quota-tile-account'), 'account-1@example.test', pause)
  }
})

test('account refresh preserves selected identity when account order changes', () => {
  const status = windows([['Weekly limit', 58], ['Weekly limit', 80]])
  status.snapshot.accounts.forEach((account, index) => { account.account = `account-${index}@example.test` })
  const environment = { now: 0 }, tile = mountTile(status, undefined, environment)
  tile.tick(6000)
  status.snapshot.accounts.reverse()
  environment.now = 7000
  tile.update(status)
  assert.equal(tile.text('.quota-tile-account'), 'account-1@example.test')
  assert.equal(tile.text('.quota-tile-value'), '80%')
  assert.equal(tile.text('.quota-tile-position'), '1 / 2')
})

test('the AI usage Widget reports the allowance its subscription states', () => {
  const status = statedWindows([['Weekly limit', 58, 'long'], ['5 hour limit', 12, 'short']])
  status.snapshot.accounts.push(...statedWindows([['Other short window', 3]], 1).snapshot.accounts)
  const tile = mountTile(status)
  assert.equal(tile.plugin.kind, 'tile')
  assert.equal(tile.plugin.interaction, 'display-only')
  assert.equal(tile.plugin.opensApp, 'quota')
  assert.doesNotMatch(tile.el.innerHTML, /<button|Refresh/)
  assert.equal(tile.text('.quota-state'), 'Available')
  assert.equal(tile.text('.quota-tile-value'), '58%')
  assert.equal(tile.text('.quota-tile-context'), 'Weekly limit')
  assert.deepEqual(tile.meter(), { hidden: false, now: '58', spoken: '58% remaining', label: 'Weekly limit', width: '58%', low: false, rule: false })
})

test('the AI usage Widget falls back to the tightest window an account states', () => {
  // A provider that reports no window length keeps the previous reading: the window
  // that can stop work now is the one the desk reports.
  const status = statedWindows([['Five hourly window', 76], ['Billing period', 12]])
  status.snapshot.accounts.push(...statedWindows([['Other short window', 18]], 1).snapshot.accounts)
  const tile = mountTile(status)
  assert.equal(tile.text('.quota-state'), 'Low')
  assert.equal(tile.text('.quota-tile-value'), '12%')
  assert.equal(tile.text('.quota-tile-context'), 'Billing period')
  assert.deepEqual(tile.meter(), { hidden: false, now: '12', spoken: '12% remaining', label: 'Billing period', width: '12%', low: true, rule: false })
})

test('the AI usage Widget states a healthy window and every unavailable reading honestly', () => {
  const tile = mountTile(windows([['Weekly limit', 58], ['5 hour limit', 80]]))
  assert.equal(tile.text('.quota-state'), 'Available')
  assert.equal(tile.nodes.get('.quota-state').hidden, true)
  assert.equal(tile.text('.quota-tile-value'), '58%')
  assert.deepEqual(tile.meter(), { hidden: false, now: '58', spoken: '58% remaining', label: 'Weekly limit', width: '58%', low: false, rule: false })

  tile.update({ state: 'unconfigured' })
  assert.equal(tile.text('.quota-state'), 'Unconfigured')
  assert.equal(tile.nodes.get('.quota-state').hidden, false)
  assert.equal(tile.text('.quota-tile-value'), '--%')
  assert.deepEqual(tile.meter(), { hidden: true, now: null, spoken: null, label: null, width: '0%', low: false, rule: true })

  tile.update({ state: 'unauthorized' })
  assert.equal(tile.text('.quota-state'), 'Unauthorized')
  assert.equal(tile.nodes.get('.quota-state').hidden, false)
  assert.equal(tile.text('.quota-tile-context'), 'Renew access')
  assert.deepEqual(tile.meter(), { hidden: true, now: null, spoken: null, label: null, width: '0%', low: false, rule: true })

  tile.update({ state: 'unavailable' })
  assert.equal(tile.text('.quota-state'), 'Unavailable')
  assert.equal(tile.nodes.get('.quota-state').hidden, false)
  assert.equal(tile.text('.quota-tile-value'), '--%')
  assert.deepEqual(tile.meter(), { hidden: true, now: null, spoken: null, label: null, width: '0%', low: false, rule: true })
})

test('the AI usage Widget counts accounts with no usable window and invents no percentage', () => {
  const tile = mountTile({ state: 'available', snapshot: { accounts: [account(null), account(null)] } })
  assert.equal(tile.text('.quota-state'), 'Available')
  assert.equal(tile.text('.quota-tile-value'), '2')
  assert.equal(tile.text('.quota-tile-context'), '2 accounts')
  assert.deepEqual(tile.meter(), { hidden: true, now: null, spoken: null, label: null, width: '0%', low: false, rule: true })

  // A malformed percentage is the same path: no meter at all.
  tile.update(windows([['Weekly limit', 'not-a-number'], ['5 hour limit', null]]))
  assert.equal(tile.text('.quota-tile-value'), '2')
  assert.deepEqual(tile.meter(), { hidden: true, now: null, spoken: null, label: null, width: '0%', low: false, rule: true })

  tile.update({ state: 'available', snapshot: { accounts: [account(0)] } })
  assert.equal(tile.text('.quota-state'), 'Low')
  assert.equal(tile.text('.quota-tile-value'), '0%')
  assert.deepEqual(tile.meter(), { hidden: false, now: '0', spoken: '0% remaining', label: 'Weekly limit', width: '0%', low: true, rule: false })

  tile.update({ state: 'available', snapshot: { accounts: [] } })
  assert.equal(tile.text('.quota-tile-value'), '--%')
  assert.equal(tile.text('.quota-state'), 'No data')
  assert.equal(tile.text('.quota-tile-context'), 'Open to refresh')
  assert.deepEqual(tile.meter(), { hidden: true, now: null, spoken: null, label: null, width: '0%', low: false, rule: true })
})

test('the AI usage Widget rewrites nothing while its reading is unchanged', () => {
  const tile = mountTile(windows([['Weekly limit', 58]]))
  const settled = tile.writes.length
  tile.update(windows([['Weekly limit', 58]]))
  assert.equal(tile.writes.length, settled)

  for (const cleanup of tile.cleanups.splice(0)) cleanup()
  tile.update(windows([['Weekly limit', 12]]))
  assert.equal(tile.text('.quota-tile-value'), '58%')
})

test('failed accounts cannot supply a current Widget meter', () => {
  const failed = { ...account(12), error: 'offline' }
  const tile = mountTile({ state: 'available', snapshot: { accounts: [failed, account(58)] } })
  assert.equal(tile.text('.quota-tile-value'), '58%')
  tile.update({ state: 'available', snapshot: { accounts: [failed] } })
  assert.equal(tile.text('.quota-state'), 'Unavailable')
  assert.equal(tile.text('.quota-tile-value'), '--%')
  assert.equal(tile.meter().hidden, true)
})

test('a low raw reading stays low when its displayed percentage rounds up', () => {
  const tile = mountTile(live(24.6))
  assert.equal(tile.text('.quota-tile-value'), '25%')
  assert.equal(tile.text('.quota-state'), 'Low')
  assert.equal(tile.meter().low, true)
})

// Given a newly mounted Widget, the first reading must not wait for the minute timer.
test('the usage Widget requests its initial shared reading and ignores completion after release', async () => {
  let calls = 0, complete
  const tile = mountTile({ state: 'unconfigured' }, () => { calls++; return new Promise(resolve => { complete = resolve }) })
  await new Promise(setImmediate)
  assert.equal(calls, 1)
  tile.update(windows([['Weekly window', 64]]))
  tile.cleanups.forEach(fn => fn())
  tile.writes.length = 0
  complete()
  await new Promise(setImmediate)
  assert.equal(tile.writes.length, 0)
})


test('the quota Widget identifies the service that owns its reported window', () => {
  const status = windows([['Weekly', 58], ['Weekly', 12]])
  status.snapshot.accounts[1].provider = 'antigravity'
  const tile = mountTile(status)
  assert.equal(tile.text('.widget-heading'), 'Antigravity')
  tile.update(windows([['Weekly', 58]]))
  assert.equal(tile.text('.widget-heading'), 'Codex')
  tile.update({ state: 'unconfigured' })
  assert.equal(tile.text('.widget-heading'), 'AI usage')
  assert.equal(tile.text('.quota-tile-context'), 'Connect an account')
})
