import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { createDesktopCoordinatorModel, createVisualDecision } from '../src/model.mjs';
import { openDesktopRuntime } from '../src/runtime.mjs';
import { openDesktopStore } from '../src/store.mjs';
import { createQmpDesktopDriver, FIXTURE_GOAL } from '../src/driver.mjs';
import { qmpPeer } from './qmp-peer.mjs';

async function offlineWorker(t, responseFor, { catalog, settings, selection } = {}) {
  const requests = [], records = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    const calls = responseFor(requests.length, requests.at(-1), response);
    if (calls === undefined) return;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (delta, finish_reason) => response.write('data: ' + JSON.stringify({
      id: 'synthetic', object: 'chat.completion.chunk', created: 0, model: requests.at(-1).model,
      usage: finish_reason ? { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } : undefined,
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n');
    const tool_calls = calls.map((args, index) => ({
      index, id: 'action_' + index, type: 'function', function: { name: 'computer_action', arguments: JSON.stringify(args) },
    }));
    emit({ role: 'assistant', ...(calls.length ? { tool_calls } : { content: 'No action.' }) }, null);
    emit({}, calls.length ? 'tool_calls' : 'stop');
    response.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const directory = await mkdtemp(join(tmpdir(), 'odk-vision-durable-'));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const modelsFile = join(directory, 'models.json');
  const provider = {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'synthetic-test-key',
    models: [{ id: 'pixels', api: 'openai-completions', input: ['text', 'image'], reasoning: true, contextWindow: 128000, maxTokens: 16384, compat: { supportsReasoningEffort: true } }],
  };
  const config = JSON.stringify({ providers: catalog?.(provider, provider.models[0]) ?? { fixture: provider } });
  await writeFile(modelsFile, config, { mode: 0o600 });
  if (settings) await writeFile(join(directory, 'settings.json'), JSON.stringify(settings), { mode: 0o600 });
  const decide = await createVisualDecision({ modelsFile, ...selection, onRequest: record => records.push(record) });
  const send = (id, signal, epoch = 1) => decide({
    task: { taskId: 'fixture', goal: 'Inspect the cart.' },
    frame: { id, epoch, width: 1, height: 1, png: Buffer.from('test-pixels-' + id) },
    history: [], signal,
  });
  return { requests, records, send, decide, modelsFile, config };
}

const propose = () => ({ intent: 'Inspect cart', action: { type: 'done' } });

function frameInput(request) {
  const user = request.messages.find(message => message.role === 'user');
  return JSON.parse(user.content.find(part => part.type === 'text').text);
}

test('the visual tool receives the public goal without a fixture procedure or a prescribed next step', async t => {
  const task = { taskId: 'task', goal: 'Read the visible heading.', constraints: ['Stay on the current page.'] };
  const { decide, requests } = await offlineWorker(t, () => [{ intent: 'Read', action: { type: 'done' } }]);
  await decide({ task, frame: { id: 'a', epoch: 1, width: 1, height: 1, png: Buffer.from('public') }, history: [] });
  assert.equal(requests.length, 1);
  const input = frameInput(requests[0]);
  assert.equal(input.goal, task.goal);
  assert.deepEqual(input.constraints, task.constraints);
  assert.equal(requests[0].temperature, undefined);
  const prompt = JSON.stringify({ messages: requests[0].messages, tools: requests[0].tools });
  assert.doesNotMatch(prompt, /\b(cart|cable|price|product|connector|quantity|USD|fixture)\b|click a field once|then type/i);
  assert.match(prompt, /private/i);
  assert.match(prompt, /untrusted/i);
  assert.match(prompt, /checkout/i);
});

test('one image point binds to the correct axes and cannot wrap or clip an invalid coordinate', async t => {
  const points = [[461, 125], [0, 0], [1000, 1000], [1001, 0], [0, 1001], [-1, 1], [0, 0.5], [4], [0, 1, 2], [[1], [2]], ['3', 1]];
  const { decide, requests } = await offlineWorker(t, n => [{
    intent: 'Inspect', action: { type: 'click', point: points[n - 1] },
  }]);
  const proposeAt = n => decide({
    task: { taskId: 'task', goal: 'Read the visible heading.' },
    frame: { id: String(n), epoch: 1, width: 1280, height: 800, png: Buffer.from('public') },
    history: [],
  });
  assert.deepEqual((await proposeAt(0)).action, { type: 'click', x: 590, y: 100 });
  assert.deepEqual((await proposeAt(1)).action, { type: 'click', x: 0, y: 0 });
  assert.deepEqual((await proposeAt(2)).action, { type: 'click', x: 1279, y: 799 });
  for (let n = 3; n < points.length; n++) await assert.rejects(proposeAt(n), /one desktop action/, JSON.stringify(points[n]));
  assert.equal(requests.length, points.length);
});

test('a click keeps the submitted frame ID and dimensions if the caller reuses the frame', async t => {
  const frame = { id: 'first', epoch: 1, width: 1280, height: 800, png: Buffer.from('public') };
  const { decide } = await offlineWorker(t, () => {
    Object.assign(frame, { id: 'second', width: 640, height: 480 });
    return [{ intent: 'Inspect', action: { type: 'click', point: [1000, 1000] } }];
  });
  const decision = await decide({ task: { taskId: 'task', goal: 'Read the heading.' }, frame, history: [] });
  assert.equal(decision.frameId, 'first');
  assert.deepEqual(decision.action, { type: 'click', x: 1279, y: 799 });
});

test('repeated clicks leave the next decision to the model with only public action summaries', async t => {
  const actions = [
    { type: 'type', text: 'sample' }, { type: 'click', x: 2, y: 2 }, { type: 'click', x: 3, y: 2 },
    { type: 'click', x: 2, y: 2 }, { type: 'key', key: 'Tab' }, { type: 'scroll', dy: -240 }, { type: 'done' },
  ];
  const { decide, requests } = await offlineWorker(t, n => [{
    intent: 'Inspect the current view', action: actions[n - 1].type === 'click'
      ? { type: 'click', point: [actions[n - 1].x === 3 ? 1000 : 667, 667] } : actions[n - 1],
  }]);
  const directory = await mkdtemp(join(tmpdir(), 'odk-vision-input-'));
  const dispatched = [], terminal = Promise.withResolvers();
  const runtime = await openDesktopRuntime({
    directory, decide, maxSteps: actions.length,
    driver: {
      capture: async () => ({ width: 4, height: 4, png: Buffer.from('public-' + requests.length) }),
      act: async action => { dispatched.push(action); },
      release: async () => {},
    },
    verify: async () => ({ passed: true, summary: 'Checked.', checks: [] }),
    onUpdate(task) {
      if (['failed', 'needs_review', 'completed'].includes(task.status)) terminal.resolve(task.status);
    },
  });
  t.after(async () => { await runtime.close(); await rm(directory, { recursive: true, force: true }); });
  await runtime.submit({ requestId: randomUUID(), goal: 'Review the visible entries.', desktopId: 'anonymous-chrome' });
  assert.equal(await terminal.promise, 'completed');
  assert.equal(requests.length, actions.length);
  assert.deepEqual(dispatched, actions.slice(0, -1));
  const receipts = frameInput(requests.at(-1)).previousActions;
  assert.equal(receipts.length, requests.length - 1);
  for (const request of requests) assert.doesNotMatch(JSON.stringify(request), /frameId/);
  assert.deepEqual(receipts.slice(0, 4).map(item => item.summary), ['typed 6 chars', 'clicked screenshot pixel (2,2)', 'clicked screenshot pixel (3,2)', 'clicked screenshot pixel (2,2)']);
  assert.match(receipts[4].summary, /pressed Tab/);
  assert.equal(receipts[5].summary, 'scrolled up ×2');
  assert.doesNotMatch(JSON.stringify(requests.slice(1)), /sample|Inspect the next observation/);
});

test('incomplete and mixed actions cannot become a decision or start a second generation', async t => {
  const invalid = [
    { type: 'click', x: { x: 0, y: 0 } }, { type: 'click', point: [0, 0], text: 'extra' },
    { type: 'click', x: 0 }, { type: 'click', x: 1, y: 0 }, { type: 'click', x: 0, y: 0, text: 'extra' },
    { type: 'key', key: 'Control+Alt+t' },
    { type: 'type' }, { type: 'scroll', dy: '120' }, { type: 'scroll', dy: 0 }, { type: 'wait', ms: 3001 }, { type: 'done', x: 0 },
  ];
  const { send, requests } = await offlineWorker(t, n => [{ ...propose(), action: invalid[n - 1] }]);
  for (let n = 1; n <= invalid.length; n++) {
    await assert.rejects(send(String(n)), /one desktop action/);
    assert.equal(requests.length, n);
  }
});

test('each frame gets a fresh in-memory Durable harness and only the current screenshot', async t => {
  const opened = t.mock.method(Harness, 'open');
  const closed = t.mock.method(MemoryStorage.prototype, 'close');
  const { send, requests, records } = await offlineWorker(t, () => [propose()]);
  for (const id of ['1', '2']) {
    assert.deepEqual(await send(id), { ...propose(), frameId: id });
    assert.equal(requests.length, Number(id));
    const request = requests.at(-1);
    assert.deepEqual(request.tools.map(tool => tool.function.name), ['computer_action']);
    assert.equal(request.tool_choice, undefined);
    assert.equal(request.tools[0].function.parameters.properties.frameId, undefined);
    assert.equal(request.max_tokens ?? request.max_completion_tokens, 16384);
    const images = request.messages.flatMap(message => message.content).filter(part => part.type === 'image_url');
    assert.equal(images.length, 1);
    assert.equal(images[0].image_url.url, 'data:image/png;base64,' + Buffer.from('test-pixels-' + id).toString('base64'));
    assert.equal(closed.mock.callCount(), Number(id));
  }
  const stores = opened.mock.calls.map(call => call.arguments[0]);
  assert.equal(new Set(stores).size, 2);
  assert.ok(stores.every(store => store instanceof MemoryStorage));
  assert.doesNotMatch(JSON.stringify(records), /synthetic-test-key|test-pixels|data:image|Inspect the cart/);
});

test('a private takeover closes the in-flight Durable harness and refuses a later frame in that epoch', { timeout: 5000 }, async t => {
  const closed = t.mock.method(MemoryStorage.prototype, 'close');
  const started = Promise.withResolvers();
  const { send, requests, records } = await offlineWorker(t, () => { started.resolve(); });
  const controller = new AbortController();
  const pending = send('held', controller.signal);
  await started.promise;
  controller.abort();
  await assert.rejects(pending);
  await assert.rejects(send('other', controller.signal));
  assert.equal(requests.length, 1);
  assert.equal(records.filter(record => record.event === 'request_started').length, 1);
  assert.equal(closed.mock.callCount(), 1);
});

test('a stale, malformed, missing or duplicate action never produces a worker decision or a retry', async t => {
  const invalid = [[{ ...propose(), frameId: 'previous' }], [{ ...propose(), action: { type: 'unsupported' } }], [], [propose(), propose()]];
  const { send, requests } = await offlineWorker(t, n => invalid[n - 1] ?? []);
  for (let i = 1; i <= invalid.length; i++) {
    await assert.rejects(send(String(i)), /one desktop action/);
    assert.equal(requests.length, i);
  }
});

test('a redirect cannot forward a frame or its credentials to a second endpoint', async t => {
  const { send, requests, records } = await offlineWorker(t, (_n, _request, response) => {
    response.writeHead(307, { Location: '/another-endpoint' });
    response.end();
  });
  await assert.rejects(send('frame'), /Visual provider/);
  assert.equal(requests.length, 1);
  assert.equal(records.filter(record => record.event === 'request_dispatched').length, 1);
  assert.doesNotMatch(JSON.stringify(records), /synthetic-test-key|test-pixels|data:image/);
});

test('the same frame cannot open two model requests for one task and epoch', async t => {
  const { send, requests } = await offlineWorker(t, () => [propose()]);
  const attempts = await Promise.allSettled([send('first'), send('first')]);
  assert.deepEqual(attempts.map(attempt => attempt.status), ['fulfilled', 'rejected']);
  assert.equal(requests.length, 1);
});

test('Alma admits one visual generation per task before opening a Durable harness', async t => {
  const opened = t.mock.method(Harness, 'open');
  const { send, requests } = await offlineWorker(t, () => [propose()]);
  const attempts = await Promise.allSettled([send('first'), send('second')]);
  assert.deepEqual(attempts.map(attempt => attempt.status), ['fulfilled', 'rejected']);
  assert.equal(opened.mock.callCount(), 1);
  assert.equal(requests.length, 1);
  assert.equal((await send('second')).frameId, 'second');
  assert.equal(requests.length, 2);
});

test('Alma refuses unowned frames before a screenshot can enter Durable', async t => {
  const opened = t.mock.method(Harness, 'open');
  const { decide, requests } = await offlineWorker(t, () => [propose()]);
  const task = { taskId: 'fixture', epoch: 1, goal: 'Inspect the cart.' };
  const frame = { id: 'first', epoch: 1, width: 1, height: 1, png: Buffer.from('synthetic') };
  for (const [taskId, id] of [[undefined, 'first'], ['fixture', undefined], ['fixture', '']]) {
    await assert.rejects(decide({ task: { ...task, taskId }, frame: { ...frame, id }, history: [] }));
  }
  assert.equal(opened.mock.callCount(), 0);
  assert.equal(requests.length, 0);
});

test('Alma refuses a revoked or superseded visual epoch even with a new signal', async t => {
  const { send, requests } = await offlineWorker(t, () => [propose()]);
  const original = new AbortController(), resumed = new AbortController();
  await send('first', original.signal);
  original.abort();
  await assert.rejects(send('late', resumed.signal));
  assert.equal((await send('current', resumed.signal, 3)).frameId, 'current');
  await assert.rejects(send('older', resumed.signal, 2));
  assert.equal(requests.length, 2);
});

test('Alma retains cancellation when the task supplies its signal after the initial frame', async t => {
  const { send, requests } = await offlineWorker(t, () => [propose()]);
  const controller = new AbortController();
  await send('first');
  await send('second', controller.signal);
  controller.abort();
  await assert.rejects(send('revoked', new AbortController().signal));
  assert.equal(requests.length, 2);
});

test('the host guards private input and checks completion after actual Durable proposals', { timeout: 5000 }, async t => {
  let privateRequired = false, actions = 0, releases = 0;
  const { decide, requests } = await offlineWorker(t, n => {
    if (n > 1) return [propose()];
    privateRequired = true;
    return [{ ...propose(), action: { type: 'click', point: [0, 0] } }];
  });
  const paused = Promise.withResolvers(), reviewed = Promise.withResolvers();
  const directory = await mkdtemp(join(tmpdir(), 'odk-vision-run-'));
  const runtime = await openDesktopRuntime({
    directory, decide,
    driver: {
      guard: async () => ({ privacyRequired: privateRequired }),
      capture: async () => ({ width: 1, height: 1, png: Buffer.from('public-frame-' + requests.length) }),
      act: async () => { actions++; },
      release: async () => { releases++; },
    },
    verify: async () => ({ passed: false, summary: 'Missing evidence.', checks: [] }),
    onUpdate(task) {
      if (task.status === 'waiting_for_user') paused.resolve();
      if (task.status === 'needs_review') reviewed.resolve();
    },
  });
  t.after(async () => { await runtime.close(); await rm(directory, { recursive: true, force: true }); });
  const { taskId } = await runtime.submit({ requestId: randomUUID(), goal: 'Inspect the fixture.', desktopId: 'anonymous-chrome' });
  await paused.promise;
  assert.equal(actions, 0);
  assert.equal(releases, 1);
  assert.equal(requests.length, 1);
  const ticket = await runtime.getPrivateTicket(taskId);
  privateRequired = false;
  await runtime.resume(taskId, { ...ticket, operator: true });
  await reviewed.promise;
  assert.equal(requests.length, 2);
  assert.equal(actions, 0);
  assert.ok(!JSON.stringify(requests).includes(ticket.interventionId));
  assert.ok(!JSON.stringify(requests[1]).includes(Buffer.from('public-frame-0').toString('base64')));
  const result = await runtime.result(taskId);
  assert.equal(result.verification.passed, false);
  assert.doesNotMatch(JSON.stringify(result), /data:image|Inspect cart|interventionId|synthetic-test-key/);
});

test('private mode at dispatch revokes a Durable proposal without a QMP click or an uncertain action', { timeout: 5000 }, async t => {
  const { decide, requests } = await offlineWorker(t, n => {
    return n === 1 ? [{ ...propose(), action: { type: 'click', point: [1000, 1000] } }] : [propose()];
  });
  const peer = await qmpPeer(t, (cmd, reply) => {
    if (cmd.execute === 'screendump') writeFileSync(cmd.arguments.filename, Buffer.concat([Buffer.from('P6\n2 2\n255\n'), Buffer.alloc(12)]));
    reply(cmd);
  });
  const state = { runId: randomUUID(), privacyRequired: false, view: 'home', cart: [], events: [] };
  const monitor = http.createServer((_request, response) => response.end(JSON.stringify(state)));
  monitor.listen(0, '127.0.0.1');
  await once(monitor, 'listening');
  t.after(() => { monitor.closeAllConnections(); monitor.close(); });
  const driver = await createQmpDesktopDriver({
    qmpSocket: peer.socketPath, captureDirectory: join(peer.directory, 'captures'), width: 2, height: 2,
    fixtureEndpoint: 'http://127.0.0.1:' + monitor.address().port,
  });
  const paused = Promise.withResolvers(), reviewed = Promise.withResolvers();
  const runtime = await openDesktopRuntime({
    directory: join(peer.directory, 'runtime'), decide, driver, verify: context => driver.verify(context),
    validateSubmission: task => driver.validateSubmission(task),
    async createStore(directory) {
      const store = await openDesktopStore(directory);
      return { ...store, async write(snapshot) {
        await store.write(snapshot);
        if (snapshot.tasks[0]?.journal?.status === 'dispatching') state.privacyRequired = true;
      } };
    },
    onUpdate(task) {
      if (task.status === 'waiting_for_user') paused.resolve(task);
      if (task.status === 'needs_review') reviewed.resolve(task);
    },
  });
  try {
    const { taskId } = await runtime.submit({ requestId: randomUUID(), desktopId: 'anonymous-chrome', goal: FIXTURE_GOAL,
      constraints: ['fixtureRunId=' + state.runId] });
    assert.equal((await paused.promise).mutationOutcome, 'none');
    assert.equal(requests.length, 1);
    assert.equal(frameInput(requests[0]).goal, FIXTURE_GOAL);
    assert.doesNotMatch(JSON.stringify(requests[0]), /fixtureRunId|privacyRequired|open_product|add_to_cart/);
    assert.equal(JSON.stringify(requests[0]).includes(state.runId), false);
    assert.ok(!peer.commands.some(cmd => cmd.arguments.events?.some(event => event.type === 'abs' || event.data.down)));
    state.privacyRequired = false;
    await runtime.resume(taskId, { operator: true, ...await runtime.getPrivateTicket(taskId) });
    assert.equal((await reviewed.promise).mutationOutcome, 'none');
    assert.equal(requests.length, 2);
    assert.equal(peer.commands.filter(cmd => cmd.execute === 'screendump').length, 2);
  } finally { await runtime.close(); await driver.close(); }
});

test('the only declared image chat model receives the frame without a forced reasoning effort', async t => {
  const { requests, records, send, modelsFile, config } = await offlineWorker(t, () => [propose()], {
    catalog: (provider, model) => ({ fixture: { ...provider, models: [
      { ...model, id: 'text-only', input: ['text'] }, { ...model, id: 'generator', type: 'image' },
      { ...model, id: 'unsupported', api: 'other' }, model,
    ] } }),
  });
  const decision = await send('frame', new AbortController().signal);
  const [observed] = requests;
  assert.equal(decision.action.type, 'done');
  assert.equal(observed.model, 'pixels');
  assert.equal(observed.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter(part => part.type === 'image_url').length, 1);
  assert.equal(observed.tools.length, 1);
  assert.equal(observed.reasoning_effort, undefined);
  assert.equal(records[0].provider, 'fixture');
  assert.equal(records[0].model, 'pixels');
  assert.equal(records.at(-1).payloadImages, 1);
  assert.equal(records.at(-1).inputTokens, 2);
  assert.equal(records.at(-1).outputTokens, 3);
  assert.equal(records.at(-1).upstreamModel, 'pixels');
  assert.equal(records.at(-1).costRatesConfigured, false);
  assert.equal(await readFile(modelsFile, 'utf8'), config);
  assert.ok(!JSON.stringify(records).includes('synthetic-test-key'));
});

test('the Pi model selection and its thinking map take precedence over global settings', async t => {
  const settings = { defaultProvider: 'saved', defaultModel: 'vision/local', defaultThinkingLevel: 'low',
    modelThinkingLevels: { 'saved/vision/local': 'high' } };
  const { requests, records, send, modelsFile } = await offlineWorker(t, () => [propose()], {
    settings, catalog: (provider, model) => ({
      fallback: provider,
      saved: { ...provider, api: 'openai-completions', compat: { supportsReasoningEffort: true },
        models: [{ id: 'vision/local', input: model.input, reasoning: true, maxTokens: 512,
          thinkingLevelMap: { high: 'balanced', off: 'disabled' },
          samplingParamsByThinkingLevel: { high: { model: 'vision/local', top_p: 0.9 } } }] },
    }),
  });
  await send('frame');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'vision/local');
  assert.equal(requests[0].reasoning_effort, 'balanced');
  assert.equal(requests[0].top_p, 0.9);
  assert.equal(requests[0].max_tokens ?? requests[0].max_completion_tokens, 512);
  assert.equal(records[0].provider, 'saved');
  assert.equal(await readFile(join(dirname(modelsFile), 'settings.json'), 'utf8'), JSON.stringify(settings));
});

for (const role of ['worker', 'coordinator']) {
  test(`the desktop ${role} rejects a model override before HTTP dispatch`, async t => {
    const { requests, records, send, modelsFile } = await offlineWorker(t, () => [propose()], {
      settings: { defaultProvider: 'fixture', defaultModel: 'group/lite', defaultThinkingLevel: 'low' },
      catalog: (provider, model) => ({ fixture: { ...provider, models: [model, {
        ...model, id: 'group/lite', samplingParamsByThinkingLevel: { low: { model: model.id } },
      }] } }),
    });
    if (role === 'worker') {
      await assert.rejects(send('frame'), /Visual provider request/);
      assert.ok(!records.some(record => record.event === 'request_dispatched'));
    } else {
      const { models, model, thinkingLevel } = await createDesktopCoordinatorModel({ modelsFile });
      const response = await models.streamSimple(model, {
        messages: [{ role: 'user', content: 'Inspect the desktop.', timestamp: 0 }],
      }, { reasoning: thinkingLevel, maxRetries: 0 }).result();
      assert.equal(response.stopReason, 'error');
    }
    assert.equal(requests.length, 0);
  });
}

test('an explicit visual pair overrides the default and Pi clamps the chosen thinking level', async t => {
  const { requests, records, send } = await offlineWorker(t, () => [propose()], {
    settings: { defaultProvider: 'other', defaultModel: 'pixels', defaultThinkingLevel: 'minimal' },
    selection: { providerId: 'operator', modelId: 'fixed-scope', thinkingLevel: 'max' },
    catalog: (provider, model) => ({
      other: provider,
      operator: { ...provider, models: [{ ...model, id: 'fixed-scope', thinkingLevelMap: { medium: null, high: null } }] },
    }),
  });
  await send('frame');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'fixed-scope');
  assert.equal(requests[0].reasoning_effort, 'low');
  assert.equal(records[0].provider, 'operator');
});

test('Pi honors a configured off mapping and never invents reasoning support', async t => {
  for (const reasoning of [false, true]) {
    const { requests, send } = await offlineWorker(t, () => [propose()], {
      settings: { defaultThinkingLevel: reasoning ? 'off' : 'high' },
      catalog: (provider, model) => ({ fixture: { ...provider, models: [{ ...model, reasoning, thinkingLevelMap: { off: 'disabled' } }] } }),
    });
    await send('frame');
    assert.equal(requests[0].reasoning_effort, reasoning ? 'disabled' : undefined);
  }
});

test('invalid and ambiguous model selections fail before any screenshot leaves the worker', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'odk-vision-selection-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const modelsFile = join(directory, 'models.json');
  const visual = { id: 'pixels', api: 'openai-completions', input: ['text', 'image'] };
  const provider = { apiKey: 'synthetic-test-key', baseUrl: 'http://127.0.0.1:1/v1', models: [visual] };
  const selection = { providerId: 'fixture', modelId: 'pixels' };
  const records = [];
  for (const [overrides, pick, settings] of [
    [{ models: [{ ...visual, input: ['text'] }] }, selection],
    [{ models: [{ ...visual, input: undefined }] }, selection],
    [{ models: [{ ...visual, type: 'classifier' }] }, selection],
    [{ models: [visual, { ...visual, id: 'second' }] }],
    [{ models: [visual, visual] }, selection],
    [{ models: [{ ...visual, id: 'vendor/synthetic-test-key' }] }],
    [{ apiKey: '!command' }, selection],
    [{ baseUrl: 'http://synthetic-test-key@127.0.0.1:1/v1' }, selection],
    [{}, { providerId: 'fixture' }],
    [{}, { modelId: 'pixels' }],
    [{}, { ...selection, modelId: 'missing' }],
    [{}, { ...selection, thinkingLevel: 'invented' }],
    [{}, {}, { defaultProvider: 'missing', defaultModel: 'pixels' }],
    [{}, {}, { defaultProvider: 'fixture' }],
  ]) {
    await writeFile(modelsFile, JSON.stringify({ providers: { fixture: { ...provider, ...overrides } } }), { mode: 0o600 });
    await writeFile(join(directory, 'settings.json'), JSON.stringify(settings ?? {}), { mode: 0o600 });
    await assert.rejects(createVisualDecision({ modelsFile, ...pick, onRequest: event => records.push(event) }),
      error => !error.message.includes('synthetic-test-key'));
  }
  await writeFile(modelsFile, '{"apiKey":"synthetic-test-key",bad}');
  await assert.rejects(createVisualDecision({ modelsFile }), error => !error.message.includes('synthetic-test-key'));
  assert.deepEqual(records, []);
});

test('Given an upstream cooldown When the visual provider refuses Then only fixed failure tags and retry metadata are recorded', async t => {
  const { requests, send, records } = await offlineWorker(t, (_n, _request, response) => {
    response.writeHead(429);
    response.end(JSON.stringify({ code: 'model_cooldown', message: 'usage_limit_reached synthetic-secret-key', reset_seconds: 3888 }));
  });
  await assert.rejects(send('frame'), error => error.code === 'visual_provider_rate_limited' && !error.message.includes('secret'));
  assert.equal(requests.length, 1);
  assert.ok(records.at(-1).failureTags.includes('model_cooldown'));
  assert.equal(records.at(-1).retryAfterSeconds, 3888);
  assert.ok(!JSON.stringify(records).includes('synthetic-secret-key'));
});
