import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { bodyFromDefinition, expressionFromDefinition, poseFromExpression, renderAvatar, validateAvatarDefinition } from '@bible-strong/avatar-core'

const directory = fileURLToPath(new URL('../src/renderer/avatars/', import.meta.url))
const model = validateAvatarDefinition(JSON.parse(await readFile(path.join(directory, 'onee.avatar.json'), 'utf8')))
if (!model.ok) throw Error(JSON.stringify(model.errors))

// The character importer discards the Studio expressions, eye proportions and animation steps.
// Resolve them once here. Only the geometry renderer runs in the Shell.
const { body, colors, animations } = model.value
const surface = bodyFromDefinition(body).primary
const expressions = Object.fromEntries(Object.entries(model.value.expressions).map(([key, data]) =>
  [key, expressionFromDefinition(key, data)]))
const license = await readFile(new URL('../LICENSE', import.meta.resolve('@bible-strong/avatar-core')), 'utf8')
await build({
  entryPoints: [path.join(directory, 'onee-sdk-entry.mjs')],
  outfile: path.join(directory, 'onee-sdk.js'),
  define: { ONEE: JSON.stringify({ surface, colors, expressions, animations }) },
  bundle: true, platform: 'browser', format: 'iife', globalName: 'odkOneeSdk',
  target: 'chrome120', minify: true, legalComments: 'eof',
  banner: { js: `/*! Onee. Stéphane Montlouis-Calixte. AGPL-3.0-only. See avatars/NOTICE.md and LICENSE-AGPL-3.0.txt. */
/*! @bible-strong/avatar-core
${license} */` },
})

const g = renderAvatar(poseFromExpression(expressions.neutral), surface, 1, { includeWire: false })
await writeFile(path.join(directory, 'onee.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-150 -150 300 300"><title>Onee</title><path d="${g.headPath}" fill="${colors.body}"/><path d="${g.leftPath}" fill="${colors.eyes}"/><path d="${g.rightPath}" fill="${colors.eyes}"/></svg>\n`)
