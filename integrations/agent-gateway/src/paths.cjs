'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// Native sessions store a real path. An offline project's history can still
// be selected by its recorded path when the directory is no longer mounted.
function projectPath(project) {
  if (typeof project !== 'string' || !path.isAbsolute(project)) return project
  try { return fs.realpathSync(project) } catch { return project }
}

function containsProject(root, cwd) {
  return cwd === root || cwd.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
}

function gatewayPaths({ env = process.env, home = os.homedir(), stateDirectory } = {}) {
  const state = path.resolve(stateDirectory || env.ODK_AGENT_GATEWAY_STATE || path.join(home, '.local', 'state', 'odk', 'agent-gateway'))
  return { stateDirectory: state, socketPath: path.join(state, 'gateway.sock') }
}

function privateSocket(socketPath) {
  const parent = fs.lstatSync(path.dirname(socketPath))
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.mode & 0o077 || process.getuid && parent.uid !== process.getuid()) throw Error('Gateway requires a private owner directory')
  const socket = fs.lstatSync(socketPath)
  if (!socket.isSocket() || socket.isSymbolicLink() || socket.mode & 0o077 || process.getuid && socket.uid !== process.getuid()) throw Error('Invalid private gateway socket')
}

module.exports = { gatewayPaths, privateSocket, projectPath, containsProject }
