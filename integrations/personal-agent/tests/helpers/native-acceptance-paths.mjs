import { access, constants, lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const siblingPackage = fileURLToPath(new URL('../../../../../pi-packages/packages/open-deskos', import.meta.url))

export function nativePackageOverride(env = process.env) {
  const paths = [env.ODK_REAL_NATIVE_PACKAGE_DIR, env.ODK_PI_PACKAGE_DIR, env.PI_ODK_PACKAGE]
    .filter(path => path !== undefined)
  if (new Set(paths).size > 1) throw Error('Conflicting native Pi package directories')
  if (paths.length && !isAbsolute(paths[0])) throw Error('Absolute native Pi package directory required')
  return paths[0]
}

// The project belongs to the Mac even when a different host checks the request.
function projectRoot(env) {
  const root = env.ODK_REAL_NATIVE_PROJECT_ROOT ?? '/private/tmp/odk-session-demo'
  if (root === '/' || !posix.isAbsolute(root) || posix.resolve(root) !== root || /[\\\x00-\x1f\x7f]/.test(root)) {
    throw Error('Invalid native fixture project root')
  }
  return root
}

export function nativeAcceptancePaths(env = process.env) {
  const packageDir = nativePackageOverride(env) ?? siblingPackage
  // Follow the native session-control client's directory selection.
  const base = env.XDG_RUNTIME_DIR && isAbsolute(env.XDG_RUNTIME_DIR)
    ? env.XDG_RUNTIME_DIR : join(env.HOME || homedir(), '.local', 'run')
  const socket = env.ODK_SESSION_HOST_SOCKET ?? ''
  const runtimeDir = env.ODK_REAL_NATIVE_RUNTIME_DIR ?? (isAbsolute(socket) ? socket : join(base, 'odk', 'sessions'))
  return { packageDir, root: projectRoot(env), runtimeDir }
}

export async function checkedNativeAcceptancePaths(env = process.env) {
  const paths = nativeAcceptancePaths(env)
  const { packageDir, root, runtimeDir } = paths
  if (!isAbsolute(packageDir) || resolve(packageDir) !== packageDir || await realpath(packageDir) !== packageDir) {
    throw Error('Invalid fixture package path')
  }
  const packageInfo = await lstat(packageDir)
  const entryInfo = await lstat(join(packageDir, 'index.ts'))
  if (!packageInfo.isDirectory() || !entryInfo.isFile() || entryInfo.isSymbolicLink()
    || packageInfo.uid !== process.getuid() || entryInfo.uid !== process.getuid()
    || ((packageInfo.mode | entryInfo.mode) & 0o022)) throw Error('Unexpected fixture package owner or mode')
  for (const path of [root, runtimeDir]) {
    if (!isAbsolute(path) || resolve(path) !== path || await realpath(path) !== path) throw Error('Invalid fixture directory path')
    const info = await lstat(path)
    if (!info.isDirectory() || info.uid !== process.getuid()) throw Error('Unexpected fixture directory owner')
    if ((info.mode & 0o777) !== 0o700) throw Error('Endpoint directory must already be private')
  }
  const socketPath = join(runtimeDir, '0'.repeat(36) + '.sock')
  if (Buffer.byteLength(socketPath) > (process.platform === 'linux' ? 108 : 104)) {
    throw Error('Native session socket path exceeds the host byte limit')
  }
  return paths
}

export async function checkedSessionControl(packageDir) {
  const helper = join(packageDir, 'session-control')
  const info = await lstat(helper)
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o022)) throw Error('Invalid native session-control launcher')
  await access(helper, constants.X_OK)
  return helper
}

export function isNativeFixtureProject(project, prefix = 'real-native-', env = process.env) {
  if (typeof project !== 'string' || !['real-native-', 'windows-native-'].includes(prefix)) return false
  const name = posix.basename(project)
  return name.startsWith(prefix) && /^[a-zA-Z0-9]{6}$/.test(name.slice(prefix.length))
    && project === posix.join(projectRoot(env), name)
}
