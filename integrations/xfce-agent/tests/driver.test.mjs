import assert from 'node:assert/strict';
import { test } from 'node:test';
import net from 'node:net';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FIXTURE_GOAL, validateFixtureSubmission, validateFixtureRun, verifyFixture, createQmpDesktopDriver } from '../src/driver.mjs';
import { RELEASED_KEYS } from '../src/qmp.mjs';
import { qmpPeer } from './qmp-peer.mjs';

test('queued input and release wait for held input, and a cancelled successor sends nothing', async t => {
  const down = Promise.withResolvers();
  const peer = await qmpPeer(t, (cmd, reply) => {
    if (cmd.arguments.events?.some(event => event.data.down)) down.resolve(cmd);
    else reply(cmd);
  });
  const driver = await createQmpDesktopDriver({ qmpSocket: peer.socketPath, fixtureEndpoint: 'http://127.0.0.1:1', captureDirectory: join(peer.directory, 'capture') });
  const first = driver.act({ type: 'key', key: 'Enter' });
  const held = await down.promise;
  const before = peer.commands.length;
  const controller = new AbortController();
  const second = driver.act({ type: 'key', key: 'Escape' }, { signal: controller.signal });
  const released = driver.release();
  const settled = Promise.allSettled([first, second, released]);
  controller.abort();
  await new Promise(resolve => setTimeout(resolve, 20));
  const sentBeforeAck = peer.commands.length - before;
  peer.reply(held);
  const [a, b, c] = await settled;
  await driver.close();
  assert.equal(sentBeforeAck, 0);
  assert.equal(a.status, 'fulfilled');
  assert.equal(b.reason?.name, 'AbortError');
  assert.equal(c.status, 'fulfilled');
  const presses = peer.commands.flatMap(cmd => cmd.arguments.events).filter(event => event.data.down);
  assert.deepEqual(presses.map(event => event.data.key.data), ['ret']);
});

test('a screen pump permits only one capture and drops a frame returned during close', async t => {
  const started = Promise.withResolvers();
  const peer = await qmpPeer(t, (cmd, reply) => {
    if (cmd.execute !== 'screendump') return reply(cmd);
    writeFileSync(cmd.arguments.filename, Buffer.concat([Buffer.from('P6\n2 2\n255\n'), Buffer.alloc(12)]));
    if (peer.commands.filter(entry => entry.execute === 'screendump').length > 1) reply(cmd);
    else started.resolve(cmd);
  });
  const driver = await createQmpDesktopDriver({ qmpSocket: peer.socketPath, fixtureEndpoint: 'http://127.0.0.1:1',
    captureDirectory: join(peer.directory, 'capture'), width: 2, height: 2 });
  const first = driver.capture();
  const pending = await started.promise;
  const second = await Promise.allSettled([driver.capture()]);
  const closing = driver.close();
  peer.reply(pending);
  const [late, close] = await Promise.allSettled([first, closing]);
  assert.equal(second[0].status, 'rejected');
  assert.equal(late.status, 'rejected');
  assert.equal(close.status, 'fulfilled');
  assert.equal(peer.commands.filter(cmd => cmd.execute === 'screendump').length, 1);
});

test('closing a driver with a held modifier stops the sequence and still releases the modifier', async t => {
  const started = Promise.withResolvers();
  let hold = true;
  const peer = await qmpPeer(t, (cmd, reply) => {
    if (hold && cmd.arguments.events?.some(event => event.data.down)) {
      hold = false;
      started.resolve(cmd);
    } else reply(cmd);
  });
  const driver = await createQmpDesktopDriver({ qmpSocket: peer.socketPath, fixtureEndpoint: 'http://127.0.0.1:1', captureDirectory: join(peer.directory, 'capture') });
  const typed = driver.act({ type: 'type', text: 'AB' });
  const first = await started.promise;
  const closing = driver.close();
  peer.reply(first);
  await assert.rejects(typed);
  await closing;
  const events = peer.commands.slice(peer.commands.indexOf(first)).flatMap(cmd => cmd.arguments.events);
  assert.deepEqual(events.filter(event => event.data.down).map(event => event.data.key.data), ['shift']);
  assert.ok(events.some(event => !event.data.down && event.data.key?.data === 'shift'));
});

function fixture() {
  const runId = randomUUID();
  const task = { goal: FIXTURE_GOAL, constraints: ['fixtureRunId=' + runId] };
  const state = { runId, privacyRequired: false, view: 'home', currency: 'USD', cart: [], events: [] };
  return { task, state };
}
test('Given a fixed task When admitted Then only a fresh named fixture run is accepted', () => {
  const { task, state } = fixture();
  validateFixtureSubmission(task, state);
  validateFixtureRun(task, state);
  assert.throws(() => validateFixtureSubmission({ ...task, constraints: { 0: task.constraints[0], length: 1 } }, state));
  assert.throws(() => validateFixtureRun({ ...task, constraints: [] }, { ...state, runId: undefined }), /run changed/);
  const malformed = '-'.repeat(36);
  assert.throws(() => validateFixtureRun({ ...task, constraints: ['fixtureRunId=' + malformed] }, { ...state, runId: malformed }), /run changed/);
  assert.throws(() => validateFixtureRun(task, { ...state, runId: randomUUID() }), /run changed/);
  for (const altered of [{ ...task, goal: 'Book a flight' }, { ...task, constraints: [] }, { ...task, constraints: ['fixtureRunId=' + randomUUID()] }]) assert.throws(() => validateFixtureSubmission(altered, state));
  assert.throws(() => validateFixtureSubmission(task, { ...state, events: [{ type: 'search' }] }));
});
test('Given an existing matching cart When independently verified Then another task or run cannot claim success', () => {
  const { task, state } = fixture();
  Object.assign(state, { view: 'cart', cart: [{ length: '1m', connector: 'USB-C to USB-C', price: 11.99, quantity: 1 }], events: ['search', 'open_product', 'add_to_cart', 'open_cart'].map(type => ({ type })) });
  assert.equal(verifyFixture(state, task).passed, true);
  assert.equal(verifyFixture({ ...state, runId: undefined }, { ...task, constraints: [] }).passed, false);
  assert.equal(verifyFixture(state, { ...task, constraints: ['fixtureRunId=' + randomUUID()] }).passed, false);
  assert.equal(verifyFixture({ ...state, events: [] }, task).passed, false);
  assert.equal(verifyFixture({ ...state, events: [...state.events, { type: 'add_to_cart' }] }, task).passed, false);
});
test('Given QMP RESET When the VM generation changes Then no old action or capture can run', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'odk-qmp-'));
  const socketPath = join(directory, 'q.sock');
  const sent = []; let peer;
  const server = net.createServer(socket => {
    peer = socket; socket.write(JSON.stringify({ QMP: {} }) + '\r\n');
    let buffered = '';
    socket.on('data', bytes => {
      buffered += bytes;
      let end;
      while ((end = buffered.indexOf('\n')) >= 0) {
        const command = JSON.parse(buffered.slice(0, end)); buffered = buffered.slice(end + 1); sent.push(command);
        socket.write(JSON.stringify({ return: command.execute === 'query-qmp-schema' ? [{ name: 'QKeyCode', members: RELEASED_KEYS.map(name => ({ name })) }] : {}, id: command.id }) + '\r\n');
      }
    });
  });
  server.listen(socketPath); await once(server, 'listening');
  t.after(async () => { peer?.destroy(); await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
  const driver = await createQmpDesktopDriver({ qmpSocket: socketPath, fixtureEndpoint: 'http://127.0.0.1:1', captureDirectory: join(directory, 'capture') });
  const releaseCommands = sent.filter(command => command.execute === 'input-send-event');
  assert.ok(releaseCommands.every(command => command.arguments.events.length <= 16));
  const recovered = releaseCommands.flatMap(command => command.arguments.events);
  assert.ok(RELEASED_KEYS.includes('semicolon'));
  assert.ok(RELEASED_KEYS.every(key => recovered.some(event => event.data.key?.data === key)));
  const invalidated = new Promise(resolve => driver.onInvalidation(resolve));
  peer.write(JSON.stringify({ event: 'RESET' }) + '\r\n');
  await invalidated;
  const count = sent.length;
  await assert.rejects(driver.act({ type: 'click', x: 5, y: 5 }), /generation/);
  await assert.rejects(driver.capture(), /generation/);
  assert.equal(sent.length, count);
  await driver.close();
});
