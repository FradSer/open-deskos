import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { findRepositoryRoot } from './helpers/repo-root.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseDesignTokens(markdown) {
  const colors = {}
  let inColors = false
  for (const line of markdown.split('\n')) {
    if (/^colors:/.test(line)) { inColors = true; continue }
    if (inColors && /^\S/.test(line)) break
    const match = line.match(/^\s{2}([\w-]+):\s*"(#[0-9a-fA-F]{6})"/)
    if (match) colors[match[1]] = match[2].toLowerCase()
  }
  return colors
}

function parseCssVars(css) {
  const vars = {}
  for (const match of css.matchAll(/--odk-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)) {
    vars[match[1]] = match[2].toLowerCase()
  }
  return vars
}

const designRoot = path.join(findRepositoryRoot(root), 'DESIGN.md')
if (!existsSync(designRoot)) {
  console.error('FAIL: DESIGN.md not found (repo root or deployed slice root)')
  process.exit(1)
}
const design = parseDesignTokens(readFileSync(designRoot, 'utf8'))
const shellCss = readFileSync(path.join(root, 'src/renderer/shell.css'), 'utf8')
const cssVars = parseCssVars(shellCss)

if (Object.keys(design).length === 0) {
  console.error('FAIL: no color tokens parsed from DESIGN.md')
  process.exit(1)
}

let failures = 0
for (const [name, hex] of Object.entries(design)) {
  const varName = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
  const actual = cssVars[varName]
  if (actual !== undefined && actual !== hex) {
    console.error(`FAIL: --odk-${varName} is ${actual}, DESIGN.md says ${hex}`)
    failures += 1
  } else if (actual === undefined) {
    console.error(`FAIL: token ${name} (${hex}) has no matching --odk-${varName} in shell.css`)
    failures += 1
  }
}

if (failures > 0) {
  process.exit(1)
}
const unoConfig = readFileSync(path.join(root, 'uno.config.mjs'), 'utf8')
for (const token of ['odk-bg', 'odk-surface', 'odk-primary', 'odk-red', 'odk-green']) {
  if (!unoConfig.includes(`'${token}'`)) {
    console.error(`FAIL: UnoCSS is missing Open DeskOS token ${token}`)
    failures += 1
  }
}

if (failures > 0) process.exit(1)
console.log('OPEN DESKOS TOKENS MATCH DESIGN.MD')
