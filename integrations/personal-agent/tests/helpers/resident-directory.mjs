import { after } from 'node:test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Test hooks run in registration order. File teardown runs after every
// resident has closed its database and stopped its journal lock timer.
const directories = []
after(async () => {
  await Promise.all(directories.map(dir => rm(dir, { recursive: true, force: true })))
})

export async function residentDirectory(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  directories.push(dir)
  return realpath(dir)
}
