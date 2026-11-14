/*
 * Package appearance context, end to end.
 *
 * Boots the real Shell renderer in a hidden window with an installed Widget and App.
 * Checks the host card material and the rendered appearance inside both opaque frames.
 *
 * HIDDEN ON PURPOSE: this harness must never activate a window on the desk it measures.
 */
'use strict'

const { app, BrowserWindow, ipcMain, protocol } = require('electron')
ipcMain.handle('odk-personal-agent-consumer-ready', () => ({ accepted: false }))
ipcMain.handle('odk-remote-link-state', () => ({ state: 'disconnected', sequence: 0 }))
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'odk-user-app-context-')))

const { buildUserAppDocument, USER_APP_CSP } = require('../src/user-app-content')
const { USER_APP_SCHEME_PRIVILEGES } = require('../src/user-app-system')
const { createUserAppResponse } = require('../src/user-app-protocol')
const { buildContextStyle, contextTokens, THEMES } = require('../src/user-app-context')

protocol.registerSchemesAsPrivileged([{ scheme: 'odk-user-app', privileges: USER_APP_SCHEME_PRIVILEGES }])

const REVISION = 'a'.repeat(32)
const widget = { id: 'probe', name: 'Probe', kind: 'widget', revision: REVISION, placement: { pageId: 'desk', col: '1', row: '3' } }
const interactive = { id: 'counter', name: 'Counter', kind: 'app', revision: REVISION }
const probeHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Probe</title>
<style>html{background:#000}body{margin:0;color:var(--odk-primary);font-family:var(--odk-font);font-size:var(--odk-text-label)}</style>
</head><body style="background:#000"><p id="reading" style="border-radius:var(--odk-radius-card);background:var(--odk-surface)">probe 25°C</p><img id="art" width="24" height="24" alt="Artwork" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24'%3E%3Cpath d='M0 0L24 14L0 24Z'/%3E%3C/svg%3E">
<svg id="native-icon" width="16" height="16" aria-hidden="true"><path d="M2 2h10v10H2z"/></svg>
</body></html>`
const counterHtml = probeHtml.replace('</body>', `<button id="counter">0</button>
<script>counter.onclick=()=>counter.textContent=Number(counter.textContent)+1</script></body>`)

// Value tokens the Shell and the package context must agree on. The cell-relative
// text roles are excluded on purpose: the Shell expresses them against the grid cell,
// a package against the viewport it is handed.
const SHARED_VALUE_TOKENS = [
  '--odk-bg', '--odk-surface', '--odk-elevated', '--odk-button', '--odk-stroke', '--odk-stroke-focus',
  '--odk-primary', '--odk-secondary', '--odk-secondary-strong',
  '--odk-accent-red', '--odk-accent-green', '--odk-accent-blue',
  '--odk-radius-card', '--odk-radius-pill', '--odk-status-control-h',
  '--odk-space-1', '--odk-space-2', '--odk-space-3', '--odk-space-4',
]

const fixtures = {
  'odk-opencode-go-status': { state: 'unconfigured' },
  'odk-pi-sessions': { summary: { running: 0 }, sessions: [] },
  'odk-pi-session-events': { sessions: [] },
  'odk-hydra-status': { configured: false, connected: false, nodes: [] },
  'odk-weread-highlight': { status: 'unconfigured', highlight: null },
  'odk-futu-holdings': { state: 'unconfigured' },
  'odk-weather-status': { status: 'unconfigured', place: null, current: null, daily: null, updatedAt: null, hint: 'Set ODK_WEATHER_LAT and ODK_WEATHER_LON', error: null },
  'odk-remote-publish-page-state': true,
  'odk-camera-frame': { state: 'unavailable' },
  'odk-personal-agent-status': { phase: 'idle', text: '', active: false },
  'odk-personal-agent-toggle': { ok: false, error: 'harness' },
  'odk-app-manager-list': { ok: true, apps: [] },
  'odk-app-manager-state': { ok: true, apps: [] },
  'odk-app-manager-intent': { ok: false, error: 'harness' },
  'odk-renderer-development-plugins': [],
}

const deadline = setTimeout(() => { console.error('USER_APP_CONTEXT_TIMEOUT'); app.exit(1) }, 60000)

app.whenReady().then(async () => {
  for (const [channel, value] of Object.entries(fixtures)) ipcMain.handle(channel, () => value)
  ipcMain.handle('odk-user-apps-list', () => ({ ok: true, apps: [widget, interactive] }))
  ipcMain.handle('odk-user-apps-dispatch', () => ({ ok: false, error: 'harness' }))

  const store = { getContent: async (id) => id === widget.id || id === interactive.id
    ? { ok: true, app: { id, revision: REVISION }, html: id === widget.id ? probeHtml : counterHtml }
    : { ok: false } }
  protocol.handle('odk-user-app', (request) => createUserAppResponse(request.url, store, buildUserAppDocument, USER_APP_CSP))

  const win = new BrowserWindow({ width: 1920, height: 1280, frame: false, show: false, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, '../src/preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const js = (source) => win.webContents.executeJavaScript(source)
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  async function wait(expression, label) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (await js(expression)) return
      await delay(50)
    }
    throw new Error(`Timed out waiting for ${label || expression}`)
  }

  await win.loadFile(path.join(__dirname, '../src/renderer/index.html'))
  await wait('Boolean(window.__odkGrid)', 'shell geometry')
  await wait(`document.querySelectorAll('[data-user-app-id][data-state="ready"]').length === 2`, 'both packages ready')

  const installedFrame = id => win.webContents.mainFrame.frames.find(candidate => candidate.url.includes(`/${id}/`))
  const frame = installedFrame(widget.id)
  const appFrame = installedFrame(interactive.id)
  assert.ok(frame && appFrame, 'both package frames must be mounted')
  assert.match(frame.url, /theme=/, 'the frame URL must carry the appearance')
  await appFrame.executeJavaScript('counter.click()')
  await js(`window.originalPackageFrames = [...document.querySelectorAll('.user-app-frame')]`)

  function shellTokens() {
    return js(`(() => {
      const style = getComputedStyle(document.documentElement)
      return Object.fromEntries(${JSON.stringify(SHARED_VALUE_TOKENS)}.map((name) => [name, style.getPropertyValue(name).trim()]))
    })()`)
  }

  function frameTokens(packageFrame) {
    return packageFrame.executeJavaScript(`(() => {
      const style = getComputedStyle(document.documentElement)
      const reading = getComputedStyle(document.getElementById('reading'))
      return { theme: document.documentElement.dataset.theme,
        tokens: Object.fromEntries(${JSON.stringify(SHARED_VALUE_TOKENS)}.map((name) => [name, style.getPropertyValue(name).trim()])),
        tileRadius: style.getPropertyValue('--odk-radius-tile').trim(),
        canvas: [document.documentElement, document.body].map(element => getComputedStyle(element).backgroundColor),
        readingFill: reading.backgroundColor,
        bodyFont: getComputedStyle(document.body).fontFamily,
        controlFont: document.getElementById('counter') && getComputedStyle(counter).fontFamily }
    })()`)
  }

  const frameFilters = () => frame.executeJavaScript(`(() => {
    const style = id => getComputedStyle(document.getElementById(id)).filter
    return { art: style('art'), icon: style('native-icon'), text: style('reading'),
      background: getComputedStyle(document.body).backgroundImage,
      filterReady: !!document.getElementById('odk-pixel-media-compact') }
  })()`)
  async function checkGraphics(theme) {
    const filters = await frameFilters()
    assert.equal(filters.filterReady, true)
    assert.equal(filters.background, 'none', 'the package canvas retains the host card material')
    const cardImage = await js("getComputedStyle(document.querySelector('.installed-widget')).backgroundImage")
    if (theme === 'pixel') assert.ok(cardImage.includes('conic-gradient'), 'Pixel texture belongs to the host frame')
    const shellFilter = await js("getComputedStyle(document.querySelector('.agent-avatar .bs-avatar, .agent-avatar-fallback')).filter")
    if (theme === 'pixel') {
      assert.match(filters.art, /#odk-pixel-media-compact/)
      assert.match(shellFilter, /#odk-pixel-media/)
    } else {
      assert.equal(filters.art, 'none')
      assert.equal(shellFilter, 'none')
    }
    assert.equal(filters.text, 'none')
    assert.equal(filters.icon, 'none')
  }

  const shellTheme = await js('document.documentElement.dataset.theme')
  await checkGraphics(shellTheme)
  const frameStyle = await frameTokens(frame)
  assert.equal(frameStyle.theme, shellTheme, 'the package must receive the Shell theme')
  assert.deepEqual(frameStyle.canvas,
    ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'], 'document paint must let the selected Widget material show through')
  assert.equal(frameStyle.tileRadius, await js(`getComputedStyle(document.querySelector('.installed-widget')).borderTopLeftRadius`),
    'the package must receive the tile radius its frame actually renders with')

  for (const [name, value] of Object.entries(await shellTokens())) {
    assert.equal(frameStyle.tokens[name], value, `${name} must match the Shell (${shellTheme})`)
  }

  // The face has to be the one this release serves, not the platform default.
  const faces = await frame.executeJavaScript(`(async () => {
    await document.fonts.ready
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    const width = (family) => { context.font = '400 32px ' + family; return context.measureText('25°C').width }
    const declared = getComputedStyle(document.body).fontFamily
    const family = declared.split(',')[0].replace(/["']/g, '')
    await document.fonts.load('400 32px "' + family + '"')
    return { declared, family, loaded: document.fonts.check('400 32px "' + family + '"'), appearance: width('"' + family + '"'), missing: width('"DefinitelyMissingFamilyXYZ"') }
  })()`)
  assert.match(faces.declared, /Zpix|Noto Sans SC|Montserrat/, 'the package must render in an appearance face')
  assert.equal(faces.loaded, true, `${faces.family} must be served to the frame`)
  assert.notEqual(faces.appearance, faces.missing, 'the served appearance face must load in the frame')

  // The context grants no network: a package still cannot reach a provider itself.
  assert.equal(await frame.executeJavaScript('fetch("https://example.invalid/secret").then(() => "reached", () => "blocked")'), 'blocked')

  for (const theme of THEMES) {
    await js(`odkTheme.set('${theme}')`)
    await wait(`[...document.querySelectorAll('.user-app-frame')].every(frame => frame.dataset.theme === '${theme}')`, 'frame theme notice')
    if (theme === 'border-beam' || theme === 'liquid-glass') {
      await wait(`document.querySelector('link[href="themes/${theme}.css"]')?.sheet`, `${theme} stylesheet`)
    }
    await checkGraphics(theme)
    const shell = await shellTokens()
    const cards = await js(`[...document.querySelectorAll('.installed-widget, .installed-app-card')].map(card => {
      const css = getComputedStyle(card)
      return { radius: css.borderTopLeftRadius, fill: css.backgroundColor, image: css.backgroundImage,
        beam: getComputedStyle(card, '::after').animationName, sdk: card.classList.contains('lg-surface') }
    })`)
    assert.equal(cards.length, 2, 'both surfaces must have a Shell-owned card')
    for (const [index, packageFrame] of [frame, appFrame].entries()) {
      const rendered = await frameTokens(packageFrame)
      assert.equal(rendered.theme, theme)
      assert.deepEqual(rendered.tokens, shell)
      assert.deepEqual(rendered.canvas, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
      assert.match(rendered.bodyFont, theme === 'pixel' ? /^Zpix\b/ : /Noto Sans SC/)
      if (packageFrame === appFrame) assert.equal(rendered.controlFont, rendered.bodyFont)
      const card = cards[index]
      assert.equal(card.beam, theme === 'border-beam' ? 'odk-beam-travel' : 'none')
      if (theme === 'liquid-glass') {
        assert.ok(card.sdk || card.image.includes('linear-gradient'), 'the card must display Liquid Glass or its fallback')
      } else {
        assert.equal(card.radius, theme === 'pixel' ? '0px' : '23.04px')
        assert.equal(card.fill, rendered.readingFill, 'the card and token-styled reading share the surface color')
        assert.notEqual(card.fill, 'rgb(0, 0, 0)')
      }
    }
    assert.equal(await appFrame.executeJavaScript('counter.textContent'), '1')
    assert.equal(await js(`originalPackageFrames.every(frame => frame.isConnected)`), true)
    assert.equal(await js(`originalPackageFrames.every(frame => frame.getAttribute('sandbox') === 'allow-scripts')`), true)
  }

  // The injected stylesheet is the same document the tokens were modelled from.
  const injected = await frame.executeJavaScript('document.getElementById("odk-package-context").textContent.length')
  assert.ok(injected > 500, 'the package document must carry the appearance sheet')
  const modelled = contextTokens('instrument')
  for (const name of SHARED_VALUE_TOKENS) assert.ok(modelled[name], `${name} must be modelled for the instrument appearance`)
  assert.match(buildContextStyle(), /\[data-theme='border-beam'\]/)

  console.log('USER_APP_CONTEXT_PASS')
  clearTimeout(deadline)
  win.destroy()
  app.exit(0)
}).catch((error) => {
  console.error(error)
  clearTimeout(deadline)
  app.exit(1)
})
