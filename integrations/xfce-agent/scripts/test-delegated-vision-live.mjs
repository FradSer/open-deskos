#!/usr/bin/env node
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runDesktopDelegation } from '../../personal-agent/scripts/test-desktop-delegation-live.mjs';
import { toolAnalysisDeadlineMs } from '../../personal-agent/src/alma/tool-analysis.mjs';
import { createDesktopAgentClient } from '../../personal-agent/src/desktop-agent/client.mjs';
import { createDesktopCoordinatorModel } from '../src/model.mjs';

async function startFixture(config, visual) {
  const child = fork(new URL('./lib/simulated-desktop-worker.mjs', import.meta.url), [], {
    execArgv: [], env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = once(child, 'exit');
  const closed = new AbortController();
  child.once('exit', () => closed.abort());
  child.on('message', message => {
    if (message.event === 'frame') visual.push(message.receipt);
    if (message.event === 'input') visual.at(-1).targetHit = message.targetHit;
    if (message.event === 'ready') child.emit('ack');
  });
  async function command(message) {
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(15000)]);
    const ready = once(child, 'ack', { signal });
    child.send(message);
    await ready;
  }
  async function close() {
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    try {
      if (child.connected) child.send({ type: 'close' });
      const [code] = await exited;
      if (code !== 0) throw Error('The simulated worker stopped unexpectedly');
    } finally { clearTimeout(timer); }
  }
  try { await command({ type: 'open', ...config }); }
  catch (error) { await close(); throw error; }
  return { close, release: () => command({ type: 'release' }), private: () => command({ type: 'private' }) };
}

// Each phase waits for its provider to finish. The worker cannot capture its
// first frame until the parent receives the coordinator's admission receipt.
export async function runDelegatedVision({ directory, lifecycle = false, onReceipt, modelsFile, providerId, modelId, thinkingLevel }) {
  const phaseTimeoutMs = toolAnalysisDeadlineMs(process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS) + 120_000;
  const selection = { modelsFile, providerId, modelId, thinkingLevel };
  const coordinator = await createDesktopCoordinatorModel(selection);
  const local = await mkdtemp(join(await realpath(directory), 'vision-'));
  const socket = join(local, 'agent.sock');
  const client = createDesktopAgentClient({ socketPath: socket });
  const visual = [], delegations = [];
  const start = () => startFixture({ directory: local, socket, selection }, visual);
  let worker, stage = 'worker';
  async function delegate(phase, request) {
    stage = phase;
    const report = await runDesktopDelegation({ socket, directory: local, request, phase, coordinator,
      signal: AbortSignal.timeout(phaseTimeoutMs) });
    const { result, admissionOnly, reportedOnly } = report.receipt;
    if (reportedOnly !== true || admissionOnly !== ['start', 'resume'].includes(phase)
      || (request.taskId && result.taskId !== request.taskId) || (request.requestId && result.requestId !== request.requestId)) {
      throw Error('Unexpected delegated receipt');
    }
    const record = { phase, model: report.coordinator.model, status: result.status,
      tools: [...report.modelFacingTools, ...report.coordinator.callable], executions: report.nestedExecutions,
      analysisTimeoutMs: report.coordinator.analysisTimeoutMs, phaseTimeoutMs, requests: report.coordinator.requests };
    delegations.push(record);
    onReceipt?.(record);
    return result;
  }
  async function settled(taskId) {
    const signal = AbortSignal.timeout(125000);
    for (;;) {
      const state = await client.request('status', { taskId }, signal);
      if (!['running', 'pausing'].includes(state.status)) return state.status;
      await delay(80, undefined, { signal });
    }
  }
  try {
    worker = await start();
    const request = { requestId: randomUUID(), desktopId: 'anonymous-chrome',
      goal: 'Click the center of the blue rectangle once only, then verify that it is green. If it is already green, the task is complete.' };
    const { taskId } = await delegate('start', request);
    if (lifecycle) {
      stage = 'restart';
      await worker.close();
      worker = await start();
      const state = await delegate('status', { taskId });
      if (state.status !== 'interrupted' || state.mutationOutcome !== 'none') throw Error('The worker did not interrupt before input');
      await delegate('resume', { taskId, expectedRevision: state.revision });
    }
    stage = 'visual';
    await worker.release();
    if (await settled(taskId) !== 'completed') throw Error('The simulated display did not verify the action');
    const result = await delegate('result', { taskId });
    if (result.status !== 'completed' || result.verification?.passed !== true || result.evidenceRefs?.length !== 2) {
      throw Error('The service did not verify the two frames');
    }
    if (lifecycle) {
      stage = 'private';
      await worker.private();
      const waiting = await client.request('submit', { ...request, requestId: randomUUID() });
      if (await settled(waiting.taskId) !== 'waiting_for_user') throw Error('The service did not stop public input');
      const cancelled = await delegate('cancel', { taskId: waiting.taskId });
      if (cancelled.status !== 'cancelled' || cancelled.mutationOutcome !== 'none') throw Error('Cancellation was not established');
    }
    stage = 'verification';
    await worker.close();
    worker = undefined;
    if (visual.length !== 2 || visual[0].action !== 'click' || !visual[0].targetHit || visual[1].action !== 'done'
      || visual.some(item => item.images !== 1 || item.stopReason !== 'toolUse')) throw Error('Invalid visual receipt');
    return { separateProcess: true, simulatedInput: true, verified: true, delegations, visual,
      requests: visual.length + delegations.reduce((count, item) => count + item.requests.length, 0) };
  } catch (error) {
    const diagnostic = { failedAt: stage, completed: delegations.map(item => item.phase), actions: visual.map(item => item.action),
      targetHit: visual[0]?.targetHit };
    throw Object.assign(Error('Delegated vision check failed', { cause: error }), { diagnostic });
  } finally {
    client.close();
    try { await worker?.close(); } finally { await rm(local, { recursive: true, force: true }); }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      live: { type: 'boolean' }, lifecycle: { type: 'boolean' }, directory: { type: 'string' }, 'models-file': { type: 'string' },
      'provider-id': { type: 'string' }, 'model-id': { type: 'string' }, 'thinking-level': { type: 'string' },
    } });
    if (!values.live || !values.directory || !values['models-file']) throw Error('Missing live configuration');
    process.umask(0o077);
    const result = await runDelegatedVision({ directory: values.directory, lifecycle: values.lifecycle,
      modelsFile: resolve(values['models-file']), providerId: values['provider-id'], modelId: values['model-id'],
      thinkingLevel: values['thinking-level'] });
    console.log(JSON.stringify(result));
  } catch (error) {
    process.stderr.write(JSON.stringify(error.diagnostic ?? { failedAt: 'configuration' }) + '\n');
    process.exitCode = 1;
  }
}
