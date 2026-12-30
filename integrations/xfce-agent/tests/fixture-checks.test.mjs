import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as checks from '../scripts/lib/fixture-checks.mjs';

async function workspace(t) {
  const directory = await mkdtemp(join(tmpdir(), 'odk-fixture-check-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('operator traffic follows the bound worker port and rejects a mismatched listener', () => {
  const port = (reported, requested = 0) => checks.operatorPort(JSON.stringify({ ready: true, operatorPort: reported }), requested);
  assert.equal(port(14534), 14534);
  assert.equal(port(12233, 12233), 12233);
  assert.throws(() => port(14534, 12233));
  for (const value of [0, -1, 65536, 1.1, null, '14534']) assert.throws(() => port(value));
  assert.throws(() => checks.operatorPort('{"ready":false,"operatorPort":14534}', 0));
  assert.throws(() => checks.operatorPort('invalid-private-value', 0), error => !error.message.includes('private-value'));
});

test('large evidence files cannot hide a private marker across a read boundary', async t => {
  const root = await workspace(t);
  await mkdir(join(root, 'worker'));
  const path = join(root, 'worker', 'fixture.log');
  const secret = 'aabbccddeeff';
  await writeFile(path, Buffer.alloc(12 * 1024 * 1024 - 4));
  await appendFile(path, secret.slice(0, 4));
  const inputs = ['12345678', secret];
  await checks.noCanary(root, inputs);
  await appendFile(path, secret.slice(4));
  await assert.rejects(checks.noCanary(root, inputs), error => error.message === 'Private test input persisted');
});

test('the standalone fixture report records the platform without inferring specific hardware', async t => {
  const root = await workspace(t);
  const config = join(root, 'worker.json');
  await writeFile(config, JSON.stringify({ rpcSocket: join(root, 'fixture.sock'), fixtureEndpoint: 'http://127.0.0.1:1' }), { mode: 0o600 });
  const script = fileURLToPath(new URL('../scripts/test-anonymous-loop-live.mjs', import.meta.url));
  const child = spawnSync(process.execPath, [script, '--config', config, '--directory', root, '--synthetic-worker'], { timeout: 10000 });
  assert.equal(child.status, 1);
  const report = JSON.parse(await readFile(join(root, 'report.json'), 'utf8'));
  assert.doesNotMatch(report.scope, /CM5/);
  assert.match(report.scope, /synthetic/i);
  assert.equal(report.platform, process.platform);
  assert.equal(report.arch, process.arch);
});

test('interruption needs a pending dispatch for the active task, epoch and frame', () => {
  const task = { taskId: 'task', epoch: 7 };
  const start = { ...task, frameId: 'frame', event: 'request_started' };
  const sent = { ...start, event: 'request_dispatched', payloadImages: 1 };
  assert.ok(checks.pendingDecision([start, sent], task, false));
  assert.ok(checks.pendingDecision([{ ...start, event: 'synthetic_step', synthetic: true, observedFrames: 1 }], task, true));
  for (const rows of [[], [start], [sent], [start, sent, { ...sent, event: 'request_completed' }],
    [start, sent, { ...sent, event: 'request_interrupted' }], [start, { ...sent, frameId: 'old' }],
    [start, { ...sent, payloadImages: 0 }], [start, { ...sent, taskId: 'old' }],
    [start, { ...sent, epoch: 5 }], [start, sent, { ...start, frameId: 'new' }]]) {
    assert.equal(checks.pendingDecision(rows, task, false), false);
  }
});

test('a failed stop and an unexpected worker exit cannot certify a fixture case', () => {
  const clean = { code: 0, signal: null };
  const crash = { code: null, signal: 'SIGKILL' };
  checks.verifyExit(clean, 'SIGTERM');
  checks.verifyExit(crash, 'SIGKILL');
  assert.throws(() => checks.verifyExit(clean, 'SIGKILL'));
  assert.throws(() => checks.verifyExit(crash, 'SIGTERM'));
  assert.throws(() => checks.verifyExit({ ...clean, code: 1 }, 'SIGTERM'));
});

test('cancellation requires a known input outcome and a stable fixture, task and evidence', () => {
  const before = { task: { status: 'cancelled', mutationOutcome: 'none' }, fixture: { view: 'home' }, evidence: ['a'], requests: 2 };
  checks.verifyCancellation(before, structuredClone(before));
  const unknown = { ...before, task: { ...before.task, mutationOutcome: 'unknown' } };
  assert.throws(() => checks.verifyCancellation(unknown, unknown));
  for (const update of [{ fixture: { view: 'cart' } }, { evidence: ['b'] }, { requests: 4 }, { task: { status: 'running' } }]) {
    assert.throws(() => checks.verifyCancellation(before, { ...before, ...update }));
  }
});

test('a live coordinator requires an explicit choice and the configured visual worker', async t => {
  const root = await workspace(t);
  const script = fileURLToPath(new URL('../scripts/test-anonymous-loop-live.mjs', import.meta.url));
  const config = join(root, 'worker.json');
  const run = (...flags) => spawnSync(process.execPath, [script, '--config', config, '--directory', root, ...flags],
    { timeout: 10000, encoding: 'utf8' });
  const mixed = run('--synthetic-worker', '--live-coordinator');
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /live coordinator requires a visual worker/i);
  const modelsFile = join(root, 'models.json');
  const fixture = { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-value',
    models: [{ id: 'pixels', api: 'openai-completions', input: ['text', 'image'] }] };
  await writeFile(modelsFile, JSON.stringify({ providers: { fixture } }), { mode: 0o600 });
  await writeFile(config, JSON.stringify({
    rpcSocket: join(root, 'agent.sock'), stateDirectory: root, qmpSocket: join(root, 'qmp.sock'), vncSocket: join(root, 'vnc.sock'),
    fixtureEndpoint: 'http://127.0.0.1:1', operatorPort: 0, assetsDirectory: root, modelsFile,
    providerId: 'fixture', modelId: 'pixels',
  }), { mode: 0o600 });
  const stopped = run('--live-coordinator');
  assert.equal(stopped.status, 1);
  const report = JSON.parse(await readFile(join(root, 'report.json'), 'utf8'));
  assert.match(report.scope, /visual model and live Pi Durable coordinator/);
  assert.doesNotMatch(JSON.stringify(report), /fixture-value/);
  assert.deepEqual(report.cases, []);
});
