'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function temporaryDirectory(t, prefix) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 3 }))
  return directory
}

module.exports = { temporaryDirectory }
