import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const sdkEntry = fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))
const manifestPath = new URL('../package.json', import.meta.url)

test('production entry points cannot create a second agent execution runtime', async () => {
  const source = fileURLToPath(new URL('../src/', import.meta.url))
  const entries = await readdir(source, { recursive: true, withFileTypes: true })
  const readers = []
  for (const entry of entries) {
    if (!entry.isFile() || !/\.[cm]?[jt]s$/.test(entry.name)) continue
    const body = await readFile(join(entry.parentPath, entry.name), 'utf8')
    assert.doesNotMatch(body, /\b(?:createAgentSession|CreateAgentSessionOptions|AgentSessionEvent|AgentSession|runTask)\b/, entry.name)
    if (/\bSessionManager\b/.test(body)) readers.push(entry.name)
  }
  assert.deepEqual(readers.sort(), ['durable-legacy-context.mjs', 'hosted-history.mjs'])
})

test('the declared, frozen and installed Personal Agent/Hosted Pi SDK is exactly 1.12.0', async () => {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.equal(manifest.dependencies['@earendil-works/pi-coding-agent'], '1.12.0')
  const installed = JSON.parse(await readFile(join(dirname(sdkEntry), '..', 'package.json'), 'utf8'))
  assert.equal(installed.version, '1.12.0')
  const lock = await readFile(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8')
  assert.match(lock, /'@earendil-works\/pi-coding-agent':[\s\S]*?specifier: 1\.12\.0[\s\S]*?version: 1\.12\.0/)
})

test('codemode resolves the same v1.12 runtime family as its SDK', async () => {
  const codemode = JSON.parse(await readFile(join(dirname(sdkEntry), '..', '..', 'pi-codemode', 'package.json'), 'utf8'))
  assert.equal(codemode.version, '1.12.0')
})

test('every direct Pi component is declared, frozen and installed at 1.12.0', async () => {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const lock = await readFile(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8')
  for (const name of ['chord', 'pi-ai', 'pi-codemode', 'pi-durable', 'pi-env']) {
    const dependency = `@earendil-works/${name}`
    assert.equal(manifest.dependencies[dependency], '1.12.0')
    const entry = fileURLToPath(import.meta.resolve(dependency))
    const installed = JSON.parse(await readFile(join(dirname(entry), '..', 'package.json'), 'utf8'))
    assert.equal(installed.version, '1.12.0')
    assert.match(lock, new RegExp(`'${dependency}':[\\s\\S]*?specifier: 1\\.12\\.0[\\s\\S]*?version: 1\\.12\\.0`))
  }
})
