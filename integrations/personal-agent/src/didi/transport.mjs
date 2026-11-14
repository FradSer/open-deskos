import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { readProactiveFile } from '../proactive-private.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const ALLOWED = new Set(['maps_textsearch', 'taxi_estimate', 'taxi_create_order', 'taxi_query_order', 'taxi_cancel_order', 'taxi_get_driver_location']);
const safeError = (code = undefined, retryAfterMs = undefined) => Object.assign(new Error('滴滴服务请求失败；请检查配置或稍后查询状态。'),
  Number.isInteger(code) ? {code,...(Number.isFinite(retryAfterMs) ? {retryAfterMs} : {})} : {});

async function deadline(operation, timeoutMs, abort = () => {}) {
  let timer;
  try { return await Promise.race([operation, new Promise((_,reject) => {timer=setTimeout(()=>{abort();reject(safeError());},timeoutMs);})]); }
  finally {clearTimeout(timer);}
}

/** Bound every HTTP response body, including streamed SSE and initialization notifications. */
export function boundedDidiFetch(fetchImpl = globalThis.fetch, timeoutMs = 20000, maxBytes = 1048576) {
  return async (url, init = {}) => {
    const signal=AbortSignal.any([...(init.signal ? [init.signal] : []),AbortSignal.timeout(timeoutMs)]);
    const response=await fetchImpl(url,{...init,redirect:'error',signal});
    if(!response.body) return response;
    const reader=response.body.getReader();let bytes=0;
    const body=new ReadableStream({
      async pull(controller) {
        try {
          const result=await reader.read();
          if(result.done) {controller.close();return;}
          bytes+=result.value.byteLength;
          if(bytes>maxBytes) {await reader.cancel();throw safeError();}
          controller.enqueue(result.value);
        } catch {controller.error(safeError());}
      },
      async cancel() {await reader.cancel();},
    });
    return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
  };
}

/** Credentials never enter returned errors, logs, or persisted state. */
export async function createDidiTransport({ keyFile, sandbox = true, connectTimeoutMs = 15000, now = Date.now, onDiagnostic = (_record) => {}, clientFactory = () => new Client({name:'odk-rides',version:'1.0.0'}), transportFactory = (url, signal) => new StreamableHTTPClientTransport(url, {fetch:boundedDidiFetch(),reconnectionOptions:{maxRetries:0,initialReconnectionDelay:1000,maxReconnectionDelay:1000,reconnectionDelayGrowFactor:1}, requestInit:{redirect:'error',signal}}) }) {
  let client;
  let cooldownUntil=0;
  const report = (operation, outcome, started, details = {}) => {
    try { onDiagnostic({operation,outcome,sandbox,elapsedMs:Math.max(0,Math.round(performance.now()-started)),...details}); } catch { /* Diagnostics cannot affect a ride operation. */ }
  };
  const started=performance.now();
  try {
    let key;
    if (process.platform === 'win32') {
      key = readProactiveFile(keyFile, 8192).trim();
      if (!key || /\s/.test(key)) throw safeError();
    } else {
    const file = await open(keyFile, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile() || (info.mode & 0o077) || info.uid !== process.getuid?.() || info.size > 8192) throw safeError();
      key = (await file.readFile('utf8')).trim();
      if (!key || /\s/.test(key)) throw safeError();
    } finally { await file.close(); }
    }
    const url = new URL(`https://mcp.didichuxing.com/mcp-servers${sandbox ? '-sandbox' : ''}`);
    url.searchParams.set('key', key);
    client = clientFactory();
    client.onerror = () => {};
    const connectionAbort=new AbortController();
    await deadline(client.connect(transportFactory(url,connectionAbort.signal), {timeout:connectTimeoutMs}),connectTimeoutMs,()=>connectionAbort.abort());
    report('connect','success',started);
  } catch {
    report('connect','failed',started);
    if(client) await deadline(client.close(),1000).catch(() => {});
    throw safeError();
  }
  return {
    async call(name, args) {
      if (!ALLOWED.has(name)) throw new Error('不支持的滴滴操作。');
      const started=performance.now();
      let phase='request';
      try {
        if(cooldownUntil>now()) {phase='cooldown';throw safeError(-32001,cooldownUntil-now());}
        const result = await client.callTool({name,arguments:args}, undefined, {timeout:20000});
        phase='response';
        if (result.isError) throw safeError();
        if (name === 'maps_textsearch') {
          const text = result.content.find(part => part.type === 'text');
          if (!text || text.type !== 'text') throw safeError();
          const parsed = JSON.parse(text.text);
          if (!Array.isArray(parsed)) throw safeError();
          report(name,'success',started,{count:parsed.length});
          return parsed;
        }
        // Queries can omit structured status. Only the exact account-empty reply
        // has a bounded meaning; it cannot identify or settle a submitted order.
        if (name === 'taxi_query_order' && result.structuredContent === undefined) {
          const statusText = (result.content ?? []).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text.trim()).filter(Boolean).join('\n').slice(0,4096);
          if (!statusText) throw safeError();
          report(name,'success',started,{statusUnavailable:true});
          const noActiveOrder = !Object.hasOwn(args,'order_id') && result.content?.length === 1
            && result.content[0].type === 'text' && result.content[0].text.trim() === '您当前没有未完成的订单。';
          return {statusUnavailable:true,statusText,...(noActiveOrder ? {noActiveOrder:true} : {})};
        }
        if (!result.structuredContent || typeof result.structuredContent !== 'object') throw safeError();
        const data=result.structuredContent;
        report(name,'success',started,{
          ...(Array.isArray(data.items) ? {count:data.items.length} : {}),
          ...(name==='taxi_estimate' && typeof data.traceId==='string' && data.traceId.length<=1024
            ? {traceHash:createHash('sha256').update(data.traceId).digest('hex')} : {}),
        });
        return result.structuredContent;
      } catch (error) {
        const rateLimited=error?.code===-32001 && !Number.isFinite(error?.data?.timeout) && !Number.isFinite(error?.data?.maxTotalTimeout);
        if(rateLimited && phase!=='cooldown')cooldownUntil=now()+60000;
        const retryAfterMs=rateLimited ? Math.max(0,cooldownUntil-now()) : undefined;
        report(name,'failed',started,{phase,...(Number.isInteger(error?.code) ? {errorCode:error.code} : {}),
          ...(retryAfterMs!==undefined ? {retryAfterMs} : {})});throw safeError(error?.code,retryAfterMs);
      }
    },
    async close() { try { await deadline(client.close(),1000); } catch { throw safeError(); } },
  };
}
