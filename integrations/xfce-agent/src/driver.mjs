import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connectQmp, createInputController, ppmToPng, RELEASED_KEYS } from './qmp.mjs';
import { InputQueue, PRIVATE } from './alma-screen.mjs';
import { createFixtureMonitor, fixtureVisualTask, validateFixtureRun, validateFixtureSubmission, verifyFixture } from './fixture.mjs';

export { FIXTURE_GOAL, createFixtureMonitor, validateFixtureRun, validateFixtureSubmission, verifyFixture } from './fixture.mjs';

/** QMP and VNC observe the same QEMU display. No DOM enters the model input. */
export async function createQmpDesktopDriver({ qmpSocket, fixtureEndpoint, captureDirectory, width = 1280, height = 800 }) {
  // Adapted from yetone/alma 64c99d641741b7a63a8d87e7e6c600e29f51a1fa (ALMA-LICENSE).
  // server-go/internal/screenlive/life.go: endLocked stops input before held-key cleanup.
  let invalid = false, closing = false, closed, capture;
  const lifetime = new AbortController();
  const inputs = new InputQueue();
  const listeners = new Set();
  const valid = () => { if (invalid || closing) throw Error('Virtual machine generation is unavailable'); };
  const qmp = await connectQmp(qmpSocket, { onEvent: event => {
    if (closing || invalid || !['RESET', 'SHUTDOWN', 'STOP', 'DISCONNECTED'].includes(event)) return;
    invalid = true;
    lifetime.abort();
    for (const listener of listeners) { try { listener(event); } catch { /* The driver remains fenced. */ } }
  } });
  try {
    const input = createInputController({ command: qmp.command, width, height });
    const monitor = createFixtureMonitor(fixtureEndpoint);
    await mkdir(captureDirectory, { recursive: true, mode: 0o700 });
    const schema = await qmp.command('query-qmp-schema');
    const keyEnum = schema.find(entry => {
      const values = entry.members?.map(member => member.name) ?? entry.values;
      return Array.isArray(values) && RELEASED_KEYS.every(key => values.includes(key));
    });
    const allKeys = keyEnum?.members?.map(member => member.name) ?? keyEnum?.values;
    if (!Array.isArray(allKeys) || !RELEASED_KEYS.every(key => allKeys.includes(key))) throw Error('The VM keyboard contract is unavailable');
    // Recover a possibly held key after a killed worker without replaying input.
    async function releaseAll() {
      await input.release();
      const events = [
        ...allKeys.filter(key => key !== 'unmapped').map(key => ({ type: 'key', data: { down: false, key: { type: 'qcode', data: key } } })),
        ...['left', 'middle', 'right', 'wheel-up', 'wheel-down', 'side', 'extra'].map(button => ({ type: 'btn', data: { down: false, button } })),
      ];
      for (let offset = 0; offset < events.length; offset += 16) {
        await qmp.command('input-send-event', { events: events.slice(offset, offset + 16) });
        if (offset + 16 < events.length) await delay(10);
      }
    }
    await releaseAll();
    async function guard(context) {
      valid();
      const state = await monitor(context);
      valid();
      if (context?.task) validateFixtureRun(context.task, state);
      return { privacyRequired: state.privacyRequired };
    }
    // server-go/internal/screenlive/pump.go, tickLocked and shotLandedLocked. The pending shot
    // owns its temporary file until QEMU replies, even during private takeover.
    async function shoot(signal) {
      await inputs.drained();
      valid();
      signal?.throwIfAborted();
      const temporary = await mkdtemp(join(captureDirectory, 'frame-'));
      try {
        valid();
        signal?.throwIfAborted();
        const filename = join(temporary, 'display.ppm');
        await qmp.command('screendump', { filename });
        valid();
        signal?.throwIfAborted();
        const frame = ppmToPng(await readFile(filename));
        valid();
        signal?.throwIfAborted();
        if (frame.width !== width || frame.height !== height) throw Error('Virtual desktop geometry changed');
        return frame;
      } finally { await rm(temporary, { recursive: true, force: true }); }
    }
    return {
      onInvalidation(listener) { listeners.add(listener); if (invalid) listener('INVALIDATED'); return () => listeners.delete(listener); },
      async validateSubmission(task) { valid(); validateFixtureSubmission(task, await monitor()); valid(); },
      visualTask: fixtureVisualTask,
      guard,
      async capture({ signal } = {}) {
        valid();
        if (capture) throw Error('A frame is already pending');
        capture = shoot(signal);
        try {
          const frame = await capture;
          valid();
          signal?.throwIfAborted();
          return frame;
        } finally { capture = undefined; }
      },
      // server-go/internal/screenlive/input.go, remoteLocked. Resolve authority at the head
      // of the queue. The QMP device cannot promise safe replay after a reset.
      async act(action, context = {}) {
        valid();
        if (capture) throw Error('A frame is already pending');
        const signal = context.signal ? AbortSignal.any([lifetime.signal, context.signal]) : lifetime.signal;
        return inputs.enqueue(async () => {
          valid();
          signal.throwIfAborted();
          if (context.task && (await guard({ ...context, signal })).privacyRequired) return PRIVATE;
          valid();
          await input.act(action, { signal });
          await delay(180, undefined, { signal: lifetime.signal });
          valid();
        });
      },
      release: () => inputs.enqueue(releaseAll),
      async verify(context) { valid(); const state = await monitor(context); valid(); return verifyFixture(state, context?.task); },
      async inspect(context) { valid(); const state = await monitor(context); valid(); return state; },
      close() {
        closing = true;
        lifetime.abort();
        return closed ??= (async () => {
          await capture?.catch(() => {});
          try { await inputs.enqueue(releaseAll); } finally { qmp.close(); }
        })();
      },
    };
  } catch (error) { closing = true; qmp.close(); throw error; }
}
