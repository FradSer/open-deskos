import { createRidePreview } from './preview.mjs';
import { checkProactivePath, protectProactivePath, createProactiveDirectory } from '../proactive-private.mjs';
import { mkdir, lstat, readFile, open, rename, unlink, rmdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID, randomInt, createHash } from 'node:crypto';

export class DidiError extends Error {}

const blocked = phase => ['submitting','unknown','active','cancelling','cancel_unknown'].includes(phase);
const statusCode = value => (typeof value === 'number' && Number.isInteger(value)) || typeof value === 'string' ? (['0','1','2','4','5','7'].includes(String(value)) ? String(value) : null) : null;
const interval = status => ['0','1'].includes(statusCode(status)) ? 30000 : ['2','4'].includes(statusCode(status)) ? 60000 : null;
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024;
const statusTitle = '订单状态';
const simulatedRide = '沙箱测试，不代表真实车辆或真实行程';
const liveRide = '真实叫车';
const unconfirmed = '订单状态未确认，请查询状态，勿重复叫车或取消。';
const orderLabels = {0:'正在匹配司机',1:'司机已接单',2:'司机已到达',4:'行程中',5:'行程已完成',7:'订单已取消'};
const receiptActions = new Set(['确认叫车','取消订单','确认取消','查看订单状态']);

function renderActionReply(title, readings, notice, querySandbox = undefined) {
  const heading = querySandbox === undefined ? 'Badge' : 'Heading';
  return {
    message:[title,...readings.map(node=>`${node.props.label} ${node.props.value}`),notice,...(querySandbox ? [simulatedRide] : [])].join('\n'),
    presentation:{text:'',ui:{type:'Suggestion',props:{},children:[
      {type:heading,props:{value:title},children:[]},
      ...(querySandbox ? [{type:'Badge',props:{value:simulatedRide},children:[]}] : []),
      ...(readings.length ? [{type:'Readings',props:{},children:readings}] : []),
      {type:'Text',props:{value:notice},children:[]},
    ]}},
  };
}

const reading = (label,value) => ({type:'Reading',props:{label,value:String(value)},children:[]});

function orderStatusReply({order, phase, sandbox, reconciliation, noActiveOrder = false}) {
  const readings = order ? [reading('订单',order.orderId)] : [];
  const code = statusCode(order?.statusCode);
  const known = order && !order.statusUnavailable && ['active','terminal'].includes(phase) && orderLabels[code];
  const empty = phase === 'idle' || !order && !blocked(phase) && (noActiveOrder || reconciliation?.currentOrder?.noActiveOrder === true);
  const notice = known || (empty
    ? '当前没有确认的进行中订单。' : unconfirmed);
  if (order?.statusText && order.statusText.trim().replace(/[。.!！]+$/u,'') !== notice) {
    readings.push(reading(order.statusUnavailable ? '滴滴说明（未核实）' : '状态说明',order.statusText));
  }
  return renderActionReply(statusTitle,readings,notice,sandbox);
}

export function rideActionReply(state, operation = '') {
  if (operation === 'status') return orderStatusReply(state);
  const readings = [];
  const add = (label, value) => readings.push(reading(label,value));
  let notice;
  if (state.phase === 'proposed' && state.proposal?.kind === 'create') {
    add('路线',`${state.quote.route.from_name} → ${state.quote.route.to_name}`);
    add('车型',state.proposal.product.productName);
    add('预估价',`${state.proposal.product.priceText}（预估，非最终车费）`);
    add('有效期',new Date(state.quote.expiresAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'}));
    notice = '请核对行程，点击“确认叫车”后才会下单。';
  } else {
    if (state.order) add('订单',state.order.orderId);
    notice = state.phase === 'active' && state.proposal?.kind === 'cancel'
      ? '取消费用尚未确认。点击“确认取消”后才会取消订单。'
      : state.phase === 'active' ? '订单已创建。请以滴滴返回的后续订单状态为准。'
        : state.phase === 'terminal' ? operation === 'cancel' || statusCode(state.order?.statusCode) === '7' ? '订单已取消。' : '订单已结束。'
          : state.phase === 'idle' ? '当前没有确认的进行中订单。'
            : unconfirmed;
    if (state.order?.statusText) add('状态说明',state.order.statusText);
  }
  return renderActionReply(state.sandbox ? simulatedRide : liveRide,readings,notice);
}

function matchOrderReply({sandbox, order, quote}) {
  const environment = sandbox ? simulatedRide : liveRide;
  return ({transcript,message}) => {
    const lines = message.split('\n');
    const status = lines[0] === statusTitle && lines.includes(simulatedRide) === sandbox;
    // Receipts saved by older releases still use the ride environment as their heading.
    const legacy = lines[0] === environment && (receiptActions.has(transcript) || /^(?:确认叫车|确认取消订单)[\s　]/u.test(transcript));
    if (!status && !legacy) return false;
    return order ? lines[1] === `订单 ${order.orderId}`
      : Boolean(quote && !lines[1]?.startsWith('订单 ') && lines.includes(unconfirmed));
  };
}

/** A single resident controller owns each state file. No automatic mutation retries. */
export async function createRideEngine({stateFile, call, sandbox = true, now = Date.now, quoteTtlMs = 120000, onUpdate = (_snapshot) => {}, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = timer => clearTimeout(timer)}) {
  const dir = dirname(stateFile);
  createProactiveDirectory(dir);
  if (process.platform === 'win32') checkProactivePath(dir);
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.platform !== 'win32' && ((info.mode & 0o077) || info.uid !== process.getuid?.()))) throw new DidiError('打车状态目录必须为当前用户私有目录。');
  const lock = `${stateFile}.lock`;
  try { await mkdir(lock,{mode:0o700}); }
  catch {
    const recovery = `${lock}.recover`;
    try { await mkdir(recovery,{mode:0o700}); } catch { throw new DidiError('打车状态正在恢复；请人工核实。'); }
    try {
    let pid;
    try { pid=Number(await readFile(`${lock}/pid`,'utf8')); } catch { throw new DidiError('打车状态已被占用；请人工检查锁。'); }
    if(!Number.isSafeInteger(pid) || pid<=0) throw new DidiError('打车状态锁无效。');
    try { process.kill(pid,0); throw new DidiError('打车服务已在运行。'); }
    catch(error) { if(error.code!=='ESRCH') throw new DidiError('打车服务已在运行或无法核实。'); }
    // A unique rename prevents two stale-lock recoverers from both owning the old lock.
    const stale=`${lock}.${randomUUID()}.stale`;
    await rename(lock,stale);await unlink(`${stale}/pid`);await rmdir(stale);
    await mkdir(lock,{mode:0o700});
    } finally { await rmdir(recovery); }
  }
  const pidFile=await open(`${lock}/pid`,'wx',0o600);try {await pidFile.writeFile(String(process.pid));} finally {await pidFile.close();}
  const release = async () => {await unlink(`${lock}/pid`);await rmdir(lock);};
  let state = {version:1,sandbox,phase:'idle',quote:null,proposal:null,order:null,reconciliation:null};
  try {
    const info = await lstat(stateFile);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1048576 || (process.platform !== 'win32' && ((info.mode & 0o077) || info.uid !== process.getuid?.()))) throw Error();
    if (process.platform === 'win32') checkProactivePath(stateFile);
    state = JSON.parse(await readFile(stateFile,'utf8'));
    if (state.version !== 1 || state.sandbox !== sandbox || (['active','cancelling','cancel_unknown'].includes(state.phase) && !state.order) || (state.order && !text(state.order.orderId)) || (state.quote && (!text(state.quote.id) || !text(state.quote.traceId) || !Number.isFinite(state.quote.expiresAt) || !Array.isArray(state.quote.items))) || !['idle','quoted','proposed','submitting','unknown','active','cancelling','cancel_unknown','terminal'].includes(state.phase)) throw Error();
  } catch (error) { if (error.code !== 'ENOENT') {await release();throw new DidiError('无法安全读取打车状态；请人工检查，禁止重新下单。');} }
  if (state.phase === 'submitting') state.phase = 'unknown';
  if (state.phase === 'cancelling') state.phase = 'cancel_unknown';
  // Confirmation authority is deliberately volatile and cannot survive restart.
  let turn = 0; let userText = ''; let proposalTurn = -1; let proposalDeadline = 0; let timer; let closed = false; let queue = Promise.resolve();
  const actionSession = randomUUID();
  const places = new Set();
  const previews = createRidePreview({ call, now, ttlMs: quoteTtlMs });
  const snapshot = () => structuredClone(state);
  const save = async () => {
    const temporary = `${stateFile}.${randomUUID()}.tmp`;
    try {
      const file = await open(temporary,'wx',0o600);
      try { if (process.platform === 'win32') protectProactivePath(temporary); await file.writeFile(JSON.stringify(state)); await file.sync(); } finally { await file.close(); }
      await rename(temporary,stateFile);
      if (process.platform !== 'win32') {
        const directory = await open(dir,'r');try { await directory.sync(); } finally { await directory.close(); }
      }
    } finally { await unlink(temporary).catch(() => {}); }
    try { await onUpdate(snapshot()); } catch { /* UI failure cannot affect purchase state. */ }
  };
  const serial = operation => {
    const task = queue.then(() => { if (closed) throw new DidiError('打车服务已关闭。'); return operation(); });
    queue = task.catch(() => {}); return task;
  };
  const disarm = () => { userText=''; proposalTurn=-1; proposalDeadline=0; };
  const environment = sandbox ? simulatedRide : liveRide;
  let performingAction = false;
  // Host-owned controls are separate from generated prose and cannot restore authority.
  const replyActions = () => {
    if (closed) return [];
    const ride = state.quote?.route;
    const rideRoute = state.phase !== 'terminal' && ride?.from_name && ride?.to_name
      ? `${ride.from_name} → ${ride.to_name}` : undefined;
    const action = (label, command, context, expiresAt = undefined, execute = undefined, operation = '', matchesReply = undefined) => {
      /** @type {{id:string,label:string,text:string,context?:string,rideRoute?:string,expiresAt?:number,matchesReply?:(reply:{transcript:string,message:string})=>boolean,perform?:()=>Promise<ReturnType<typeof rideActionReply>>}} */
      const value = {
      id: createHash('sha256').update(JSON.stringify([actionSession,state.phase,state.quote?.id,state.order?.orderId,state.proposal?.confirmationPhrase,label,command,expiresAt])).digest('hex'),
      label, text: command,
      ...(context ? {context:`${environment} · ${context}`} : {}),
      ...(rideRoute ? {rideRoute} : {}),
      ...(expiresAt === undefined ? {} : {expiresAt}),
      ...(matchesReply ? {matchesReply} : {}),
      };
      if (execute) value.perform = async () => {
        if (performingAction || !replyActions().some(current=>current.id===value.id)
          || expiresAt !== undefined && now() >= expiresAt) throw new DidiError('当前操作已失效，请查看最新状态。');
        performingAction = true;
        try { api.beginTurn(command);await execute();return rideActionReply(state,operation); }
        finally { performingAction = false; }
      };
      return value;
    };
    const matchesReply = matchOrderReply(state);
    const status = () => action('查看订单状态','查询当前滴滴订单状态',undefined,undefined,()=>api.status(),'status',matchesReply);
    if (['unknown','cancel_unknown','submitting','cancelling','terminal'].includes(state.phase)) return [status()];
    if (state.phase === 'active') {
      if (state.proposal?.kind === 'cancel' && proposalTurn >= 0 && now() < proposalDeadline
        && state.proposal.orderId === state.order?.orderId && ['0','1','2'].includes(statusCode(state.order?.statusCode))) {
        return [action('确认取消',state.proposal.confirmationPhrase,`订单 ${state.order.orderId} · 取消费用尚未确认，请以滴滴结果为准。`,proposalDeadline,()=>api.cancel(),'cancel')];
      }
      return [status(), ...(['0','1','2'].includes(statusCode(state.order?.statusCode))
        ? [action('取消订单','请准备取消当前滴滴订单，先展示取消费用情况并等待我另行确认。',`订单 ${state.order.orderId}`,undefined,()=>api.proposeCancel(),'',matchesReply)] : [])];
    }
    const quote = state.quote;
    if (!quote || !['quoted','proposed'].includes(state.phase)) return [];
    const route = `${quote.route.from_name} → ${quote.route.to_name}`;
    if (now() >= quote.expiresAt) return [action('重新查价',`请重新查询从${quote.route.from_name}到${quote.route.to_name}的滴滴预估价，先核实当前地点和车型，不要下单。`,`${route} · 报价已过期。`)];
    if (state.proposal?.kind === 'create' && state.proposal.quoteId === quote.id && proposalTurn >= 0) {
      const product = state.proposal.product;
      return [action('确认叫车',state.proposal.confirmationPhrase,`${route} · ${product.productName} · ${product.priceText}（预估，非最终车费）`,quote.expiresAt,()=>api.submit())];
    }
    return quote.items.slice(0,8).map(product => action(`选择${product.productName} · ${product.priceText}`,`选择当前滴滴报价中的${product.productName}，请展示路线和预估价并准备叫车确认，不要立即下单。`,`${route} · 预估价，非最终车费。`,quote.expiresAt,()=>api.propose({productCategory:product.productCategory})));
  };
  const requireFree = () => { if(blocked(state.phase)) throw new DidiError('已有订单或结果不明；请先查询或人工核实。'); };
  const requireQuote = () => { if(!state.quote || now() >= state.quote.expiresAt) { disarm(); throw new DidiError('报价已过期；请重新估价并确认。'); } };
  const authorized = kind => {
    const expected = state.proposal?.confirmationPhrase?.replace(/\s/g,'');
    const input = userText.replace(/\s/g,'');
    // Preserve punctuation in the selected label before tolerating speech punctuation.
    const matches = input.replace(/[，。！？,.!?]+$/u,'') === expected || input.replace(/[，。！？,.!?]/gu,'') === expected;
    if (!state.proposal || state.proposal.kind !== kind || proposalTurn < 0 || turn <= proposalTurn || proposalDeadline && now() >= proposalDeadline || !matches) throw new DidiError('请在下一次用户输入中完整回复确认口令。');
    disarm();
  };
  const schedule = (retryAfterMs = 0) => {
    if(timer) clearTimer(timer); timer=null;
    if(closed || !['active','cancel_unknown','unknown'].includes(state.phase)) return;
    if(!state.order && !state.quote) return;
    const ms = state.phase === 'unknown' || state.order?.statusUnavailable === true ? 30000 : interval(state.order?.statusCode) ?? (state.phase === 'cancel_unknown' ? 30000 : null);
    if(ms) { timer=setTimer(() => { api.status().catch(error => { if(!closed) schedule(error?.retryAfterMs); }); },Math.max(ms,Number.isFinite(retryAfterMs)?retryAfterMs:0)); timer?.unref?.(); }
  };
  const api = {
    previewRide: async (route, signal, valid) => ({ ...await previews.search(route, signal, valid), sandbox }),
    estimatePreview(params) {
      if (userText.trim() !== `查看报价 ${params.handle} ${params.from} ${params.to}`) throw new DidiError('请在行程详情中明确选择起终点并请求当前报价。');
      let route;
      try { route = previews.route(params); } catch { throw new DidiError('行程预览已过期或重启失效。请先刷新该建议的行程详情，重新选择起终点，再请求当前报价。'); }
      places.add(JSON.stringify([route.from_name, route.from_lng, route.from_lat]));
      places.add(JSON.stringify([route.to_name, route.to_lng, route.to_lat]));
      return api.estimate(route, turn);
    },
    beginTurn(input) { turn++; userText=typeof input === 'string' ? input : ''; places.clear(); },
    snapshot,
    replyActions,
    search: args => serial(async () => {
      if(!text(args.keywords) || !text(args.city)) throw new DidiError('请提供地点关键词及完整城市名称。');
      const result = await call('maps_textsearch',{keywords:args.keywords,city:args.city});
      const valid=result.filter(p=>text(p.display_name) && Number.isFinite(p.location?.lng) && Number.isFinite(p.location?.lat));
      for(const p of valid) places.add(JSON.stringify([p.display_name,String(p.location.lng),String(p.location.lat)]));
      return valid;
    }),
    estimate: (route, expectedTurn = undefined) => serial(async () => {
      if (expectedTurn !== undefined && expectedTurn !== turn) throw new DidiError('当前用户输入已结束；请重新请求报价。');
      const readOnly = blocked(state.phase);
      if (!readOnly) { disarm(); state.proposal=null;state.quote=null;state.order=null;state.phase='idle'; await save(); }
      for(const prefix of ['from','to']) {
        if(!places.has(JSON.stringify([route[`${prefix}_name`],route[`${prefix}_lng`],route[`${prefix}_lat`]]))) throw new DidiError('起终点必须使用本次地点搜索返回的名称和坐标。');
      }
      const args=Object.fromEntries(['from_lng','from_lat','from_name','to_lng','to_lat','to_name'].map(k=>[k,route[k]]));
      const result=await call('taxi_estimate',args);
      if (expectedTurn !== undefined && expectedTurn !== turn) throw new DidiError('当前用户输入已结束；请重新请求报价。');
      if(!text(result.traceId) || !Array.isArray(result.items) || !result.items.length || !result.items.every(p=>text(p.productName)&&text(p.productCategory)&&text(p.priceText))) throw new DidiError('滴滴报价数据不完整。');
      const quote={id:randomUUID(),traceId:result.traceId,items:result.items,route:args,expiresAt:now()+quoteTtlMs};
      // Discovery must not replace an active or uncertain transaction's authority.
      if (readOnly) return {...quote,readOnly:true,orderingUnavailable:true};
      state.quote=quote;state.phase='quoted';await save();return snapshot().quote;
    }),
    propose: ({productCategory}) => serial(async () => {
      requireFree();requireQuote();const product=state.quote.items.find(p=>p.productCategory===productCategory);if(!product) throw new DidiError('请选择报价中存在的车型。');
      disarm();const nonce=String(randomInt(100000,1000000));const confirmationPhrase=`确认叫车 ${product.productName} ${nonce}`;
      state.proposal={kind:'create',quoteId:state.quote.id,product,confirmationPhrase};proposalTurn=turn;proposalDeadline=state.quote.expiresAt;state.phase='proposed';await save();
      return {sandbox,route:state.quote.route,product,expiresAt:state.quote.expiresAt,confirmationPhrase};
    }),
    submit: () => serial(async () => {
      requireFree();requireQuote();if(state.proposal?.quoteId!==state.quote.id) throw new DidiError('报价发生变化，请重新确认。');authorized('create');
      state.phase='submitting';await save();
      try {
        const result=await call('taxi_create_order',{product_category:state.proposal.product.productCategory,estimate_trace_id:state.quote.traceId});
        if(!text(result.orderId)) throw Error();
        state.order={...result,statusCode:result.statusCode ?? 0};state.phase='active';
      } catch { state.phase='unknown'; }
      state.proposal=null;await save();schedule();return snapshot();
    }),
    status: () => serial(async () => {
      const result=await call('taxi_query_order',state.order ? {order_id:state.order.orderId} : {});
      if((result.statusUnavailable === true || Object.hasOwn(result,'statusText')) && (typeof result.statusText !== 'string' || !result.statusText.trim() || result.statusText.length > 4096)) throw new DidiError('订单状态说明缺失或过长；请稍后查询。');
      if(state.order) {
        if(Object.hasOwn(result,'orderId') && (!text(result.orderId) || result.orderId!==state.order.orderId)) throw new DidiError('订单查询身份不匹配；请人工核实。');
        if(result.statusUnavailable === true) {
          // Keep the last machine status as history, never infer authority from prose.
          state.order={...state.order,statusUnavailable:true,statusText:result.statusText};
          state.phase=state.phase==='cancel_unknown' ? 'cancel_unknown' : 'unknown';
          state.proposal=null;disarm();
        } else {
          if(result.statusCode===undefined) throw new DidiError('订单状态缺失；请稍后查询。');
          state.order={...state.order,...result,orderId:state.order.orderId};
          delete state.order.statusUnavailable;
          if(!Object.hasOwn(result,'statusText'))delete state.order.statusText;
          if(!Object.hasOwn(result,'status'))delete state.order.status;
          state.phase=['5','7'].includes(statusCode(result.statusCode)) ? 'terminal' : state.phase==='cancel_unknown' ? 'cancel_unknown' : interval(result.statusCode) ? 'active' : 'unknown';
        }
      } else {
        // Account-current order is evidence, never proof of an ambiguous submission's identity.
        state.reconciliation={observedAt:now(),currentOrder:result,identityVerified:false};
        if(result.noActiveOrder === true && !Object.hasOwn(result,'orderId')) {
          // A create always persists its quote before submission. Without it or
          // an order, this legacy unknown came only from account observation.
          if(state.phase==='unknown' && !state.quote && !state.proposal) {state.phase='idle';disarm();}
        } else if((text(result.orderId) || result.statusUnavailable === true) && state.phase!=='unknown') {state.phase='unknown';disarm();}
      }
      await save();schedule();return snapshot();
    }),
    proposeCancel: ({reason='' } = {}) => serial(async () => {
      if(state.phase!=='active' || !state.order || !['0','1','2'].includes(statusCode(state.order.statusCode))) throw new DidiError('当前订单无法取消或结果尚不明确。');
      if(typeof reason!=='string' || reason.length>512) throw new DidiError('取消原因过长。');
      disarm();state.proposal={kind:'cancel',orderId:state.order.orderId,reason,confirmationPhrase:`确认取消订单 ${randomInt(100000,1000000)}`};proposalTurn=turn;proposalDeadline=now()+quoteTtlMs;await save();return structuredClone(state.proposal);
    }),
    cancel: () => serial(async () => {
      if(state.phase!=='active' || !state.order || state.proposal?.orderId!==state.order.orderId || !['0','1','2'].includes(statusCode(state.order.statusCode))) throw new DidiError('当前订单无法取消。');
      authorized('cancel');state.phase='cancelling';await save();
      try { const result=await call('taxi_cancel_order',{order_id:state.order.orderId,reason:state.proposal.reason});state.phase=result.success===true ? 'terminal' : 'cancel_unknown'; }
      catch { state.phase='cancel_unknown'; }
      state.proposal=null;await save();schedule();return snapshot();
    }),
    driverLocation: () => serial(async () => {
      if(state.phase!=='active' || !state.order) throw new DidiError('没有已确认的进行中订单。');
      return call('taxi_get_driver_location',{order_id:state.order.orderId});
    }),
    async close() { if(closed) return;closed=true; previews.clear(); if(timer) clearTimer(timer); disarm();await queue;await release(); },
  };
  try { await save(); schedule();return api; } catch(error) { await release();throw error; }
}
