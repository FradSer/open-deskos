'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const MAX_BYTES = 256 * 1024
const BASECOAT = '<!-- odk:basecoat -->'
const COMPONENTS = '<!-- odk:components -->'
const TREND = '<!-- odk:trend -->'
const VENDOR = path.join(__dirname, 'assets')

function bundledAsset(file, manifest) {
  const bytes = fs.readFileSync(path.join(VENDOR, file))
  const record = manifest.files[file]
  if (record?.bytes !== bytes.length || record.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
    throw Error('Bundled component asset failed its integrity check: ' + file)
  }
  return bytes.toString('utf8')
}

function inline(tag, contents) {
  if (new RegExp('</' + tag, 'i').test(contents)) throw Error('Unexpected closing tag in a bundled component')
  return '<' + tag + '>\n' + contents + '\n</' + tag + '>'
}

function assemble(draft) {
  if (typeof draft !== 'string' || Buffer.byteLength(draft) > MAX_BYTES) throw Error('Package HTML exceeds 256 KiB')
  const marker = draft.indexOf(COMPONENTS)
  if (marker < 0 || marker !== draft.lastIndexOf(COMPONENTS)) throw Error('Expected one component marker')
  const basecoat = draft.indexOf(BASECOAT)
  const trend = draft.indexOf(TREND)
  if (basecoat !== draft.lastIndexOf(BASECOAT)) throw Error('Expected at most one Basecoat marker')
  if (trend !== draft.lastIndexOf(TREND)) throw Error('Expected at most one trend marker')
  const headStart = /<head\b[^>]*>/i.exec(draft)
  const headEnd = draft.search(/<\/head\s*>/i)
  if (!headStart || marker < headStart.index + headStart[0].length || marker >= headEnd ||
      (basecoat !== -1 && (basecoat < headStart.index + headStart[0].length || basecoat >= marker)) ||
      (trend !== -1 && (trend < marker || trend >= headEnd))) {
    throw Error('Put the Basecoat, component, and trend markers in order inside the HTML head')
  }

  const manifest = basecoat !== -1 || trend !== -1
    ? JSON.parse(fs.readFileSync(path.join(VENDOR, 'vendor-manifest.json'), 'utf8'))
    : null
  const vendor = file => bundledAsset(file, manifest)
  const local = file => fs.readFileSync(path.join(__dirname, file), 'utf8')
  const style = (license, css) => inline('style', '/*\n' + license + '\n*/\n' + css)
  const components = inline('style', local('components.css')) + '\n' + inline('script', local('components.js'))
  let html = draft.replace(COMPONENTS, () => components)
  if (basecoat !== -1) html = html.replace(BASECOAT, () => style(vendor('BASECOAT-LICENSE'), vendor('basecoat.min.css')))
  if (trend !== -1) {
    const chart = style(vendor('UPLOT-LICENSE'), vendor('uPlot.min.css')) + '\n' +
      inline('script', vendor('uPlot.iife.min.js')) + '\n' + inline('script', local('odk-trend.js'))
    html = html.replace(TREND, () => chart)
  }
  if (Buffer.byteLength(html) > MAX_BYTES) throw Error('Package HTML exceeds 256 KiB after inlining components')
  return html
}

function main(args) {
  if (args.length !== 2) throw Error('Usage: node inline.cjs <draft.html> <index.html>')
  const [draft, output] = args.map(file => path.resolve(file))
  if (draft === output || fs.statSync(draft).size > MAX_BYTES) throw Error('Use a separate output file and a draft within 256 KiB')
  const html = assemble(fs.readFileSync(draft, 'utf8'))
  const temporary = path.join(path.dirname(output), '.odk-components-' + randomUUID())
  try {
    fs.writeFileSync(temporary, html, { flag: 'wx' })
    fs.renameSync(temporary, output)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
module.exports = { assemble }
