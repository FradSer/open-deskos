'use strict'

const fs = require('node:fs')
const path = require('node:path')

function shellLayout(shell) {
  if (fs.existsSync(path.join(shell, 'release.json')) ||
      (fs.existsSync(path.join(shell, 'scripts/cm5-install.sh')) &&
       fs.existsSync(path.join(shell, 'peripherals/esp32-p4-camera')))) return 'release'
  if (path.basename(shell) === 'shell' && path.basename(path.dirname(shell)) === 'runtime') return 'checkout'
  return 'standalone'
}

// Resolve both sides so a link to the release itself works, but a linked
// source from a different installation cannot supply a missing integration.
function isPackagedIntegration(root, file) {
  try {
    const relative = path.relative(fs.realpathSync(root), fs.realpathSync(file))
    return relative.startsWith('integrations' + path.sep)
  } catch {
    return false
  }
}

module.exports = { shellLayout, isPackagedIntegration }
