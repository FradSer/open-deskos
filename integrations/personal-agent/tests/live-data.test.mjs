import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { odkDataRequest } from '../src/odk-data.mjs'
import { openLiveData } from './helpers/live-data.mjs'

for (const platform of new Set([process.platform, 'win32'])) {
  test(`temporary live Data Link authenticates and closes on ${platform}`, async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-d-')))
    t.after(() => rm(root, { recursive: true, force: true }))
    let calls = 0
    const item = { id: 'sample', state: 'live' }
    const { env, close } = await openLiveData(root, {
      list() { calls++; return [item] },
      read(id) { calls++; return { ok: true, reading: { ...item, id, value: 37 } } },
    }, platform)
    const request = (command, overrides) => odkDataRequest(command, { id: 'sample', env: { ...env, ...overrides }, platform })
    try {
      assert.notEqual(env.ODK_APPS_CONTROL_SOCKET, env.ODK_DATA_SOCKET)
      assert.equal(env.ODK_CHANNEL_TOKEN_FILE, join(root, 'local-channel.token'))
      if (process.platform === 'win32') {
        for (const name of [env.ODK_APPS_CONTROL_SOCKET, env.ODK_DATA_SOCKET]) {
          assert(name.startsWith('\\\\.\\pipe\\odk-bot-test-'))
        }
      }
      if (platform === 'win32') {
        const wrong = join(root, 'wrong')
        await writeFile(wrong, 'invalid')
        await assert.rejects(request('list', { ODK_CHANNEL_TOKEN_FILE: wrong }))
        assert.equal(calls, 0)
      }
      assert.deepEqual((await request('list')).readings, [item])
      assert.equal((await request('read')).reading.value, 37)
      assert.equal(calls, 2)
    } finally { await close() }
    await assert.rejects(request('list'))
  })
}
