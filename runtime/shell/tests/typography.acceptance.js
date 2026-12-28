'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { mkdtemp, mkdir, readFile, writeFile, rm } = fs.promises
const { runCommand } = require('./helpers/hydra-wire-lifecycle')
const { THEMES } = require('../src/user-app-context')
const command = path.resolve(__dirname, '../scripts/check-package-typography.cjs')
const feature = fs.readFileSync(path.join(__dirname, 'features', 'user-app-runtime.feature'), 'utf8')

test('the draft typography command checks both frames and rejects compact action text', { timeout: 60000 }, async t => {
  assert.match(feature, /Check desk readability on the assembled package before installation/)
  assert.match(feature, /Check the four Widget content insets/)
  const { createHash } = require('node:crypto')
  const { buildPortfolioDrafts, readingId, displaySnapshot } = require('./fixtures/generated-portfolio/drafts.cjs')
  const { FUTU_DISPLAY_READING, projectFutuDisplay } = require('../src/plugins/readings/futu')
  const root = await mkdtemp(path.join(require('node:os').tmpdir(), 'odk-type-test-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 2 }))
  const fixtures = path.join(root, 'preview.json')
  const previewCases = {
    populated: { ready: '[data-odk-state="live"] [data-odk-primary]', readings: {
      [readingId]: { ok: true, reading: { state: 'live', measuredAt: '2026-11-08T10:00:00Z',
        value: { hasHoldings: true, mixedCurrencies: false, todayDirection: 'up' } } },
      [FUTU_DISPLAY_READING]: projectFutuDisplay({ state: 'live', snapshot: displaySnapshot }),
    } },
    unavailable: { ready: '[data-odk-state="unavailable"] [data-odk-status]' },
  }
  await writeFile(fixtures, JSON.stringify(previewCases))
  async function check(directory, expectedCode) {
    const report = path.join(root, `${require('node:crypto').randomUUID()}.json`)
    const launch = runCommand(process.execPath, [command, directory, fixtures, '--report', report], { signal: t.signal, timeout: 30000 })
    if (expectedCode === 0) await launch.catch(async error => {
      const detail = await readFile(report, 'utf8').catch(() => '')
      if (detail) error.message += '\n' + detail.slice(0, 1200)
      throw error
    })
    else await assert.rejects(launch, { code: expectedCode })
    return JSON.parse(await readFile(report, 'utf8'))
  }
  for (const { manifest, html } of buildPortfolioDrafts()) {
    const directory = path.join(root, manifest.id)
    await mkdir(directory)
    const manifestBytes = JSON.stringify(manifest)
    await writeFile(path.join(directory, 'manifest.json'), manifestBytes)
    const file = path.join(directory, 'index.html')
    await writeFile(file, html)
    const result = await check(directory, 0)
    assert.equal(result.ok, true)
    assert.equal(result.source, 'synthetic-fixture')
    assert.equal(result.revision, createHash('sha256').update(manifestBytes).update(html).digest('hex').slice(0, 32))
    assert.equal(result.cases.length, THEMES.length * 4)
    assert.deepEqual(new Set(result.cases.map(item => item.state)), new Set(['populated', 'unavailable']))
    assert.deepEqual(new Set(result.cases.map(item => item.theme)), new Set(THEMES))
    if (manifest.kind === 'widget') {
      for (const item of result.cases) {
        const expectedInset = item.layout === 'reference' ? 27.2 : 16
        assert.ok(Math.abs(item.minimumInset - expectedInset) < 0.1)
        if (item.layout === 'reference' && item.state === 'populated') {
          assert.ok(item.minimums.primary >= 68)
          assert.equal(item.minimums.title, 26)
          assert.equal(item.minimums.metadata, 18)
        }
        for (const side of ['top', 'right', 'bottom', 'left']) {
          assert.ok(item.insets[side] >= expectedInset - 1, JSON.stringify(item))
        }
      }
      await writeFile(file, html.replace('</head>', '<style>@media(min-width:300px){[data-odk-primary]{font-size:52px!important}}</style></head>'))
      const smallRatio = await check(directory, 1)
      for (const item of smallRatio.cases.filter(item => item.layout === 'reference' && item.state === 'populated')) {
        assert(item.violations.some(issue => issue.role === 'primary' && issue.actual === 52 && issue.minimum === 64))
      }
      await writeFile(file, html.replace('</head>', `<style>
        #portfolio { padding: 0; }
        #portfolio-title { position: absolute; top: 0; left: 0; }
        [data-odk-meta]:not([hidden]) { display: block; position: absolute; bottom: 0; right: 0; }
      </style></head>`))
      const edge = await check(directory, 1)
      for (const item of edge.cases) {
        const sides = new Set(item.violations.filter(issue => issue.type === 'widget-inset').map(issue => issue.side))
        for (const side of item.state === 'populated' ? ['top', 'right', 'bottom', 'left'] : ['top', 'left']) {
          assert.ok(sides.has(side), JSON.stringify(item))
        }
      }
      continue
    }
    await writeFile(file, html
      .replace('</head>', '<style>@media(max-width:500px){#check-reading-label{font-size:12px} #portfolio-title{transform:scale(.25)}}</style></head>')
      .replace('>Check holdings</button>', '><span id="check-reading-label">Check holdings</span></button>')
      .replace('</main>', '<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);font-size:10px">More holdings details</span></main>'))
    const undersized = await check(directory, 1)
    assert.equal(undersized.ok, false)
    assert.deepEqual(undersized.cases.filter(item => item.layout === 'reference').flatMap(item => item.violations), [])
    const compact = undersized.cases.filter(item => item.layout === 'compact')
    assert.equal(compact.length, THEMES.length * 2)
    for (const item of compact) {
      assert(item.violations.some(issue => issue.element === 'span#check-reading-label' && issue.actual === 12 && issue.minimum === 20))
      assert(item.violations.some(issue => issue.element === 'h1#portfolio-title' && issue.actual === 9 && issue.minimum === 24))
    }
    await writeFile(file, html)
    await writeFile(fixtures, JSON.stringify({ ...previewCases, populated: { ready: 'h1' } }))
    const unpopulated = await check(directory, 1)
    assert(unpopulated.cases.some(item => item.state === 'populated' && item.violations.some(issue => issue.type === 'preview-data-not-read')))
  }
})

test('the native preview checks static drafts and exposes only declared API fixtures', { timeout: 60000 }, async t => {
  const directory = await mkdtemp(path.join(require('node:os').tmpdir(), 'odk-type-api-'))
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 2 }))
  const check = async (...args) => {
    const { stdout } = await runCommand(process.execPath, [command, directory, ...args], { signal: t.signal, timeout: 30000 })
    return JSON.parse(stdout)
  }
  const manifest = { schemaVersion: 1, id: 'clock', kind: 'app', name: 'Clock', version: '1' }
  const heading = '<style>h1{font-size:40px}[data-theme="instrument"] h1{font-size:42px}[data-theme="pixel"] h1{font-size:44px}</style><h1>Time</h1>'
  const meta = path.join(directory, 'manifest.json')
  const file = path.join(directory, 'index.html')
  await writeFile(meta, JSON.stringify(manifest))
  await writeFile(file, heading)
  const result = await check()
  assert.equal(result.source, 'static-draft')
  assert.equal(result.zoom, 1)
  assert.equal(result.cases.length, THEMES.length * 2)
  for (const item of result.cases) {
    assert.equal(item.state, 'initial')
    assert.equal(item.minimums.title, ({ instrument: 42, pixel: 44 })[item.theme] ?? 40, item.theme)
    assert.deepEqual(item.viewport, item.layout === 'reference' ? [1120, 750] : [480, 420])
  }

  const fixtures = path.join(directory, 'preview.json')
  manifest.api = { clock: { url: 'https://example.invalid/clock', refreshMs: 10000 } }
  await writeFile(meta, JSON.stringify(manifest))
  await writeFile(file, heading + `<script>
    Promise.all([odkPackageApi.read('clock'), odkPackageApi.read('other')]).then(([clock, other]) => {
      if (other.ok) throw Error('Unexpected fixture')
      document.querySelector('h1').id = clock.state
    })
  </script>`)
  const live = { ok: true, state: 'live' }
  await writeFile(fixtures, JSON.stringify({
    populated: { ready: '#live', api: { clock: live, other: live } },
    unavailable: { ready: '#unavailable', api: { other: live } },
  }))
  const api = await check(fixtures)
  assert.equal(api.source, 'synthetic-fixture')
  assert.equal(api.cases.length, THEMES.length * 4)
  assert.deepEqual(new Set(api.cases.map(item => item.state)), new Set(['populated', 'unavailable']))
})
