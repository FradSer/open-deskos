const { app, BrowserWindow, ipcMain } = require('electron')
if (process.platform === 'darwin') app.dock.hide()
const path = require('node:path')
const { integrationURL } = require('./helpers/repo-root')
const os = require('node:os')
const assert = require('node:assert/strict')
const suppliedProfile = process.env.ODK_FUTU_FIXTURE_PROFILE
if (suppliedProfile) assert.equal(path.isAbsolute(suppliedProfile), true)
const profile = suppliedProfile || require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'odk-futu-render-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
const { fixture, publisher } = require('./helpers/futu-service')
const { installGeometryFixtures } = require('./helpers/live-fixtures')
const { DESK_PORTS } = require('../src/plugins/desk-runtime')
const { parseHomeBriefing } = require('../src/home-briefing-frame')

let win
let current
let currentHome
const scopes = []
let finishing
const timedOut = () => { void finish(1, Error('FUTU_SERVICE_TIMEOUT')) }
const timeout = setTimeout(timedOut, 45000)
installGeometryFixtures(ipcMain)
ipcMain.removeHandler('odk-futu-holdings')
ipcMain.handle('odk-futu-holdings', (event, request) => current.handlers.get('odk-futu-holdings')(event, request))
ipcMain.removeHandler('odk-personal-agent-status')
ipcMain.handle('odk-personal-agent-status', () => ({ state: 'idle', ...(currentHome ? { briefing: parseHomeBriefing(currentHome.frame) } : {}) }))
app.on('window-all-closed', () => {})

async function cleanup() {
  win?.destroy()
  const failures = []
  for (const scope of scopes.reverse()) for (const callback of scope.reverse()) {
    try { await callback() } catch (error) { failures.push(error) }
  }
  if (failures.length) throw new AggregateError(failures, 'Futu fixture cleanup failed')
}
if (!suppliedProfile) process.once('exit', () => require('node:fs').rmSync(profile, { recursive: true, force: true }))

function finish(code, error) {
  if (finishing) return finishing
  clearTimeout(timeout)
  if (error) console.error(error)
  finishing = cleanup().then(() => app.exit(code), cleanupError => { console.error(cleanupError); app.exit(1) })
  return finishing
}

app.whenReady().then(async () => {
  const timeoutAfterConnect = process.argv.includes('--timeout-after-connect')
  if (!timeoutAfterConnect) win = new BrowserWindow({ show: false, width: 1920, height: 1280, useContentSize: true, webPreferences: {
    preload: path.resolve(__dirname, '../src/preload.js'), nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true,
  } })
  const baseline = {}
  const js = source => win.webContents.executeJavaScript(source)
  for (const signed of timeoutAfterConnect ? [true] : [false, true]) {
    const scope = []
    scopes.push(scope)
    let home
    current = await fixture({ after: callback => scope.push(callback) }, signed, { onUpdate: id => {
      win?.webContents.send('odk-data-changed', [id])
      home?.invalidate()
    } })
    const peer = await publisher({ after: callback => scope.push(callback) }, current.endpoint)
    if (signed && timeoutAfterConnect) {
      assert.equal((await require('node:fs/promises').stat(current.capturedRoot)).isDirectory(), true)
      console.log(JSON.stringify({ timeoutFixture: true, signedFactory: true, root: current.root,
        storedRoot: current.capturedRoot, profile, endpoint: current.endpoint, rendererUrl: win?.webContents.getURL() || '', windows: BrowserWindow.getAllWindows().length }))
      setImmediate(timedOut)
      await new Promise(() => {})
    }
    const { HomeBriefing } = await import(integrationURL('personal-agent/src/home-briefing.mjs', __dirname))
    const { homeFactVariables, compileHomeSelection } = await import(integrationURL('personal-agent/src/home-template.mjs', __dirname))
    const snapshot = { totals: { plRatio: 0.0123 }, positions: [{ code: 'US.TEST', price: 42.5, dayRatio: -0.0234 }] }
    await peer.send({ type: 'data', snapshot, updatedAt: current.now() })
    let selections = 0
    const data = current.host.get(DESK_PORTS.data)
    home = new HomeBriefing({ now: current.now,
      list: async () => data.registry.list(), read: async id => (await data.control.dispatch({ command: 'read', readingId: id })).reading,
      generate: async ({ readings }) => {
        selections++
        return compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(readings, current.now()))
      }, publish: briefing => win?.webContents.send('odk-personal-agent-status', { state: 'idle', briefing: parseHomeBriefing(briefing) }) })
    currentHome = home
    scope.push(() => home.close())
    home.start(); await home.pending
    await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'))
    await js('window.odkShellReady')
    const refresh = () => js(`(async () => {
      await window.odkRendererRuntime.setEnabled('odk.tile.futu', false);
      await window.odkRendererRuntime.setEnabled('odk.tile.futu', true);
    })()`)
    const settled = () => js(`(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const tile = document.querySelector('[data-widget="odk.tile.futu"]');
      const box = tile.getBoundingClientRect(); const style = getComputedStyle(document.querySelector('#futu-value'));
      return { value: document.querySelector('#futu-value').textContent,
        rows: document.querySelector('#futu-rows').textContent.trim(),
        name: document.querySelector('.futu-holding')?.getAttribute('aria-label'),
        interaction: tile.dataset.interaction,
        geometry: { width: box.width, height: box.height, font: style.fontFamily, size: style.fontSize } };
    })()`)
    const sameMeasurement = percent => js(`(async () => {
      const deadline = performance.now() + 3000;
      while (document.querySelector('#futu-value')?.textContent !== ${JSON.stringify(percent)}
        || !document.querySelector('#dash-narrative')?.textContent.includes(${JSON.stringify(percent)})) {
        if (performance.now() > deadline) throw Error('Widget and Overview did not converge on the published measurement');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    })()`)
    for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
      await js(`window.odkTheme.set('${theme}')`)
      await refresh()
      const value = await settled()
      assert.equal(value.value, '+1.23%')
      assert.match(value.rows, /TEST/)
      assert.match(value.rows, /42\.50-2\.34%/)
      assert.equal(value.name, 'TEST, price 42.50, today -2.34%')
      assert.equal(value.interaction, 'display-only')
      if (signed) assert.deepEqual(value, baseline[theme])
      else baseline[theme] = value
      await sameMeasurement('+1.23%')
      current.advance(1)
      await peer.send({ type: 'data', snapshot: { ...snapshot, totals: { plRatio: -0.0456 } }, updatedAt: current.now() })
      await sameMeasurement('-4.56%')
      assert.equal(home.frame.items[0].sources[0].updatedAt, current.now())
      assert.equal((await current.read()).reading.value.todayChangePercent, -4.56)
      assert.equal(selections, 1, 'a pushed numeric update must not rerun selection')
      const evidence = process.env.ODK_OVERVIEW_SYNC_EVIDENCE
      if (evidence && signed) {
        const { capturePaintedPage } = require('./helpers/native-page-capture')
        require('node:fs').mkdirSync(evidence, { recursive: true })
        require('node:fs').writeFileSync(path.join(evidence, `overview-widget-${theme}.png`), (await capturePaintedPage(win)).toPNG())
      }
      current.advance(1)
      await peer.send({ type: 'data', snapshot, updatedAt: current.now() })
      await sameMeasurement('+1.23%')
    }
    current.advance(180001)
    await refresh()
    assert.equal(await js("document.querySelector('#futu-value').textContent"), '+1.23%')
    assert.equal(await js("document.querySelector('#futu-value').classList.contains('is-stale')"), true)
    assert.equal(await js("document.querySelector('#futu-value').getAttribute('aria-label')"), 'Stale holdings +1.23%')
    await peer.send({ type: 'data', snapshot: { positions: [], totals: {} }, updatedAt: current.now() })
    await refresh()
    assert.equal(await js("document.querySelector('#futu-detail').textContent"), 'No holdings')
    assert.equal(await js("document.querySelector('#futu-rows').children.length"), 0)
    await peer.send({ type: 'auth-required', secrets: ['fixture-secret'], updatedAt: current.now() })
    await refresh()
    assert.equal(await js("document.querySelector('#futu-detail').textContent"), 'Access required')
    await peer.send({ type: 'error', message: 'fixture-provider-error', updatedAt: current.now() })
    await refresh()
    assert.equal(await js("document.querySelector('#futu-value').textContent"), '--')
    await current.host.stop()
  }
  console.log(JSON.stringify({ ok: true, defaultAndSignedFutu: true, themes: 4, actualPublisher: true, capturedEntryAndProjection: true, overviewWidgetPushParity: true }))
}).then(() => finish(0)).catch(error => finish(1, error))
