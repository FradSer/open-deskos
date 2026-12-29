import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { normalizeCapabilityDeclarations, childCapabilityDeclarations, createReviewedCapabilities } from '../src/reviewed-capabilities.mjs';

const root = join(tmpdir(), 'odk-capability-test');
const configPath = join(root, 'config.json');
const didi = { environment: 'sandbox', keyFile: join(root, 'didi.key') };
const browser = { executablePath: join(root, 'agent-browser') };
const personal = { profile: 'personal', memoryFile: join(root, 'notes.json'), skillPaths: [] };

test('Given old or canonical declarations When normalized Then only fixed validated capabilities result', () => {
  assert.deepEqual(normalizeCapabilityDeclarations({ ...personal, didi, browser }), { didi, browser });
  assert.deepEqual(normalizeCapabilityDeclarations({ ...personal, capabilities: { browser, didi } }), { browser, didi });
  assert.deepEqual(normalizeCapabilityDeclarations(personal), {});
  for (const value of [
    { ...personal, capabilities: { arbitrary: {} } },
    { ...personal, capabilities: { browser: { ...browser, module: '/evil.mjs' } } },
    { ...personal, capabilities: { browser: { ...browser, timeoutMs: 0 } } },
    { ...personal, capabilities: { didi: { ...didi, environment: 'other' } } },
    { ...personal, capabilities: { didi }, didi },
    { ...personal, capabilities: [] },
    { ...personal, capabilities: { browser: null } },
    { ...personal, capabilities: { didi: null } },
    { profile: 'coding', capabilities: { browser } },
    { profile: 'coding', capabilities: {} },
    { ...personal, capabilities: { didi: { ...didi, keyFile: personal.memoryFile } } },
    { ...personal, capabilities: { didi: { ...didi, keyFile: configPath } } },
    { ...personal, capabilities: { browser: { executablePath: 'relative' } } },
  ]) assert.throws(() => normalizeCapabilityDeclarations(value, { configPath }), /Invalid reviewed capability/);
});

test('Given declarations When a child starts Then only isolated browser is inherited without shared mutable config', () => {
  const declarations = normalizeCapabilityDeclarations({ ...personal, capabilities: { didi, browser } });
  const child = childCapabilityDeclarations(declarations);
  assert.deepEqual(child, { browser });
  child.browser.executablePath = '/changed';
  assert.equal(declarations.browser.executablePath, browser.executablePath);
});

test('Given no declaration When composed Then no capability or bundled Skill is registered', async () => {
  const capabilities = await createReviewedCapabilities({ declarations: {}, stateDir: join(root, 'state') });
  assert.deepEqual(capabilities.tools, []);
  assert.deepEqual(capabilities.skillPaths, []);
  capabilities.beginTurn('request');
  await capabilities.close();
});

test('Given declared browser When composed Then its reviewed tools and bundled Skill are registered together', async () => {
  // This deliberately absent executable verifies composition without starting a browser.
  const capabilities = await createReviewedCapabilities({
    declarations: { browser }, stateDir: join(root, 'browser-test'),
  });
  assert.deepEqual(capabilities.tools.map(tool => tool.name), [
    'browser_open', 'browser_read', 'browser_snapshot', 'browser_click', 'browser_fill', 'browser_press', 'browser_close',
  ]);
  assert.ok(capabilities.tools.every(tool => tool.annotations && tool.outputSchema));
  assert.equal(capabilities.skillPaths.length, 1);
  assert.ok(capabilities.skillPaths[0].endsWith(join('src', 'skills', 'browser', 'SKILL.md')));
  assert.equal(capabilities.rideStatus(), undefined);
  await capabilities.close();
  await capabilities.close();
});

test('Given unconfirmed cleanup When close repeats Then every caller retains the failure', async () => {
  // Node rejects browser CLI arguments, so neither opening nor cleanup can produce a successful browser receipt.
  const capabilities = await createReviewedCapabilities({
    declarations: { browser: { executablePath: process.execPath } }, stateDir: join(tmpdir(), 'odk-reviewed-cleanup'),
  });
  const opened = await capabilities.tools.find(tool => tool.name === 'browser_open').execute('fixture', { url: 'https://example.com/' });
  assert.equal(opened.isError, true);
  const first = capabilities.close();
  const concurrent = capabilities.close();
  await Promise.all([assert.rejects(first, /Reviewed capability cleanup failed/), assert.rejects(concurrent, /Reviewed capability cleanup failed/)]);
  await assert.rejects(capabilities.close(), /Reviewed capability cleanup failed/);
});

test('Given Gmail is an MCP plugin When declared as built-in Then validation rejects it without a special intent', () => {
  assert.throws(() => normalizeCapabilityDeclarations({
    ...personal, capabilities: { gmail: { credentialsFile: '/private/gmail.json' } },
  }), /Invalid reviewed capability/);
});
