import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { runDelegatedVision } from '../scripts/test-delegated-vision-live.mjs';

test('the live CLI identifies the failed phase without echoing the provider or private configuration', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dv-'));
  const server = http.createServer((_req, res) => { res.writeHead(401); res.end('private-canary'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const modelsFile = join(directory, 'models.json');
  await writeFile(modelsFile, JSON.stringify({ providers: { offline: { apiKey: 'private-canary',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', api: 'openai-completions',
    models: [{ id: 'test', input: ['text', 'image'] }],
  } } }), { mode: 0o600 });
  const script = fileURLToPath(new URL('../scripts/test-delegated-vision-live.mjs', import.meta.url));
  await assert.rejects(promisify(execFile)(process.execPath, [script, '--live', '--directory', directory, '--models-file', modelsFile]), error => {
    assert.equal(error.code, 1);
    assert.doesNotMatch(error.stdout + error.stderr, /private-canary|127\.0\.0\.1|data:image|models\.json/);
    assert.match(error.stderr, /"failedAt":"start"/);
    return true;
  });
  assert.deepEqual(await readdir(directory), ['models.json']);
});

function responseFor(body, observed) {
  const advertised = body.tools?.map(tool => tool.function.name) ?? [];
  const content = body.messages.find(message => message.role === 'user').content;
  if (advertised.includes('computer_action')) {
    const { previousActions, width, height } = JSON.parse(content.find(part => part.type === 'text').text);
    const images = content.filter(part => part.type === 'image_url');
    assert.equal(images.length, 1);
    observed.push('image');
    const bytes = Buffer.from(images[0].image_url.url.split(',')[1], 'base64');
    // The simulated worker uses the project PPM encoder and emits one IDAT chunk.
    const pixels = inflateSync(bytes.subarray(41, -16));
    const offset = (width * 3 + 1) * 196 + 1 + 160 * 3;
    const x = pixels[offset + 2] > pixels[offset] ? 160 : 515;
    return { tool: 'computer_action', args: { intent: 'Inspect state',
      action: previousActions.length ? { type: 'done' } : { type: 'click', point: [Math.round(x * 1000 / (width - 1)), Math.round(196 * 1000 / (height - 1))] } } };
  }
  assert.doesNotMatch(JSON.stringify(body), /image_url|data:image|operator-key|interventionId/);
  const input = typeof content === 'string' ? content : content[0].text;
  const { operation, arguments: args } = JSON.parse(input.match(/\{"operation":.*\}\}/)[0]);
  if (!advertised.length) {
    observed.push('select_' + operation);
    return { content: JSON.stringify({ tools: ['desktop_task_' + operation] }) };
  }
  assert.deepEqual(advertised, ['codemode']);
  if (body.messages.some(message => message.role === 'tool')) return { content: 'The service returned a receipt.' };
  observed.push(operation);
  return { tool: 'codemode', args: { code: 'text(await tools.desktop_task_' + operation + '(' + JSON.stringify(args) + '));' } };
}

test('a separate service accepts only model-delegated actions and returns a redacted lifecycle report', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dv-'));
  const observed = [];
  let pending = 0, peak = 0;
  const server = http.createServer(async (request, response) => {
    peak = Math.max(peak, ++pending);
    let body = '';
    for await (const chunk of request) body += chunk;
    const value = responseFor(JSON.parse(body), observed);
    const choice = value.tool ? { tool_calls: [{ index: 0, id: 'call-' + observed.length, type: 'function',
      function: { name: value.tool, arguments: JSON.stringify(value.args) } }] } : value;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ role: 'assistant', ...choice }, null], [{}, value.tool ? 'tool_calls' : 'stop']]) {
      response.write('data: ' + JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 0, model: 'test',
        usage: finish_reason ? { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12 } : undefined,
        choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    }
    response.end('data: [DONE]\n\n');
    pending--;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const modelsFile = join(directory, 'models.json');
  await writeFile(modelsFile, JSON.stringify({ providers: { offline: {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'private-canary', api: 'openai-completions',
    models: [{ id: 'test', input: ['text', 'image'], maxTokens: 1024 }],
  } } }), { mode: 0o600 });
  const previous = process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS;
  t.after(() => {
    if (previous === undefined) delete process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS;
    else process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS = previous;
  });
  process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS = '180000';
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const report = await runDelegatedVision({ modelsFile, directory, lifecycle: true });
  assert.equal(timeout.mock.calls.filter(call => call.arguments[0] === 300000).length, 5);
  assert.equal(peak, 1);
  assert.deepEqual(observed, ['select_start', 'start', 'select_status', 'status', 'select_resume', 'resume',
    'image', 'image', 'select_result', 'result', 'select_cancel', 'cancel']);
  assert.equal(report.verified, true);
  assert.equal(report.requests, 17);
  assert.equal(report.separateProcess, true);
  assert.equal(report.simulatedInput, true);
  assert.equal(report.visual[0].targetHit, true);
  assert.deepEqual(report.visual.map(call => [call.tool, call.action, call.images, call.inputTokens]),
    [['computer_action', 'click', 1, 7], ['computer_action', 'done', 1, 7]]);
  assert.deepEqual(report.delegations.map(item => item.status), ['running', 'interrupted', 'running', 'completed', 'cancelled']);
  for (const item of report.delegations) {
    assert.equal(item.analysisTimeoutMs, 180000);
    assert.equal(item.phaseTimeoutMs, 300000);
    assert.deepEqual(item.tools, ['codemode', 'desktop_task_' + item.phase]);
    assert.equal(item.executions, 1);
    assert.equal(item.requests.length, 3);
  }
  assert.doesNotMatch(JSON.stringify(report), /private-canary|127\.0\.0\.1|data:image|evidence\/|operator|interventionId|receipt received|taskId|requestId/);
  assert.deepEqual(await readdir(directory), ['models.json']);
});
