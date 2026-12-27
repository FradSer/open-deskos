import { checkProactivePath, protectProactivePath } from '../src/proactive-private.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRideEngine } from '../src/didi/engine.mjs';

async function fixture(t, productName = '快车') {
  const dir = await mkdtemp(join(tmpdir(), 'didi-test-'));
  if (process.platform === 'win32') protectProactivePath(dir);
  const calls = []; let failCreate = false; let now = 100; let statusCode = 0; const timers = [];
  const call = async (name,args) => {
    calls.push({name,args});
    if(name==='maps_textsearch') return [{display_name:args.keywords,location:{lng:1,lat:2}}];
    if(name==='taxi_estimate') return {traceId:'trace',items:[{productName,productCategory:'1',priceText:'20元'}]};
    if(name==='taxi_create_order') { assert.equal(JSON.parse(await readFile(join(dir,'state.json'),'utf8')).phase,'submitting'); if(failCreate) throw Error('secret'); return {orderId:'order',statusCode:0,status:'created'}; }
    if(name==='taxi_query_order') return {orderId:args.order_id || 'unrelated',statusCode};
    if(name==='taxi_cancel_order') return {success:true};
    return {};
  };
  const options = {stateFile:join(dir,'state.json'),call,now:()=>now,setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:()=>{}};
  const engine=await createRideEngine(options); t.after(async()=>{await engine.close();await rm(dir,{recursive:true,force:true});});
  async function quote(propose = true) { await engine.search({keywords:'A',city:'北京市'});await engine.search({keywords:'B',city:'北京市'});await engine.estimate({from_lng:'1',from_lat:'2',from_name:'A',to_lng:'1',to_lat:'2',to_name:'B'});return propose ? engine.propose({productCategory:'1'}) : engine.snapshot().quote; }
  return {engine,quote,calls,options,timers,dir,fail:()=>{failCreate=true;},expire:()=>{now+=300001;},status:(s)=>{statusCode=s;}};
}
test('only subsequent host confirmation permits one create; state is private',async t=>{
 const f=await fixture(t);const p=await f.quote();await assert.rejects(f.engine.submit());f.engine.beginTurn(p.confirmationPhrase);await f.engine.submit();await assert.rejects(f.engine.submit());assert.equal(f.calls.filter(x=>x.name==='taxi_create_order').length,1);if(process.platform==='win32') checkProactivePath(join(f.dir,'state.json'));else assert.equal((await stat(join(f.dir,'state.json'))).mode&0o777,0o600);
});
test('an exact product label with punctuation can be confirmed once by its host action', async t => {
  const f = await fixture(t, '快车 2.0')
  const proposal = await f.quote()
  const confirm = f.engine.replyActions().find(action => action.label === '确认叫车')
  assert.equal(confirm.text, proposal.confirmationPhrase)
  f.engine.beginTurn(confirm.text.replace('2.0', '20'))
  await assert.rejects(f.engine.submit())
  assert.ok(!f.calls.some(call => call.name === 'taxi_create_order'))
  await confirm.perform()
  await assert.rejects(confirm.perform())
  assert.deepEqual(f.calls.filter(call => call.name === 'taxi_create_order').map(call => call.args.product_category), ['1'])
})

test('host reply actions complete selection and separate confirmations without model generation',async t=>{
 const f=await fixture(t);await f.quote(false);
 const selection=f.engine.replyActions().find(action=>action.label.startsWith('选择快车'));
 const prepared=await selection.perform();assert.match(prepared.message,/A.*B.*快车.*20元/s);
 assert.equal(prepared.presentation.ui.type,'Suggestion');assert.equal(f.calls.some(x=>x.name==='taxi_create_order'),false);
 await assert.rejects(selection.perform());
 const confirm=f.engine.replyActions().find(action=>action.label==='确认叫车');
 assert.ok(confirm);assert.match(confirm.context,/A.*B.*快车.*20元/s);
 const created=await confirm.perform();assert.match(created.message,/订单已创建/);
 assert.equal(f.calls.filter(x=>x.name==='taxi_create_order').length,1);await assert.rejects(confirm.perform());
 assert.deepEqual(f.engine.replyActions().map(action=>action.label),['查看订单状态','取消订单']);
 const request=f.engine.replyActions().find(action=>action.label==='取消订单');
 const cancellation=await request.perform();assert.match(cancellation.message,/费用尚未确认/);
 assert.equal(f.calls.some(x=>x.name==='taxi_cancel_order'),false);
 const cancel=f.engine.replyActions().find(action=>action.label==='确认取消');
 const cancelled=await cancel.perform();assert.match(cancelled.message,/已取消/);
 assert.equal(f.calls.filter(x=>x.name==='taxi_cancel_order').length,1);await assert.rejects(cancel.perform());
});

test('host confirmation controls expire and are never restored after restart',async t=>{
 const f=await fixture(t);await f.quote();const original=f.engine.replyActions()[0];
 await f.engine.close();const restarted=await createRideEngine(f.options);t.after(()=>restarted.close());
 assert.equal(restarted.replyActions().some(action=>action.id===original.id||action.label==='确认叫车'),false);
 const selected=restarted.replyActions().find(action=>action.label.startsWith('选择快车'));assert.ok(selected);
 restarted.beginTurn(selected.text);await restarted.propose({productCategory:'1'});f.expire();
 assert.deepEqual(restarted.replyActions().map(action=>action.label),['重新查价']);
 await assert.rejects(selected.perform());
 assert.equal(f.calls.some(call=>call.name==='taxi_create_order'),false);
 await restarted.close();
 const g=await fixture(t);await g.quote();await g.engine.replyActions()[0].perform();
 await g.engine.replyActions().find(action=>action.label==='取消订单').perform();
 const cancellation=g.engine.replyActions()[0];g.expire();
 await assert.rejects(cancellation.perform());g.engine.beginTurn(cancellation.text);await assert.rejects(g.engine.cancel());
 assert.equal(g.calls.some(call=>call.name==='taxi_cancel_order'),false);
});
test('expired and changed quotes revoke confirmation',async t=>{
 const f=await fixture(t);let p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);f.expire();await assert.rejects(f.engine.submit());p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);await f.quote();await assert.rejects(f.engine.submit());
});
test('ambiguous create blocks retry and never adopts an unrelated account order after restart',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);f.fail();await f.engine.submit();assert.equal(f.engine.snapshot().phase,'unknown');assert.deepEqual(f.engine.replyActions().map(action=>action.label),['查看订单状态']);await f.engine.close();const restarted=await createRideEngine(f.options);await restarted.status();assert.equal(restarted.snapshot().phase,'unknown');assert.equal(restarted.snapshot().order,null);await assert.rejects(restarted.submit());await assert.rejects(restarted.estimate({}));await restarted.close();
});
test('fresh empty account query releases only a legacy account-only unknown state',async t=>{
 const f=await fixture(t);await f.engine.close();
 const legacy=JSON.parse(await readFile(f.options.stateFile,'utf8'));legacy.phase='unknown';
 await writeFile(f.options.stateFile,JSON.stringify(legacy));
 const engine=await createRideEngine({...f.options,call:(name,args)=>name==='taxi_query_order'
  ? Promise.resolve({statusUnavailable:true,statusText:'您当前没有未完成的订单。',noActiveOrder:true}) : f.options.call(name,args)});
 t.after(()=>engine.close());
 const state=await engine.status();assert.equal(state.phase,'idle');assert.equal(state.order,null);assert.equal(state.reconciliation.identityVerified,false);assert.equal(f.timers.length,0);
 await assert.rejects(engine.submit());await assert.rejects(engine.propose({productCategory:'1'}));
 await engine.search({keywords:'A',city:'北京市'});await engine.search({keywords:'B',city:'北京市'});
 await engine.estimate({from_lng:'1',from_lat:'2',from_name:'A',to_lng:'1',to_lat:'2',to_name:'B'});
 const proposal=await engine.propose({productCategory:'1'});await assert.rejects(engine.submit());
 engine.beginTurn(proposal.confirmationPhrase);assert.equal((await engine.submit()).phase,'active');
 assert.equal(f.calls.filter(call=>call.name==='taxi_create_order').length,1);
 await engine.close();
});
test('cancel separately requires current user confirmation',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);await f.engine.submit();const c=await f.engine.proposeCancel({reason:'计划改变'});await assert.rejects(f.engine.cancel());f.engine.beginTurn(c.confirmationPhrase);await f.engine.cancel();assert.equal(f.engine.snapshot().phase,'terminal');await assert.rejects(f.engine.cancel());
 await f.engine.close();
 const engine=await createRideEngine({...f.options,call:async(name,args)=>{
  assert.equal(name,'taxi_query_order');assert.equal(args.order_id,'order');return {statusCode:7,statusText:'订单已取消'};
 }});
 try {
  const action=engine.replyActions().find(action=>action.label==='查看订单状态');
  const previous={transcript:'查看订单状态',message:'沙箱测试，不代表真实车辆或真实行程\n订单 order\n订单已取消。'};
  assert.equal(action.matchesReply(previous),true);
  assert.equal(action.matchesReply({...previous,message:previous.message.replace('订单 order','订单 other')}),false);
  const count=f.timers.length;const reply=await action.perform();
  assert.equal(reply.message.split('\n')[0],'订单状态');
  assert.equal(reply.message.match(/订单已取消/g)?.length,1);
  assert.equal(reply.presentation.ui.children[0].props.value,'订单状态');
  assert.match(reply.message,/沙箱测试/);
  assert.equal(action.matchesReply({...previous,message:reply.message}),true);
  const state=engine.snapshot();
  assert.equal(state.phase,'terminal');assert.equal(state.order.orderId,'order');assert.equal(state.order.statusText,'订单已取消');assert.equal(state.order.status,undefined);assert.equal(f.timers.length,count);
  await assert.rejects(engine.cancel());
 } finally {await engine.close()}
});
test('poll intervals and terminal stop',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);await f.engine.submit();assert.equal(f.timers.at(-1).ms,30000);f.status(2);await f.engine.status();assert.equal(f.timers.at(-1).ms,60000);f.status(5);await f.engine.status();assert.equal(f.engine.snapshot().phase,'terminal');
});
test('rate-limited polling waits for the provider cooldown without repeating a mutation',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);f.fail();await f.engine.submit();await f.engine.close();
 const engine=await createRideEngine({...f.options,call:async()=>{throw Object.assign(Error('limited'),{code:-32001,retryAfterMs:60000})}});t.after(()=>engine.close());
 assert.equal(f.timers.at(-1).ms,30000);f.timers.at(-1).fn();await new Promise(setImmediate);
 assert.equal(f.timers.at(-1).ms,60000);assert.equal(engine.snapshot().phase,'unknown');
 assert.equal(f.calls.filter(call=>call.name==='taxi_create_order').length,1);
 await engine.close();
});
test('concurrent submissions consume only one authorization',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);const results=await Promise.allSettled([f.engine.submit(),f.engine.submit()]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.calls.filter(c=>c.name==='taxi_create_order').length,1);
});
test('second controller cannot own same state, and sandbox cannot change persisted identity',async t=>{
 const f=await fixture(t);await assert.rejects(createRideEngine(f.options));await f.engine.close();await assert.rejects(createRideEngine({...f.options,sandbox:false}));
});
test('fresh process cannot open a state file owned by resident controller',async t=>{
 const f=await fixture(t);const moduleUrl=new URL('../src/didi/engine.mjs',import.meta.url).href;
 const script=`import {createRideEngine} from ${JSON.stringify(moduleUrl)};try { await createRideEngine({stateFile:process.argv[1],call:async()=>({})});process.exitCode=2; } catch { process.stdout.write('locked'); }`;
 const result=await promisify(execFile)(process.execPath,['--input-type=module','-e',script,f.options.stateFile]);assert.equal(result.stdout,'locked');
});
test('cancel uncertainty cannot silently permit another cancellation',async t=>{
 const f=await fixture(t);await f.engine.close();const engine=await createRideEngine({...f.options,call:async(name,args)=>{if(name==='taxi_cancel_order')throw Error('lost');return f.options.call(name,args);}});
 await engine.search({keywords:'A',city:'北京市'});await engine.search({keywords:'B',city:'北京市'});await engine.estimate({from_lng:'1',from_lat:'2',from_name:'A',to_lng:'1',to_lat:'2',to_name:'B'});const p=await engine.propose({productCategory:'1'});engine.beginTurn(p.confirmationPhrase);await engine.submit();const c=await engine.proposeCancel();engine.beginTurn(c.confirmationPhrase);await engine.cancel();await engine.status();assert.equal(engine.snapshot().phase,'cancel_unknown');await assert.rejects(engine.proposeCancel());await engine.close();
});
test('unrecognized status cannot terminate an order or permit duplicate creation',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);await f.engine.submit();f.status('UNRECOGNIZED');await f.engine.status();assert.equal(f.engine.snapshot().phase,'unknown');await assert.rejects(f.engine.estimate({}));
});
test('malformed or mismatched returned identity cannot overwrite trusted order ID',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);await f.engine.submit();await f.engine.close();
 for(const orderId of [null,'','other',123]) {
 const engine=await createRideEngine({...f.options,call:async()=>({orderId,statusCode:0})});await assert.rejects(engine.status());assert.equal(engine.snapshot().order.orderId,'order');assert.equal(engine.snapshot().phase,'active');await engine.close();
 }
});
test('malformed status types never authorize terminal state',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);await f.engine.submit();
 for(const status of [[5],{},true,null]) {f.status(status);await f.engine.status();assert.equal(f.engine.snapshot().phase,'unknown');await assert.rejects(f.engine.estimate({}));}
});
test('cancel uncertainty stays sticky across unknown then active statuses',async t=>{
 const f=await fixture(t);await f.engine.close();const engine=await createRideEngine({...f.options,call:async(name,args)=>{if(name==='taxi_cancel_order')throw Error('lost');return f.options.call(name,args);}});
 await engine.search({keywords:'A',city:'北京市'});await engine.search({keywords:'B',city:'北京市'});await engine.estimate({from_lng:'1',from_lat:'2',from_name:'A',to_lng:'1',to_lat:'2',to_name:'B'});const p=await engine.propose({productCategory:'1'});engine.beginTurn(p.confirmationPhrase);await engine.submit();const c=await engine.proposeCancel();engine.beginTurn(c.confirmationPhrase);await engine.cancel();
 f.status('UNRECOGNIZED');await engine.status();assert.equal(engine.snapshot().phase,'cancel_unknown');f.status(0);await engine.status();assert.equal(engine.snapshot().phase,'cancel_unknown');await assert.rejects(engine.proposeCancel());f.status(7);assert.equal((await engine.status()).phase,'terminal');await assert.rejects(engine.cancel());await engine.close();
});
test('unsearched endpoints are rejected',async t=>{const f=await fixture(t);await assert.rejects(f.engine.estimate({from_lng:'1',from_lat:'2',from_name:'invented',to_lng:'1',to_lat:'2',to_name:'B'}));});
test('a new owner turn cannot estimate from an earlier turn search',async t=>{
 const f=await fixture(t);await f.engine.search({keywords:'A',city:'北京市'});await f.engine.search({keywords:'B',city:'北京市'});
 f.engine.beginTurn('a new request');await assert.rejects(f.engine.estimate({from_lng:'1',from_lat:'2',from_name:'A',to_lng:'1',to_lat:'2',to_name:'B'}));
 assert.equal(f.calls.some(call=>call.name==='taxi_estimate'),false);
});

test('read-only estimates preserve active and uncertain transaction state',async t=>{
 for(const mode of ['account-unverified','create-unknown','active']) {
  const f=await fixture(t);
  if(mode==='account-unverified') {
   await f.engine.close();
   f.engine=await createRideEngine({...f.options,call:(name,args)=>name==='taxi_query_order'
    ? Promise.resolve({statusUnavailable:true,statusText:'您当前没有未完成的订单。'}) : f.options.call(name,args)});
   t.after(()=>f.engine.close());await f.engine.status();assert.equal(f.timers.length,0);
  } else {
   const proposal=await f.quote();f.engine.beginTurn(proposal.confirmationPhrase);
   if(mode==='create-unknown')f.fail();
   await f.engine.submit();
  }
  const before=await readFile(f.options.stateFile,'utf8');const calls=f.calls.length;
  await f.engine.search({keywords:'A',city:'北京市'});await f.engine.search({keywords:'B',city:'北京市'});
  const quote=await f.engine.estimate({from_lng:'1',from_lat:'2',from_name:'A',to_lng:'1',to_lat:'2',to_name:'B'});
  assert.equal(quote.readOnly,true);assert.equal(quote.orderingUnavailable,true);assert.equal(quote.items[0].priceText,'20元');
  assert.equal(await readFile(f.options.stateFile,'utf8'),before);
  assert.deepEqual(f.calls.slice(calls).map(call=>call.name),['maps_textsearch','maps_textsearch','taxi_estimate']);
  await assert.rejects(f.engine.propose({productCategory:'1'}));await assert.rejects(f.engine.submit());
  await f.engine.close();
 }
});

test('Given active order, When query is text-only, Then identity stays blocked and polling continues until structured recovery',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);await f.engine.submit();await f.engine.close();
 let result={statusUnavailable:true,statusText:'您当前没有未完成的订单。',noActiveOrder:true};
 const engine=await createRideEngine({...f.options,call:async()=>result});t.after(()=>engine.close());
 const state=await engine.status();assert.equal(state.phase,'unknown');assert.equal(state.order.orderId,'order');assert.equal(state.order.statusCode,0);assert.equal(state.order.statusUnavailable,true);assert.equal(state.order.statusText,result.statusText);assert.equal(state.sandbox,true);assert.equal(f.timers.at(-1).ms,30000);
 await assert.rejects(engine.estimate({}));await assert.rejects(engine.proposeCancel());await assert.rejects(engine.cancel());
 result={statusUnavailable:true,statusText:'x'.repeat(5000)};await assert.rejects(engine.status());
 result={statusUnavailable:true,statusText:' '};await assert.rejects(engine.status());
 result={statusUnavailable:true,statusText:'到达',orderId:'other'};await assert.rejects(engine.status());assert.equal(engine.snapshot().order.orderId,'order');
 result={orderId:'order',statusCode:2};const recovered=await engine.status();assert.equal(recovered.phase,'active');assert.equal(recovered.order.statusUnavailable,undefined);assert.equal(recovered.order.statusText,undefined);assert.equal(f.timers.at(-1).ms,60000);await engine.close();
});

test('Given arrived order and text-only cancel response, Then uncertainty polls every 30 seconds across restart',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);await f.engine.submit();f.status(2);await f.engine.status();await f.engine.close();
 const options={...f.options,call:async(name,args)=>name==='taxi_cancel_order'?{content:[{type:'text',text:'取消成功'}]}:name==='taxi_query_order'?{statusUnavailable:true,statusText:'行程结束'}:f.options.call(name,args)};
 const engine=await createRideEngine(options);const proposal=await engine.proposeCancel();engine.beginTurn(proposal.confirmationPhrase);assert.equal((await engine.cancel()).phase,'cancel_unknown');
 assert.equal((await engine.status()).phase,'cancel_unknown');await assert.rejects(engine.proposeCancel());await engine.close();
 const restarted=await createRideEngine(options);t.after(()=>restarted.close());assert.equal(restarted.snapshot().order.orderId,'order');assert.equal(restarted.snapshot().order.statusUnavailable,true);assert.equal(f.timers.at(-1).ms,30000);await assert.rejects(restarted.estimate({}));await restarted.close();
});
test('Given ambiguous create, Then text-only account query never supplies order identity',async t=>{
 const f=await fixture(t);const p=await f.quote();f.engine.beginTurn(p.confirmationPhrase);f.fail();await f.engine.submit();await f.engine.close();
 const engine=await createRideEngine({...f.options,call:async()=>({statusUnavailable:true,statusText:'您当前没有未完成的订单。',noActiveOrder:true})});t.after(()=>engine.close());
 const state=await engine.status();assert.equal(state.order,null);assert.equal(state.phase,'unknown');assert.equal(state.reconciliation.identityVerified,false);assert.equal(state.reconciliation.currentOrder.statusUnavailable,true);assert.equal(f.timers.at(-1).ms,30000);await assert.rejects(engine.estimate({}));await engine.close();
});

test('new order directory persists private state before restart on the current host',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'didi-private-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const options={stateFile:join(dir,'private','state.json'),call:async()=>({orderId:'observed',statusCode:0}),setTimer:()=>({unref(){}}),clearTimer:()=>{}};
 const engine=await createRideEngine(options);await engine.status();await engine.close();
 if(process.platform==='win32') {checkProactivePath(join(dir,'private'));checkProactivePath(options.stateFile);}
 const restarted=await createRideEngine(options);assert.equal(restarted.snapshot().phase,'unknown');await assert.rejects(restarted.estimate({}));await restarted.close();
});

test('Windows rejects shared order directories before calling the provider', {skip: process.platform !== 'win32'}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'didi-shared-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 protectProactivePath(dir);
 await promisify(execFile)(join(process.env.SystemRoot,'System32','icacls.exe'),[dir,'/grant','*S-1-1-0:(OI)(CI)(R)']);
 await assert.rejects(createRideEngine({stateFile:join(dir,'state.json'),call:async()=>assert.fail('shared state cannot reach provider')}));
});
