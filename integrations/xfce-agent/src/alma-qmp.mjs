// Port of yetone/alma 64c99d641741b7a63a8d87e7e6c600e29f51a1fa (see ALMA-LICENSE).
// server-go/internal/computeruse/conn.go: newConn, requestCtx, drop, armHeadLocked,
// forgetLocked, handle and close. Use QMP framing on the operator's single VM socket.
import { randomBytes } from 'node:crypto';
import net from 'node:net';

const failure = (code, message) => Object.assign(Error(message), { code });
const timeout = () => failure('timeout', 'QMP command deadline exceeded');
const aborted = () => failure('aborted', 'QMP command cancelled');

export async function connectQmp(socketPath, { timeoutMs = 10000, onEvent } = {}) {
  const socket = net.createConnection({ path: socketPath });
  const greeting = Promise.withResolvers();
  // An expired caller leaves the wire queue intact until its reply or the watchdog.
  const waiters = new Map(), sent = new Map();
  let closed, headTimer, buffered = '';
  const head = () => sent.keys().next().value;

  function drop(id, error, value) {
    const waiter = waiters.get(id);
    if (!waiter) return;
    waiters.delete(id);
    clearTimeout(waiter.timer);
    waiter.signal?.removeEventListener('abort', waiter.cancel);
    if (error) waiter.reject(error);
    else waiter.resolve(value);
  }

  function close(reason = failure('helper_disconnected', 'QMP connection unavailable')) {
    if (closed) return;
    closed = reason;
    clearTimeout(headTimer);
    greeting.reject(reason);
    const stalled = reason.code === 'connection_reset' ? head() : undefined;
    for (const id of waiters.keys()) drop(id, id === stalled ? timeout() : reason);
    sent.clear();
    socket.destroy();
    // A different connection could belong to a different VM generation.
    onEvent?.('DISCONNECTED');
  }

  function armHead() {
    clearTimeout(headTimer);
    const id = head();
    if (closed || id === undefined) return;
    headTimer = setTimeout(() => {
      if (head() === id) close(failure('connection_reset', 'QMP command queue stalled'));
    }, sent.get(id));
  }

  function forget(id) {
    const first = head();
    if (sent.delete(id) && id === first) armHead();
  }

  async function command(name, args = {}, { signal, timeoutMs: deadline = timeoutMs } = {}) {
    if (closed) throw closed;
    if (signal?.aborted) throw aborted();
    const id = randomBytes(8).toString('hex');
    const line = JSON.stringify({ execute: name, arguments: args, id }) + '\n';
    const waiter = Promise.withResolvers();
    const cancel = () => drop(id, aborted());
    const timer = setTimeout(() => drop(id, timeout()), deadline);
    waiters.set(id, { ...waiter, signal, cancel, timer });
    signal?.addEventListener('abort', cancel, { once: true });
    sent.set(id, deadline);
    if (sent.size === 1) armHead();
    function writeFailed() {
      forget(id);
      drop(id, failure('write_failed', 'QMP write failed'));
      close();
    }
    try { socket.write(line, error => { if (error) writeFailed(); }); }
    catch { writeFailed(); }
    return waiter.promise;
  }

  function handle(line) {
    let message;
    try { message = JSON.parse(line); } catch { close(); return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return close();
    if (message.QMP) return greeting.resolve();
    if (message.event) return onEvent?.(message.event);
    if (typeof message.id !== 'string') return;
    forget(message.id);
    if (message.error) drop(message.id, failure('command_rejected', 'QMP command rejected'));
    else if (Object.hasOwn(message, 'return')) drop(message.id, undefined, message.return);
    else close();
  }

  socket.on('error', () => close());
  socket.on('close', () => close());
  socket.setEncoding('utf8').on('data', text => {
    buffered += text;
    let end;
    while (!closed && (end = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      if (Buffer.byteLength(line) > 1024 * 1024) return close();
      if (line.trim()) handle(line);
    }
    if (Buffer.byteLength(buffered) > 1024 * 1024) close();
  });
  const connectTimeout = setTimeout(() => close(), timeoutMs);
  try {
    await greeting.promise;
    await command('qmp_capabilities');
    return { command, close: () => close() };
  } catch (error) { close(); throw error; }
  finally { clearTimeout(connectTimeout); }
}
