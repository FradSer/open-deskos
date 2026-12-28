'use strict'

const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { findRepositoryRoot } = require('../../helpers/repo-root')
const { assemble } = require(join(findRepositoryRoot(__dirname), '.agents/skills/odk-widget/components/inline.cjs'))
const { FUTU_DISPLAY_READING } = require('../../../src/plugins/readings/futu')

const readingId = 'odk.e2e.portfolio.summary'
const displaySnapshot = {
  totals: { plRatio: 0.0193 },
  positions: [
    { code: 'US.AAPL', currency: 'USD', price: 224.78, dayRatio: 0.0132 },
    { code: 'US.GOOGL', currency: 'USD', price: 178.52, dayRatio: -0.0247 },
    { code: 'US.MSFT', currency: 'USD', price: 428.61, dayRatio: -0.0063 },
    { code: 'US.NVDA', currency: 'USD', price: 143.86, dayRatio: 0.031 },
  ],
}

function buildPortfolioDrafts() {
  const binding = readFileSync(join(__dirname, 'reading.js'), 'utf8')
  return ['widget', 'app'].map(kind => {
    const id = kind === 'widget' ? FUTU_DISPLAY_READING : readingId
    const script = '<script>const portfolioReadingId = ' + JSON.stringify(id) + '\n' + binding + '</script>'
    const source = readFileSync(join(__dirname, kind + '.html'), 'utf8').replace('<!-- portfolio:reading -->', () => script)
    const manifest = { schemaVersion: 1, id: 'e2e-portfolio-' + kind, name: 'Portfolio', version: '7', kind, dataReads: [id] }
    return { manifest, source, html: assemble(source) }
  })
}

if (require.main === module) {
  if (process.argv.length !== 3) throw Error('Usage: node drafts.cjs <output-directory>')
  const destination = resolve(process.argv[2])
  const sources = join(destination, 'drafts')
  mkdirSync(sources, { recursive: true })
  for (const { manifest, source, html } of buildPortfolioDrafts()) {
    const directory = join(destination, 'apps', manifest.id)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(sources, manifest.kind + '.html'), source)
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    writeFileSync(join(directory, 'index.html'), html)
  }
}

module.exports = { buildPortfolioDrafts, readingId, displaySnapshot }
