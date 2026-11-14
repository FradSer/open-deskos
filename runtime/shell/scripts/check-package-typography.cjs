'use strict'

const { app, BrowserWindow, protocol, session } = require('electron')
const { createHash } = require('node:crypto')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { parseArgs } = require('node:util')
const { readBoundedFile } = require('../src/user-app-files')
const { MAX_HTML_BYTES } = require('../src/user-app-store')
const { buildUserAppDocument, USER_APP_CSP } = require('../src/user-app-content')
const { createUserAppResponse } = require('../src/user-app-protocol')
const { THEMES, contextTokens } = require('../src/user-app-context')
const { registerUserAppScheme } = require('../src/user-app-system')
const { FUTU_DISPLAY_READING } = require('../src/plugins/readings/futu')

const runtimeRoot = path.resolve(__dirname, '..')
const host = 'odk-user-app://app/preview'
const futuPrimaryFloor = 64
const layouts = {
  widget: {
    reference: { viewport: [340, 340], floors: { title: 20, body: 20, primary: 28, metadata: 16 } },
    compact: { viewport: [186, 186], floors: { title: 16, body: 16, primary: 24, metadata: 12 } },
  },
  app: {
    reference: { viewport: [1120, 750], floors: { title: 36, body: 24, primary: 36, metadata: 16 } },
    compact: { viewport: [480, 420], floors: { title: 24, body: 20, primary: 28, metadata: 14 } },
  },
}

// Run inside the package frame. Measure text nodes so nested styles cannot hide
// behind a larger size on the heading, status, or button that contains them.
async function measure({ theme, ready, kind, viewport, floors, widgetInset }) {
  if (self.origin !== 'null') throw Error('The package preview must have an opaque origin')
  const violations = []
  const minimums = {}
  let insets, minimumInset
  const result = () => ({ viewport: [innerWidth, innerHeight], deviceScale: devicePixelRatio, minimums, violations,
    ...(insets && { insets, minimumInset }) })
  function visible(element) {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    // Basecoat and similar utilities leave screen-reader text in a clipped 1 px box.
    return rect.width > 1 || rect.height > 1 || style.overflow === 'visible'
  }
  const rendered = rect => rect.width > 1 && rect.height > 1
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const isReady = () => document.documentElement.dataset.theme === theme &&
    innerWidth === viewport[0] && innerHeight === viewport[1] && (!ready ||
      [...document.querySelectorAll(ready)].some(element => visible(element) && rendered(element.getBoundingClientRect())))
  for (let attempt = 0; attempt < 60 && !isReady(); attempt++) await delay(50)
  if (!isReady()) {
    violations.push({ type: 'preview-not-ready' })
    return result()
  }
  await document.fonts.ready
  // Basecoat transitions all properties on buttons, including a responsive font-size change.
  const scaling = () => document.getAnimations().some(animation => animation instanceof CSSTransition && animation.transitionProperty === 'font-size')
  for (let attempt = 0; attempt < 30 && scaling(); attempt++) await delay(50)
  if (scaling()) violations.push({ type: 'font-size-not-settled' })
  await document.fonts.ready
  if ([...document.fonts].some(face => face.status === 'error')) violations.push({ type: 'font-load' })
  if (document.scrollingElement.scrollWidth > innerWidth + 1 ||
      (kind === 'widget' && document.scrollingElement.scrollHeight > innerHeight + 1)) {
    violations.push({ type: 'page-overflow' })
  }
  if (widgetInset) {
    // Resolve the host's token against the frame width, independently of author CSS overrides.
    const probe = document.createElement('div')
    probe.style.cssText = 'all:initial!important;position:fixed!important;visibility:hidden!important'
    probe.style.setProperty('--odk-cell', `${innerWidth}px`, 'important')
    probe.style.setProperty('padding', widgetInset, 'important')
    document.documentElement.append(probe)
    minimumInset = Number.parseFloat(getComputedStyle(probe).paddingTop)
    probe.remove()
    insets = { top: Infinity, right: Infinity, bottom: Infinity, left: Infinity }
  }

  const checked = new Set()
  const scales = new Map()
  const ratio = value => Math.abs(Number.parseFloat(value)) / (value.endsWith('%') ? 100 : 1)
  // Do not count magnification toward the type floor. Shrinking any text axis can impair legibility.
  function shrinkage(element) {
    if (!element) return 1
    if (scales.has(element)) return scales.get(element)
    const { scale, transform, zoom } = getComputedStyle(element)
    const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform)
    const individualScale = scale === 'none' ? 1 : Math.min(...scale.split(/\s+/).slice(0, 2).map(ratio))
    const matrixScale = Math.min(1, Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d))
    const local = Math.min(1, ratio(zoom) || 1) * Math.min(1, individualScale) * matrixScale
    const effective = local * shrinkage(element.parentElement)
    scales.set(element, effective)
    return effective
  }
  const describe = element => element.localName + (element.id ? '#' + element.id.slice(0, 64) : '')
  const essential = 'button, input, select, textarea, label, th, td, [role="button"], [role="alert"], [role="status"], [data-odk-status], [data-odk-table-status]'
  function check(element, rects) {
    if (!checked.has(element)) {
      checked.add(element)
      let role = 'body'
      if (element.closest('[data-odk-primary]')) role = 'primary'
      else if (element.closest('h1, [role="heading"][aria-level="1"]')) role = 'title'
      else if (element.closest('time, [data-odk-measured], [data-odk-meta]') && !element.closest(essential)) role = 'metadata'
      const actual = Number((Number.parseFloat(getComputedStyle(element).fontSize) * shrinkage(element)).toFixed(4))
      minimums[role] = Math.min(minimums[role] ?? Infinity, actual)
      if (violations.length < 8 && actual + 0.05 < floors[role]) {
        violations.push({ type: 'font-size', element: describe(element), role, actual, minimum: floors[role] })
      }
    }
    if (kind === 'widget' && violations.length < 8 && rects.some(rect =>
      rect.left < -1 || rect.right > innerWidth + 1 || rect.top < -1 || rect.bottom > innerHeight + 1)) {
      violations.push({ type: 'clipped-text', element: describe(element) })
    }
    if (insets) for (const rect of rects) {
      insets.top = Math.min(insets.top, rect.top)
      insets.right = Math.min(insets.right, innerWidth - rect.right)
      insets.bottom = Math.min(insets.bottom, innerHeight - rect.bottom)
      insets.left = Math.min(insets.left, rect.left)
    }
  }

  const range = document.createRange()
  const text = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (text.nextNode()) {
    const node = text.currentNode
    const element = node.parentElement
    if (!element || !node.textContent.trim() || element.closest('script, style, noscript, svg title, svg desc') || !visible(element)) continue
    range.selectNodeContents(node)
    const rects = [...range.getClientRects()].filter(rendered)
    if (rects.length) check(element, rects)
  }
  for (const control of document.querySelectorAll('select, textarea, input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="range"], [type="color"])')) {
    const rect = control.getBoundingClientRect()
    if (visible(control) && rendered(rect)) check(control, [rect])
  }
  if (!checked.size) violations.push({ type: 'no-visible-text' })
  if (insets && checked.size) for (const [side, distance] of Object.entries(insets)) {
    const actual = Number(distance.toFixed(2))
    insets[side] = actual
    if (actual + 1 < minimumInset) violations.push({ type: 'widget-inset', side, actual, minimum: minimumInset })
  }
  return result()
}

async function run(window, [directory, fixtureFile, ...extra]) {
  if (!directory || extra.length) throw Error('Usage: electron check-package-typography.cjs <package-directory> [preview.json] [--report result.json]')
  const root = path.resolve(directory)
  const [manifestBytes, htmlBytes] = await Promise.all([
    readBoundedFile(root, 'manifest.json', 8192), readBoundedFile(root, 'index.html', MAX_HTML_BYTES),
  ])
  const manifest = JSON.parse(manifestBytes)
  if (!Object.hasOwn(layouts, manifest?.kind) || !/^[a-z][a-z0-9-]{0,63}$/.test(manifest.id || '')) throw Error('Expected a Widget or App manifest')
  const revision = createHash('sha256').update(manifestBytes).update(htmlBytes).digest('hex').slice(0, 32)
  const url = `odk-user-app://app/${manifest.id}/${revision}`
  const fixturePath = fixtureFile && path.resolve(fixtureFile)
  const fixtures = fixturePath ? JSON.parse(await readBoundedFile(path.dirname(fixturePath), path.basename(fixturePath), MAX_HTML_BYTES)) : { initial: {} }
  const cases = Object.entries(fixtures ?? {})
  if (!cases.length || cases.length > 4 || cases.some(([state, fixture]) => !/^[a-z][a-z0-9-]{0,31}$/.test(state) ||
    !fixture || typeof fixture !== 'object' || (fixture.ready !== undefined && (typeof fixture.ready !== 'string' || !fixture.ready.trim())))) {
    throw Error('Expected one to four named preview cases with optional ready selectors')
  }
  const sources = { readings: Array.isArray(manifest.dataReads) ? manifest.dataReads : [], api: Object.keys(manifest.api ?? {}) }
  const futuWidget = manifest.kind === 'widget' && sources.readings.includes(FUTU_DISPLAY_READING)
  const dataBacked = sources.readings.length > 0 || sources.api.length > 0
  if (dataBacked && (!fixtures.populated?.ready || !fixtures.unavailable?.ready)) {
    throw Error('Data-backed drafts require populated and unavailable preview cases with ready selectors')
  }

  const preview = window.webContents.session
  const store = { getContent: async id => ({ ok: id === manifest.id, app: { id, revision }, html: htmlBytes.toString('utf8') }) }
  preview.protocol.handle('odk-user-app', request => request.url === host
    ? new Response('<!doctype html><div id="preview"></div>', { headers: { 'Content-Type': 'text/html' } })
    : createUserAppResponse(request.url, store, buildUserAppDocument, USER_APP_CSP, { runtimeRoot }))
  preview.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  preview.setPermissionCheckHandler(() => false)
  preview.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(odk-user-app:|data:)/.test(details.url) }))
  preview.on('will-download', event => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-frame-navigate', event => {
    if (event.url.split('?')[0] !== url) event.preventDefault()
  })

  await window.loadURL(host)
  const parent = code => window.webContents.executeJavaScript(code)
  await parent(readFileSync(path.join(runtimeRoot, 'src/renderer/core/user-app-frame.js'), 'utf8'))
  const reports = []
  previewCase: for (const [state, fixture] of cases) {
    const futu = fixture.readings?.[FUTU_DISPLAY_READING]
    const ratio = futu?.reading?.value?.todayRatio
    const shortFutuRatio = futuWidget && futu?.ok === true && futu.reading?.state === 'live'
      && Number.isFinite(ratio) && Math.abs(ratio) < 0.1
    const frameUrl = await parent(`(async () => {
      window.packagePreview?.dispose();
      const fixture = ${JSON.stringify(fixture)};
      const sources = ${JSON.stringify(sources)};
      const reads = window.packagePreviewReads = { populated: 0, unavailable: 0 };
      const read = (kind, name) => {
        if (!sources[kind].includes(name)) return undefined;
        const values = fixture[kind];
        const response = values && Object.hasOwn(values, name) ? values[name] : undefined;
        const live = response?.ok === true && (response.reading?.state ?? response.state) === 'live';
        reads[live ? 'populated' : 'unavailable']++;
        return response;
      };
      window.odkUserApps = {
        readData: (_id, _revision, _token, name) => read('readings', name),
        readApi: (_id, _revision, name) => read('api', name),
      };
      const root = document.getElementById('preview');
      window.packagePreview = window.odkUserAppFrame.mount(root, ${JSON.stringify({ url, id: manifest.id, revision })});
      window.packagePreview.frame.style.border = '0';
      await window.packagePreview.ready;
      return window.packagePreview.frame.src;
    })()`)
    const frame = window.webContents.mainFrame.frames.find(item => item.url === frameUrl)
    if (!frame) throw Error('Preview frame unavailable')
    for (const [layout, { viewport, floors }] of Object.entries(layouts[manifest.kind])) {
      const [width, height] = viewport
      const needsLargePrimary = shortFutuRatio && layout === 'reference'
      const checkedFloors = needsLargePrimary ? { ...floors, primary: futuPrimaryFloor } : floors
      await parent(`Object.assign(window.packagePreview.frame.style, {width:'${width}px',height:'${height}px'}); true`)
      for (const theme of THEMES) {
        await parent(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
        const widgetInset = manifest.kind === 'widget' ? contextTokens(theme)['--odk-widget-inset'] : undefined
        const metrics = await frame.executeJavaScript(`(${measure})(${JSON.stringify({ theme, ready: fixture.ready, kind: manifest.kind, viewport, floors: checkedFloors, widgetInset })})`)
        reports.push({ state, layout, theme, ...metrics })
        if (metrics.violations.some(issue => issue.type === 'preview-not-ready')) continue previewCase
        if (needsLargePrimary && metrics.minimums.primary === undefined) {
          metrics.violations.push({ type: 'missing-primary-reading', minimum: futuPrimaryFloor })
        }
        if (dataBacked && ['populated', 'unavailable'].includes(state) &&
            !(await parent(`window.packagePreviewReads[${JSON.stringify(state)}] > 0`))) {
          metrics.violations.push({ type: 'preview-data-not-read' })
          continue previewCase
        }
      }
    }
  }
  return { ok: reports.every(report => !report.violations.length), kind: manifest.kind, revision,
    source: fixturePath ? 'synthetic-fixture' : 'static-draft', zoom: window.webContents.getZoomFactor(), cases: reports }
}

const { positionals, values } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: { report: { type: 'string' } } })
const profile = mkdtempSync(path.join(tmpdir(), 'odk-package-typography-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.dock?.hide()
app.disableHardwareAcceleration()
registerUserAppScheme(protocol)
app.on('window-all-closed', () => {})
process.once('exit', () => { try { rmSync(profile, { recursive: true, force: true }) } catch {} })

let finished = false
const deadline = setTimeout(() => finish({ ok: false, error: 'Preview timed out' }), 25000)
function finish(result) {
  if (finished) return
  finished = true
  clearTimeout(deadline)
  const output = JSON.stringify(result) + '\n'
  if (values.report) {
    try { writeFileSync(values.report, output, { flag: 'wx' }) } catch (error) {
      console.error(error.message)
      app.exit(1)
      return
    }
    app.exit(result.ok ? 0 : 1)
    return
  }
  process.stdout.write(output, () => app.exit(result.ok ? 0 : 1))
}

app.whenReady().then(async () => {
  if (app.commandLine.hasSwitch('no-sandbox')) throw Error('The package preview requires Electron sandboxing')
  const window = new BrowserWindow({ show: false, width: 1120, height: 750, webPreferences: {
    contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
    session: session.fromPartition('odk-package-typography', { cache: false }),
  } })
  try { finish(await run(window, positionals)) } finally { if (!window.isDestroyed()) window.destroy() }
}).catch(error => finish({ ok: false, error: error.message }))
