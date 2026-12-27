// A private process with the production desktop runtime and no host display.
// The QMP input controller sends events only to this generated pixel buffer.
import { randomBytes, randomInt } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { join } from 'node:path';
import { createVisualDecision } from '../../src/model.mjs';
import { createInputController, ppmToPng } from '../../src/qmp.mjs';
import { openDesktopRuntime } from '../../src/runtime.mjs';
import { startDesktopServer } from '../../src/server.mjs';

function simulatedDisplay() {
  const width = 680, height = 420, left = randomInt(2) === 0;
  const target = left ? 40 : 395;
  const pointer = {};
  let hit = false, clicks = 0;
  const controller = createInputController({
    width, height,
    async command(name, { events }) {
      if (name !== 'input-send-event') throw Error('Unexpected fixture command');
      for (const { type, data } of events) {
        if (type === 'abs') pointer[data.axis] = Math.round(data.value * ((data.axis === 'x' ? width : height) - 1) / 32767);
        if (type === 'btn' && data.button === 'left' && data.down) {
          clicks++;
          hit = pointer.x >= target && pointer.x < target + 245 && pointer.y >= 128 && pointer.y < 264;
        }
      }
    },
  });
  return {
    capture() {
      const pixels = Buffer.alloc(width * height * 3, 250);
      for (const start of [40, 395]) {
        const rgb = Buffer.from(start !== target ? [240, 89, 38] : hit ? [28, 181, 75] : [31, 89, 226]);
        for (let row = 128; row < 264; row++) pixels.fill(rgb, (row * width + start) * 3, (row * width + start + 245) * 3);
      }
      return ppmToPng(Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]));
    },
    async act(action, context) {
      if (action.type !== 'click' || clicks) throw Error('The simulated display accepts one click');
      await controller.act(action, context);
      process.send({ event: 'input', targetHit: hit });
    },
    release: controller.release,
    async verify() {
      return { passed: clicks === 1 && hit, summary: 'Checked the selected color.', checks: [{ name: 'target', passed: hit }] };
    },
  };
}

async function open({ directory, socket, selection }) {
  const gate = new EventEmitter();
  const display = simulatedDisplay();
  let released = false, privateMode = false, receipt;
  const decide = await createVisualDecision({
    ...selection,
    onRequest(record) {
      if (record.event !== 'request_completed') return;
      receipt = { model: record.provider + '/' + record.model, images: record.payloadImages, stopReason: record.stopReason,
        inputTokens: record.inputTokens, outputTokens: record.outputTokens };
    },
  });
  const driver = {
    ...display,
    guard: () => ({ privacyRequired: privateMode }),
    async capture({ signal }) {
      if (!released) await once(gate, 'public', { signal });
      signal.throwIfAborted();
      return display.capture();
    },
  };
  const runtime = await openDesktopRuntime({
    directory: join(directory, 'state'), driver, maxSteps: 2, verify: display.verify,
    async decide(context) {
      receipt = undefined;
      const proposal = await decide(context);
      process.send({ event: 'frame', receipt: { ...receipt, tool: 'computer_action', action: proposal.action.type } });
      return proposal;
    },
  });
  let server;
  try {
    server = await startDesktopServer({ runtime, driver, rpcSocket: socket, operatorKey: randomBytes(32).toString('hex') });
  } catch (error) { await runtime.close(); throw error; }
  return {
    release() { released = true; gate.emit('public'); },
    private() { privateMode = true; },
    async close() { try { await runtime.close(); } finally { await server.close(); } },
  };
}

if (process.send) {
  process.umask(0o077);
  let worker, pending = Promise.resolve();
  const stop = async () => {
    try { await worker?.close(); } finally { if (process.connected) process.disconnect(); }
  };
  process.on('disconnect', () => { void worker?.close().catch(() => { process.exitCode = 1; }); });
  process.on('message', message => {
    pending = pending.then(async () => {
      if (message.type === 'open' && !worker) worker = await open(message);
      else if (message.type === 'release') worker.release();
      else if (message.type === 'private') worker.private();
      else if (message.type === 'close') return stop();
      else throw Error('Invalid fixture message');
      process.send({ event: 'ready' });
    }).catch(async () => { process.exitCode = 1; await stop().catch(() => {}); });
  });
}
