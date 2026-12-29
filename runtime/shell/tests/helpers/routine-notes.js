'use strict'

const assert = require('node:assert/strict')
const { lstat } = require('node:fs/promises')
const { join } = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { integrationURL } = require('./repo-root')

async function assertRoutineNotes(stateDir, expected) {
  // Opening a missing store would create an empty notebook and make this check pass.
  const file = await lstat(join(stateDir, 'personal-agent', 'sag2.sqlite'))
  assert.ok(file.isFile() && file.size > 0, 'Missing resident SAG2 database')
  const { createSAG2 } = await import(integrationURL('personal-agent/src/sag2.mjs'))
  const { createMemoryStore } = await import(integrationURL('personal-agent/src/memory.mjs'))
  const backend = createSAG2({ stateDir })
  try {
    const notes = createMemoryStore({ stateDir, scope: backend.scope(stateDir, 'notes') })
    assert.ok(isDeepStrictEqual(JSON.parse(await notes.read()), expected), 'Unexpected SAG2 notes')
    const keys = Object.keys(expected)
    if (keys.length) assert.ok(isDeepStrictEqual((await notes.readNamed(keys)).notes, expected), 'Unexpected named notes')
  } finally { backend.close() }
}

module.exports = { assertRoutineNotes }
