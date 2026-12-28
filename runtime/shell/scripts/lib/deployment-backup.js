const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawn, spawnSync } = require('node:child_process')
const { pipeline } = require('node:stream/promises')
const { Writable } = require('node:stream')

const OWNER = 'open-deskos-deployment-backup'
const ARCHIVE = /^backup-[a-f0-9-]{36}\.enc$/
const AAD = Buffer.from(OWNER + ':1')
const inside = (child, parent) => {
  const relative = path.relative(parent, child)
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
}

function canonicalPath(filename) {
  const parts = []
  let ancestor = path.resolve(filename)
  while (!fs.existsSync(ancestor)) { parts.unshift(path.basename(ancestor)); ancestor = path.dirname(ancestor) }
  return path.join(fs.realpathSync(ancestor), ...parts)
}

async function hashFile(filename, size = fs.statSync(filename).size, asynchronous = false) {
  const hash = crypto.createHash('sha256')
  if (size <= 1024 ** 2) return hash.update(asynchronous ? await fs.promises.readFile(filename) : fs.readFileSync(filename)).digest('hex')
  for await (const bytes of fs.createReadStream(filename)) hash.update(bytes)
  return hash.digest('hex')
}

function command(file, args) {
  const result = spawnSync(file, args, { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw Error(file + ' verification failed')
  return result.stdout.trim()
}

function syncFile(filename) {
  const fd = fs.openSync(filename, 'r+')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

function verifySSD(storageRoot) {
  if (process.platform === 'win32') {
    const drive = path.parse(storageRoot).root
    if (!/^[A-Za-z]:\\$/.test(drive) || storageRoot.toLowerCase() !== drive.toLowerCase()) throw Error('SSD drive root required')
    const result = JSON.parse(command('powershell.exe', ['-NoProfile', '-Command',
      `$ErrorActionPreference='Stop'; Get-Partition -DriveLetter '${drive[0]}' | Get-Disk | Select-Object BusType,IsOffline,IsReadOnly | ConvertTo-Json -Compress`]))
    if (result.BusType !== 'NVMe' || result.IsOffline || result.IsReadOnly) throw Error('Configured SSD is unavailable')
  } else if (process.platform === 'linux') {
    const entries = JSON.parse(command('findmnt', ['-J', '-T', storageRoot, '-o', 'TARGET,SOURCE'])).filesystems
    if (storageRoot === '/' || entries?.length !== 1 || fs.realpathSync(entries[0].target) !== storageRoot
      || !entries[0].source.startsWith('/dev/') || entries[0].source.startsWith('/dev/mmcblk')
      || command('lsblk', ['-dn', '-o', 'ROTA', entries[0].source]) !== '0')
      throw Error('Configured SSD is not mounted')
  } else throw Error('Explicit SSD verification is required on this host')
}

function settings(config, requireSources = true) {
  if (config?.schemaVersion !== 1 || !Array.isArray(config.sources) || !config.sources.length) throw Error('Invalid backup configuration')
  for (const key of ['storageRoot', 'backupRoot', 'keyFile']) if (!path.isAbsolute(config[key] ?? '')) throw Error('Absolute backup paths required')
  const storageRoot = fs.realpathSync(config.storageRoot), backupRoot = canonicalPath(config.backupRoot), keyFile = canonicalPath(config.keyFile)
  if (!inside(backupRoot, storageRoot) || backupRoot === storageRoot) throw Error('Backup directory must be inside the SSD')
  if (inside(keyFile, backupRoot)) throw Error('Backup key must stay outside the backup directory')
  if (config.sources.some(source => !path.isAbsolute(source))) throw Error('Absolute backup sources required')
  const sources = config.sources.map(source => requireSources ? fs.realpathSync(source) : canonicalPath(source))
  const names = sources.map(source => path.basename(source))
  if (new Set(names.map(name => name.toLowerCase())).size !== names.length
    || names.some(name => !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(name) || name === 'snapshot')) throw Error('Invalid or duplicate backup source name')
  if (sources.some(source => inside(backupRoot, source) || inside(keyFile, source))) throw Error('Backup sources cannot contain backups or keys')
  return { storageRoot, backupRoot, keyFile, sources }
}

function directory(filename, privateMode = false) {
  const missing = []
  for (let current = filename; !fs.existsSync(current); current = path.dirname(current)) missing.push(current)
  for (let current = filename; current !== path.dirname(current); current = path.dirname(current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw Error('Backup directory has a symbolic link ancestor')
  }
  for (const current of missing.reverse()) fs.mkdirSync(current, { mode: privateMode ? 0o700 : 0o755 })
  if (privateMode) {
    if (process.platform === 'win32') command('icacls.exe', [filename, '/inheritance:r', '/grant:r',
      `${os.userInfo().username}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'])
    else fs.chmodSync(filename, 0o700)
  }
}

function readKey(keyFile, create) {
  if (create) directory(path.dirname(keyFile), true)
  if (create && !fs.existsSync(keyFile)) { fs.writeFileSync(keyFile, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 }); syncFile(keyFile) }
  const stat = fs.lstatSync(keyFile)
  if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== 'win32' && ((stat.mode & 0o077) || stat.uid !== process.getuid())))
    throw Error('Backup key is not private')
  const key = fs.readFileSync(keyFile)
  if (key.length !== 32) throw Error('Invalid backup key')
  return key
}

async function tree(source, name, rows, scope) {
  const stat = fs.lstatSync(source), row = { name, mode: stat.mode & 0o777 }
  if (stat.isSymbolicLink()) {
    row.type = 'link'; row.target = fs.readlinkSync(source)
    try { row.directory = fs.statSync(source).isDirectory() } catch (error) { if (error.code !== 'ENOENT') throw error; row.directory = true }
  } else if (stat.isDirectory()) row.type = 'directory'
  else if (stat.isFile()) {
    const identity = [source, stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join('\0')
    row.type = 'file'; row.sha256 = scope.cache.get(identity) ?? null; row.bytes = stat.size
    if (row.sha256 === null) {
      const job = hashFile(source, stat.size, true).then(digest => { row.sha256 = digest; scope.cache.set(identity, digest) })
        .catch(error => { scope.error ??= error }).finally(() => scope.pending.delete(job))
      scope.pending.add(job)
    }
  }
  else throw Error('Unsupported backup source file')
  rows.push(row)
  if (process.env.ODK_BACKUP_PROGRESS === '1' && rows.length % 5000 === 0)
    console.error(JSON.stringify({ event: 'backup_manifest_progress', files: rows.length }))
  if (scope.pending.size >= 8) await Promise.race(scope.pending)
  if (scope.error) throw scope.error
  if (row.type === 'directory') for (const item of fs.readdirSync(source).sort()) await tree(path.join(source, item), name + '/' + item, rows, scope)
  return rows
}

async function manifest(sources, cache = new Map()) {
  const rows = [], scope = { cache, pending: new Set(), error: null }
  try { for (const source of sources) await tree(source, path.basename(source), rows, scope) }
  finally { await Promise.all(scope.pending) }
  if (scope.error) throw scope.error
  return rows
}

function ownedFiles(backupRoot) {
  const names = fs.readdirSync(backupRoot)
  if (names.some(name => name !== 'current.json' && !ARCHIVE.test(name) && !/^\.incoming-[a-f0-9-]{36}\.json$/.test(name)))
    throw Error('Backup directory contains unmanaged files')
  for (const name of names) if (!fs.lstatSync(path.join(backupRoot, name)).isFile()) throw Error('Backup directory contains unmanaged entries')
  return names
}

function selected(backupRoot) {
  const value = JSON.parse(fs.readFileSync(path.join(backupRoot, 'current.json'), 'utf8'))
  if (value.owner !== OWNER || value.schemaVersion !== 1 || !ARCHIVE.test(value.archive)
    || !/^[a-f0-9]{64}$/.test(value.sha256) || !/^[a-f0-9]{24}$/.test(value.iv) || !/^[a-f0-9]{32}$/.test(value.tag)) throw Error('Invalid backup index')
  return value
}

function restoreLink(row, root) {
  if (!row.name || row.name.split('/').some(part => !part || part === '.' || part === '..')) throw Error('Invalid backup link')
  const kind = row.directory ? process.platform === 'win32' && path.isAbsolute(row.target) ? 'junction' : 'dir' : 'file'
  const link = path.join(root, ...row.name.split('/'))
  fs.symlinkSync(row.target, link, kind)
  if (process.platform === 'darwin') fs.lchmodSync(link, row.mode)
}

function extractArchive(archive, destination) {
  // Both restore paths use a private directory. Keep the source modes even under umask 0077.
  command('tar', [process.platform === 'win32' ? '-xf' : '-xpf', archive, '-C', destination])
}

async function unpack(config, index, temp) {
  const archive = path.join(config.backupRoot, index.archive)
  if (await hashFile(archive) !== index.sha256) throw Error('Backup archive hash mismatch')
  const decipher = crypto.createDecipheriv('aes-256-gcm', readKey(config.keyFile, false), Buffer.from(index.iv, 'hex'))
  decipher.setAAD(AAD); decipher.setAuthTag(Buffer.from(index.tag, 'hex'))
  const plain = path.join(temp, 'archive.tar'), restored = path.join(temp, 'restored')
  await pipeline(fs.createReadStream(archive), decipher, fs.createWriteStream(plain, { flags: 'wx', mode: 0o600 }))
  fs.mkdirSync(restored, { mode: 0o700 })
  extractArchive(plain, restored)
  const snapshot = JSON.parse(fs.readFileSync(path.join(restored, 'snapshot', 'manifest.json'), 'utf8'))
  if (snapshot.owner !== OWNER || !Array.isArray(snapshot.rows) || !Array.isArray(snapshot.names)) throw Error('Invalid backup manifest')
  for (const row of snapshot.rows.filter(row => row.type === 'link')) restoreLink(row, restored)
  const actual = await manifest(snapshot.names.map(name => path.join(restored, name)))
  // Windows does not retain Unix executable mode bits.
  const comparable = rows => rows.map(({ directory, mode, ...row }) => process.platform === 'win32' ? row : { ...row, mode })
  const restoredRows = comparable(actual), expectedRows = comparable(snapshot.rows)
  if (JSON.stringify(restoredRows) !== JSON.stringify(expectedRows)) {
    const position = expectedRows.findIndex((row, i) => JSON.stringify(row) !== JSON.stringify(restoredRows[i]))
    const expected = expectedRows[position], actual = restoredRows[position]
    const fields = [...new Set([...Object.keys(expected ?? {}), ...Object.keys(actual ?? {})])].filter(key => expected?.[key] !== actual?.[key])
    throw Error('Restored backup differs at ' + (expected?.name ?? actual?.name ?? 'file list') + ': ' + fields.join(', '))
  }
  return { restored, snapshot }
}

async function withTemp(work) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-backup-')))
  directory(temp, true)
  try { return await work(temp) } finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
}

async function createBackup(value, { verifyStorage = verifySSD, beforeVerify = () => {} } = {}) {
  const config = settings(value)
  verifyStorage(config.storageRoot)
  directory(config.backupRoot)
  ownedFiles(config.backupRoot)
  const key = readKey(config.keyFile, true), lock = path.join(path.dirname(config.keyFile), 'operation.lock')
  let fd
  try { fd = fs.openSync(lock, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') throw Error('Another backup operation is running')
    throw error
  }
  const id = crypto.randomUUID(), archiveName = 'backup-' + id + '.enc', archive = path.join(config.backupRoot, archiveName)
  const pendingIndex = path.join(config.backupRoot, '.incoming-' + id + '.json')
  let published = false
  try {
    fs.writeFileSync(fd, String(process.pid))
    return await withTemp(async temp => {
      const cache = new Map(), rows = await manifest(config.sources, cache), names = config.sources.map(source => path.basename(source))
      const bytes = rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0), available = fs.statfsSync(temp)
      if (available.bavail * available.bsize < bytes * 2 + 128 * 1024 ** 2) throw Error('Insufficient private restore-check space')
      fs.mkdirSync(path.join(temp, 'snapshot'))
      fs.writeFileSync(path.join(temp, 'snapshot', 'manifest.json'), JSON.stringify({ owner: OWNER, rows, names }))
      // Recreate symbolic links from authenticated metadata, including Windows junctions.
      const links = rows.filter(row => row.type === 'link').map(row => row.name)
      if (links.some(name => /[\n\r*?\[\]]/.test(name))) throw Error('Unsupported backup link name')
      const exclusions = path.join(temp, 'exclude.txt')
      fs.writeFileSync(exclusions, links.join('\n') + '\n')
      const args = ['-cf', '-', '-X', exclusions]
      for (const source of config.sources) args.push('-C', path.dirname(source), path.basename(source))
      args.push('-C', temp, 'snapshot')
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(AAD)
      const tar = spawn('tar', args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      const completion = new Promise((resolve, reject) => { tar.once('error', reject); tar.once('close', code => code === 0 ? resolve() : reject(Error('Backup archive creation failed'))) })
      try { await Promise.all([completion, pipeline(tar.stdout, cipher, fs.createWriteStream(archive, { flags: 'wx', mode: 0o600 }))]) }
      catch (error) { tar.kill(); throw error }
      syncFile(archive)
      const index = { owner: OWNER, schemaVersion: 1, archive: archiveName, sha256: await hashFile(archive), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'),
        createdAt: new Date().toISOString(), platform: process.platform, arch: process.arch, sources: names }
      await beforeVerify(archive)
      await unpack(config, index, temp)
      if (JSON.stringify(await manifest(config.sources, cache)) !== JSON.stringify(rows)) throw Error('Backup source changed during creation')
      fs.writeFileSync(pendingIndex, JSON.stringify(index) + '\n', { flag: 'wx', mode: 0o600 })
      syncFile(pendingIndex)
      fs.renameSync(pendingIndex, path.join(config.backupRoot, 'current.json'))
      published = true
      for (const name of ownedFiles(config.backupRoot)) if (name !== 'current.json' && name !== archiveName) fs.unlinkSync(path.join(config.backupRoot, name))
      return { ok: true, archive: archiveName, sha256: index.sha256, backups: 1, restoredFiles: rows.length }
    })
  } finally {
    fs.closeSync(fd); fs.unlinkSync(lock)
    if (!published) { fs.rmSync(archive, { force: true }); fs.rmSync(pendingIndex, { force: true }) }
  }
}

async function verifyBackup(value) {
  const config = settings(value, false), index = selected(config.backupRoot)
  return withTemp(async temp => { const { snapshot } = await unpack(config, index, temp); return { ok: true, archive: index.archive, restoredFiles: snapshot.rows.length } })
}

async function authenticateSelected(config) {
  const index = selected(config.backupRoot), archive = path.join(config.backupRoot, index.archive)
  if (await hashFile(archive) !== index.sha256) throw Error('Backup archive hash mismatch')
  const decipher = crypto.createDecipheriv('aes-256-gcm', readKey(config.keyFile, false), Buffer.from(index.iv, 'hex'))
  decipher.setAAD(AAD); decipher.setAuthTag(Buffer.from(index.tag, 'hex'))
  // Only createBackup publishes an index, after the full restore check. Recheck
  // its authenticated bytes before cleanup without repeating that extraction.
  await pipeline(fs.createReadStream(archive), decipher, new Writable({ write(_chunk, _encoding, done) { done() } }))
  return { ok: true, archive: index.archive, authenticated: true }
}

async function checkBackup(value) {
  const config = settings(value, false)
  verifySSD(config.storageRoot)
  return authenticateSelected(config)
}

async function restoreBackup(value, destination) {
  if (!path.isAbsolute(destination) || fs.existsSync(destination)) throw Error('Restore destination exists or is not absolute')
  const config = settings(value, false), index = selected(config.backupRoot)
  return withTemp(async temp => {
    const { restored } = await unpack(config, index, temp)
    fs.mkdirSync(destination, { mode: 0o700 })
    try {
      extractArchive(path.join(temp, 'archive.tar'), destination)
      const snapshot = JSON.parse(fs.readFileSync(path.join(restored, 'snapshot', 'manifest.json')))
      for (const row of snapshot.rows.filter(row => row.type === 'link')) restoreLink(row, destination)
      return { ok: true, destination, archive: index.archive }
    } catch (error) { fs.rmSync(destination, { recursive: true, force: true }); throw error }
  })
}

function legacyReferences(root) {
  if (process.platform === 'win32') {
    const literal = root.replaceAll("'", "''")
    const script = `$ErrorActionPreference='Stop'; $r='${literal}'; $p=Get-CimInstance Win32_Process; $skip=@(${process.pid},$PID); $id=${process.pid}; while($id -gt 0){$entry=$p|Where-Object ProcessId -eq $id; if(!$entry){break}; $id=$entry.ParentProcessId; $skip+=,$id}; $refs=@($p|Where-Object {$_.ProcessId -notin $skip -and $_.CommandLine -like ('*'+$r+'*')}|ForEach-Object {'process:'+ $_.ProcessId}); foreach($t in Get-ScheduledTask){foreach($a in $t.Actions){if($a.Arguments -like ('*'+$r+'*') -or $a.WorkingDirectory -like ($r+'*')){$refs+=('task:'+$t.TaskName)}}}; ConvertTo-Json -InputObject @($refs) -Compress`
    return JSON.parse(command('powershell.exe', ['-NoProfile', '-Command', script]))
  }
  if (process.platform !== 'linux') throw Error('Legacy reference inspection is unavailable on this host')
  const skipped = new Set(), references = []
  let pid = process.pid
  while (pid > 1 && !skipped.has(pid)) {
    skipped.add(pid)
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8')
    pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
  }
  const gone = error => ['ENOENT', 'ESRCH', 'EINVAL'].includes(error.code)
  for (const pid of fs.readdirSync('/proc').filter(name => /^\d+$/.test(name) && !skipped.has(Number(name)))) {
    try {
      const processRoot = '/proc/' + pid
      if (fs.readFileSync(processRoot + '/cmdline', 'utf8').includes(root)) references.push('process:' + pid)
      if (fs.readFileSync(processRoot + '/maps', 'utf8').includes(root)) references.push('process:' + pid)
      for (const item of ['cwd', 'exe', ...fs.readdirSync(processRoot + '/fd').map(name => 'fd/' + name)]) {
        try { const target = fs.readlinkSync(processRoot + '/' + item); if (path.isAbsolute(target) && inside(target, root)) references.push('process:' + pid) }
        catch (error) { if (!gone(error)) throw error }
      }
    } catch (error) { if (!gone(error)) throw Error('Incomplete process references') }
  }
  for (const home of ['/root', ...fs.readdirSync('/home').map(name => '/home/' + name)]) {
    const units = path.join(home, '.config/systemd/user')
    if (!fs.existsSync(units)) continue
    function scanUnits(directory) {
      for (const name of fs.readdirSync(directory)) {
        const filename = path.join(directory, name), stat = fs.lstatSync(filename)
        if (stat.isDirectory()) scanUnits(filename)
        else if (stat.isFile() && fs.readFileSync(filename, 'utf8').includes(root)) references.push('unit:' + path.relative(units, filename))
        else if (stat.isSymbolicLink()) {
          const target = path.resolve(path.dirname(filename), fs.readlinkSync(filename))
          if (inside(target, root)) references.push('unit:' + path.relative(units, filename))
          else try {
            const resolved = fs.realpathSync(target)
            if (inside(resolved, root) || (fs.statSync(resolved).isFile() && fs.readFileSync(resolved, 'utf8').includes(root))) references.push('unit:' + path.relative(units, filename))
          } catch (error) { if (!gone(error)) throw error }
        }
      }
    }
    scanUnits(units)
  }
  return [...new Set(references)]
}

async function pruneLegacyBackups(value, legacyRoot, { verifyStorage = verifySSD, references = legacyReferences } = {}) {
  const config = settings(value, false), root = fs.realpathSync(legacyRoot)
  if (path.basename(root) !== 'deployment-backups' || inside(config.backupRoot, root) || inside(config.keyFile, root)
    || config.sources.some(source => inside(source, root))) throw Error('Legacy cleanup requires an independent deployment-backups directory')
  verifyStorage(config.storageRoot)
  const lock = path.join(path.dirname(config.keyFile), 'operation.lock')
  let fd
  try { fd = fs.openSync(lock, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') throw Error('Another backup operation is running')
    throw error
  }
  try {
    const refs = references(root)
    const pins = path.join(path.dirname(root), 'release-control', 'pins.json')
    if (fs.existsSync(pins)) {
      function checkPin(value) {
        if (typeof value === 'string' && path.isAbsolute(value) && (inside(value, root) || inside(root, value))) refs.push('manual-pin')
        else if (value && typeof value === 'object') Object.values(value).forEach(checkPin)
      }
      checkPin(JSON.parse(fs.readFileSync(pins, 'utf8')))
    }
    if (refs.length) throw Error('Legacy backups are still referenced: ' + refs.join(', '))
    await authenticateSelected(config)
    const currentIndex = fs.readFileSync(path.join(config.backupRoot, 'current.json'))
    const children = fs.readdirSync(root).map(name => ({ name, stat: fs.lstatSync(path.join(root, name)) }))
    const removed = []
    for (const entry of children) {
      const filename = path.join(root, entry.name), now = fs.lstatSync(filename)
      if (now.dev !== entry.stat.dev || now.ino !== entry.stat.ino
        || !fs.readFileSync(path.join(config.backupRoot, 'current.json')).equals(currentIndex)) throw Error('Backup cleanup observation changed')
      fs.rmSync(filename, { recursive: true, force: false, maxRetries: 5, retryDelay: 200 })
      removed.push(entry.name)
    }
    return { ok: true, removed, retainedBackups: 1 }
  } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
}

module.exports = { createBackup, verifyBackup, checkBackup, restoreBackup, verifySSD, pruneLegacyBackups }
