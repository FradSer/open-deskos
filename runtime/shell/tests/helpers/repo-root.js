'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { execFileSync } = require('node:child_process')
const { shellLayout, isPackagedIntegration } = require('../../src/shell-layout')

function isRepositoryRoot(dir) {
  if (shellLayout(dir) === 'release') {
    if (fs.existsSync(path.join(dir, 'package.json')) || fs.existsSync(path.join(dir, 'peripherals', 'esp32-p4-camera'))) return true
    throw new Error('repository root not found in the release')
  }
  return fs.existsSync(path.join(dir, 'runtime', 'shell', 'package.json'))
}

function findRepositoryRoot(start = __dirname) {
  let dir = path.resolve(start)
  while (true) {
    if (isRepositoryRoot(dir)) return dir
    const parent = path.dirname(dir)
    if (parent === dir) throw new Error('repository root not found')
    dir = parent
  }
}

function integrationPath(relative, start = __dirname) {
  const root = findRepositoryRoot(start)
  const file = path.join(root, 'integrations', relative)
  if (shellLayout(root) === 'release' && fs.existsSync(file) && !isPackagedIntegration(root, file)) {
    throw Error('Integration source outside the release')
  }
  return file
}

function integrationURL(relative, start = __dirname) {
  return pathToFileURL(integrationPath(relative, start)).href
}

function reportSource(start = __dirname) {
  const root = findRepositoryRoot(start)
  const metadata = path.join(root, 'release.json')
  if (fs.existsSync(metadata)) {
    const { schemaVersion, id, sourceRevision } = JSON.parse(fs.readFileSync(metadata, 'utf8'))
    if (schemaVersion !== 1 || !id || id !== path.basename(root) ||
        (sourceRevision !== undefined && (typeof sourceRevision !== 'string' || !/^[0-9a-f]{40}$/i.test(sourceRevision)))) {
      throw new Error('Invalid release metadata')
    }
    return { base: sourceRevision ?? null, releaseId: id }
  }
  const git = path.join(root, '.git')
  return { base: fs.existsSync(git) ? execFileSync('git', ['--git-dir', git, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() : null }
}

function androidPath(relative, start = __dirname) {
  const root = fs.realpathSync(findRepositoryRoot(start))
  const source = path.join(root, shellLayout(root) === 'release' ? 'android' : 'runtime/android')
  const boundary = fs.realpathSync(source)
  const target = fs.realpathSync(path.resolve(source, relative))
  if (boundary !== source || !target.startsWith(boundary + path.sep)) {
    throw new Error('Android source escapes its selected source boundary')
  }
  return target
}

module.exports = { findRepositoryRoot, integrationPath, integrationURL, androidPath, reportSource }
