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

module.exports = { shellLayout }
