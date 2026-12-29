import test from 'node:test'
import assert from 'node:assert/strict'
import { createRidePreview } from '../src/didi/preview.mjs'

test('only current model tool calls establish owner quote evidence',async()=>{
 const {createDidiTurn}=await import('../src/didi/index.mjs')
 let resolve;const quote={expiresAt:Date.now()+120000,route:{from_name:'Fixture origin',to_name:'Fixture destination'},
  items:[1,2,3,4].map(n=>({productName:'Fixture '+n,priceText:(20+n)+'元'}))}
 const controller={beginTurn(){},snapshot:()=>({sandbox:false}),estimate:()=>new Promise(done=>{resolve=done}),propose:async()=>{throw Error('No selected product')}}
 const turn=createDidiTurn(controller);const tool=turn.tools.find(tool=>tool.name==='didi_estimate')
 turn.beginTurn('old request');const late=tool.execute('old',{})
 assert.equal(turn.receipt(),undefined)
 turn.beginTurn('new request');resolve(quote);await late
 assert.equal(turn.receipt(),undefined)
 const current=tool.execute('current',{});resolve(quote);const displayed=await current
 const source=displayed.structuredContent.result.replySource
 assert.equal(turn.receipt().message,source)
 assert.match(source,/Fixture origin → Fixture destination/)
 assert.match(source,/Fixture 1.*21元/);assert.match(source,/Fixture 4.*24元/)
 assert.match(source,/\d{2}:\d{2}:\d{2} 前有效/);assert.doesNotMatch(source,new RegExp(String(quote.expiresAt)))
 assert.match(source,/预估价非最终车费/)
 const other={...quote,route:{from_name:'Fixture destination',to_name:'Fixture airport'},expiresAt:quote.expiresAt+3000}
 const second=tool.execute('second',{});resolve(other);await second
 assert.match(turn.receipt().message,/Fixture airport/)
 assert.equal(turn.receipt().presentation.ui.children.filter(node=>node.type==='Stack').length,2)
 const refreshed={...quote,expiresAt:quote.expiresAt+6000}
 const refresh=tool.execute('refresh',{});resolve(refreshed);await refresh
 assert.equal(turn.receipt().message.split('Fixture origin').length,2)
 assert.equal(turn.receipt().expiresAt,other.expiresAt)
 await turn.tools.find(tool=>tool.name==='didi_propose').execute('refused',{})
 assert.equal(turn.receipt(),undefined)
 turn.beginTurn('');assert.equal(turn.receipt(),undefined)
})

test('a reused tool call id cannot publish the previous turn quote or overwrite a confirmation', async () => {
 const {createDidiTurn}=await import('../src/didi/index.mjs')
 const first=Promise.withResolvers(), second=Promise.withResolvers()
 let calls=0
 const quote={expiresAt:Date.now()+1000,route:{from_name:'x',to_name:'y'},items:[{productName:'Taxi',priceText:'42元'}]}
 const proposal={kind:'create',product:quote.items[0],confirmationPhrase:'确认叫车 Taxi 123456'}
 const controller={beginTurn(){}, snapshot:()=>({sandbox:true,phase:'proposed',quote,proposal}),
   estimate:()=>++calls===1?first.promise:second.promise, propose:async()=>proposal}
 const turn=createDidiTurn(controller)
 const estimate=turn.tools.find(tool=>tool.name==='didi_estimate')
 turn.beginTurn('A')
 const old=estimate.execute('same',{})
 turn.beginTurn('B')
 const fresh=estimate.execute('same',{})
 first.resolve(quote);await old
 assert.equal(turn.receipt(),undefined)
 second.resolve(quote);await fresh
 assert.match(turn.receipt().message,/42元/)
 await turn.tools.find(tool=>tool.name==='didi_propose').execute('confirm',{})
 assert.match(turn.receipt().message,/确认叫车 Taxi 123456/)
 assert.equal(turn.receipt().expiresAt,quote.expiresAt)
})

test('Given mixed-city and ambiguous real places, preview never guesses or mutates an order', async () => {
  const calls = []; let now = 10
  const preview = createRidePreview({ now: () => now, call: async (name, args) => {
    calls.push(name)
    if (name === 'maps_textsearch') return [{ display_name: args.keywords + '甲', city: '测试市', location: { lng: 1, lat: 2 } }, { display_name: '异地门店', city: '另一市', location: { lng: 3, lat: 4 } }, { display_name: args.keywords + '乙', city: '测试市', location: { lng: 5, lat: 6 } }]
    if (name === 'taxi_estimate') return { traceId: 'trace', items: [{ productName: '快车', productCategory: '1', priceText: '20元' }] }
    assert.fail('Paid mutation in preview')
  } })
  const details = await preview.search({ city: '测试市', from: '起点', to: '终点' })
  assert.equal(details.status, 'choose_places'); assert.equal(calls.includes('taxi_estimate'), false)
  assert.equal(details.from.length, 2); assert.equal(details.to.length, 2)
  assert.throws(() => preview.route({ handle: details.handle, from: 'forged', to: details.to[0].handle }))
  const route = preview.route({ handle: details.handle, from: details.from[0].handle, to: details.to[1].handle })
  assert.equal(route.from_name, '起点甲'); assert.equal(route.to_name, '终点乙')
  now += 120001; assert.throws(() => preview.route({ handle: details.handle, from: details.from[0].handle, to: details.to[1].handle }), /expired/)
})
test('Given unique city-verified endpoints, preview uses real estimate and returns no purchase authority', async () => {
  const calls = []
  const preview = createRidePreview({ call: async (name, args) => {
    calls.push(name)
    return name === 'maps_textsearch' ? [{ display_name: args.keywords, city: '测试市', location: { lng: 1, lat: 2 } }] : { traceId: 'trace', items: [{ productName: '快车', productCategory: '1', priceText: '20元' }] }
  } })
  const details = await preview.search({ city: '测试市', from: '起点', to: '终点' })
  assert.equal(details.status, 'quoted'); assert.equal(details.items[0].priceText, '20元'); assert.ok(details.expiresAt > Date.now())
  assert.deepEqual(calls, ['maps_textsearch', 'maps_textsearch', 'taxi_estimate']); assert.equal('confirmationPhrase' in details, false)
})

test('Given a preview, only the actual owner selection enters a fresh interactive quote and a later phrase can submit', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createRideEngine } = await import('../src/didi/engine.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'odk-preview-engine-'))
  const { protectProactivePath } = await import('../src/proactive-private.mjs')
  protectProactivePath(dir)
  const calls = []; let valid = true
  const engine = await createRideEngine({ stateFile: join(dir, 'rides.json'), call: async (name, args) => {
    calls.push(name)
    if (name === 'maps_textsearch') return [{ display_name: args.keywords, city: '测试市', location: { lng: 1, lat: 2 } }]
    if (name === 'taxi_estimate') return { traceId: 'live-trace', items: [{ productName: '测试车型', productCategory: '1', priceText: '20元' }] }
    if (name === 'taxi_create_order') return { orderId: 'actual-test-order', statusCode: 0 }
    assert.fail('Unexpected call')
  } })
  t.after(async () => { await engine.close(); await rm(dir, { recursive: true, force: true }) })
  const details = await engine.previewRide({ city: '测试市', from: '起点', to: '终点' }, undefined, () => valid)
  assert.equal(engine.snapshot().phase, 'idle'); assert.equal(engine.snapshot().quote, null)
  const params = { handle: details.handle, from: details.from[0].handle, to: details.to[0].handle }
  assert.throws(() => engine.estimatePreview(params), /明确选择/)
  engine.beginTurn(`查看报价 ${params.handle} ${params.from} ${params.to}`)
  await engine.estimatePreview(params); assert.equal(engine.snapshot().phase, 'quoted'); assert.equal(calls.filter(n => n === 'taxi_estimate').length, 2)
  const proposal = await engine.propose({ productCategory: '1' }); await assert.rejects(engine.submit())
  engine.beginTurn(proposal.confirmationPhrase); await engine.submit(); assert.equal(calls.filter(n => n === 'taxi_create_order').length, 1)
  valid = false; engine.beginTurn(`查看报价 ${params.handle} ${params.from} ${params.to}`); assert.throws(() => engine.estimatePreview(params), /过期|失效/)
})

test('Given a quote request whose owner turn ended, a late preview estimate cannot install an interactive quote', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path')
  const { createRideEngine } = await import('../src/didi/engine.mjs'), { protectProactivePath } = await import('../src/proactive-private.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'odk-preview-late-')); protectProactivePath(dir)
  let release, enter, hold = false
  const entered = new Promise(resolve => { enter = resolve })
  const engine = await createRideEngine({ stateFile: join(dir, 'rides.json'), call: async (name, args) => {
    if (name === 'maps_textsearch') return [{ display_name: args.keywords, city: args.city, location: { lng: 1, lat: 2 } }]
    if (hold) await new Promise(resolve => { release = resolve; enter() })
    return { traceId: 'test-trace', items: [{ productName: '车型', productCategory: '1', priceText: '20元' }] }
  } })
  t.after(async () => { hold = false; release?.(); await engine.close(); await rm(dir, { recursive: true, force: true }) })
  const p = await engine.previewRide({ city: '测试市', from: '起点', to: '终点' })
  const params = { handle: p.handle, from: p.from[0].handle, to: p.to[0].handle }
  engine.beginTurn(`查看报价 ${params.handle} ${params.from} ${params.to}`); hold = true
  const pending = engine.estimatePreview(params)
  let timer
  try { await Promise.race([entered, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Quote request never entered the provider')), 2000) })]) } finally { clearTimeout(timer) }
  assert.ok(release); engine.beginTurn(''); release()
  await assert.rejects(pending, /用户输入|user turn/); assert.equal(engine.snapshot().quote, null)
})

test('current interactive quotes distinguish order continuation from a read-only or uncertain estimate', async () => {
  const { rideEstimateReply } = await import('../src/didi/preview.mjs')
  const estimate = { status: 'quoted', interactive: true, sandbox: false, timeZone: 'Asia/Shanghai', expiresAt: Date.now() + 120000,
    route: { from_name: '测试起点', to_name: '测试终点' }, items: [{ productName: '测试车型', priceText: '20元' }] }
  const reply = rideEstimateReply(estimate)
  assert.match(reply.message, /选择车型.*确认叫车/)
  assert.doesNotMatch(reply.message, /只读估价/)
  assert.match(rideEstimateReply({ ...estimate, readOnly: true }).message, /只读估价/)
  assert.match(rideEstimateReply({ ...estimate, orderingUnavailable: true }).message, /不能据此下单/)
})

test('an empty account receipt retains the sandbox without untrusted provider text', async () => {
  const { createDidiTurn } = await import('../src/didi/index.mjs')
  const state = { phase: 'idle', sandbox: true, reconciliation: { currentOrder: { noActiveOrder: true, statusText: 'UNTRUSTED_STATUS' } } }
  const turn = createDidiTurn({ beginTurn() {}, snapshot: () => state, status: async () => state })
  turn.beginTurn('check')
  const answer = await turn.tools.find(tool => tool.name === 'didi_status').execute('read', {})
  assert.equal(answer.structuredContent.sandbox, true)
  assert.match(turn.receipt().message, /沙箱测试/)
  assert.match(turn.receipt().message, /当前没有确认的进行中订单/)
  assert.doesNotMatch(JSON.stringify([answer, turn.receipt()]), /UNTRUSTED_STATUS/)
})

test('provider traces stay with the engine during an estimate and later account checks', async () => {
  const { createDidiTurn } = await import('../src/didi/index.mjs')
  const quote = { id: 'INTERNAL_HANDLE', traceId: 'PRIVATE_TRACE', expiresAt: Date.now() + 120000,
    route: { from_name: 'Origin', to_name: 'Destination' }, items: [{ productName: 'Express', productCategory: '1', priceText: '20元' }] }
  const state = { phase: 'quoted', sandbox: true, quote,
    reconciliation: { currentOrder: { noActiveOrder: true, statusText: 'PRIVATE_EXPLANATION' }, identityVerified: false } }
  const turn = createDidiTurn({ beginTurn() {}, snapshot: () => state, estimate: async () => quote, status: async () => state })
  const call = name => turn.tools.find(tool => tool.name === name).execute(name, {})
  turn.beginTurn('estimate')
  const estimate = await call('didi_estimate')
  assert.doesNotMatch(JSON.stringify(estimate), /INTERNAL_HANDLE|PRIVATE_TRACE/)
  assert.deepEqual(estimate.structuredContent.result.items, quote.items)
  assert.deepEqual(estimate.structuredContent, JSON.parse(estimate.content[0].text))
  for (const phase of ['quoted', 'proposed']) {
    state.phase = phase
    if (phase === 'proposed') state.proposal = { kind: 'create', quoteId: quote.id, confirmationPhrase: 'fixture' }
    turn.beginTurn('check')
    const status = await call('didi_status')
    assert.deepEqual(status.structuredContent, { sandbox: true, result: { phase, noActiveOrder: true } })
    assert.match(turn.receipt().message, /当前没有确认的进行中订单/)
    assert.match(turn.receipt().message, /沙箱测试/)
    assert.doesNotMatch(JSON.stringify([status, turn.receipt()]), /INTERNAL_HANDLE|PRIVATE_TRACE|PRIVATE_EXPLANATION/)
  }
  assert.equal(quote.traceId, 'PRIVATE_TRACE')
})

test('an uncertain submission does not return a historical empty account observation', async () => {
  const { createDidiTurn } = await import('../src/didi/index.mjs')
  const state = { phase: 'unknown', sandbox: true, order: null,
    reconciliation: { currentOrder: { noActiveOrder: true, statusText: 'EARLIER_ACCOUNT_NOTE' } } }
  const turn = createDidiTurn({ beginTurn() {}, snapshot: () => state, submit: async () => state, status: async () => state })
  const call = name => turn.tools.find(tool => tool.name === name).execute(name, {})
  turn.beginTurn('synthetic')
  const submitted = await call('didi_submit')
  assert.deepEqual(submitted.structuredContent.result, { phase: 'unknown', order: null })
  assert.doesNotMatch(turn.receipt().message, /当前没有确认的进行中订单/)
  turn.beginTurn('check')
  const checked = await call('didi_status')
  assert.deepEqual(checked.structuredContent.result, { phase: 'unknown', noActiveOrder: true })
  assert.doesNotMatch(turn.receipt().message, /当前没有确认的进行中订单/)
})
