const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { installGeometryFixtures } = require('./helpers/live-fixtures')

if (process.platform === 'darwin') app.dock.hide()
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-voice-input-'))
app.setPath('userData', profile)
installGeometryFixtures(ipcMain)
ipcMain.removeHandler('odk-remote-link-state')
ipcMain.handle('odk-remote-link-state', () => ({ state: 'disconnected', sequence: 0 }))
ipcMain.removeHandler('odk-personal-agent-status')
ipcMain.handle('odk-personal-agent-status', () => ({ state: 'idle' }))
// Discovery is explicitly empty through odk-renderer-development-plugins in the shared fixture.
let win, toggleCount = 0, toggleStatus, settleToggle, deferToggle = false, rejectToggle = false
const pause = () => new Promise(resolve => setTimeout(resolve, 40))
const evaluate = script => win.webContents.executeJavaScript(script)
const send = async status => { win.webContents.send('odk-personal-agent-status', status); await pause() }
const mic = async () => { win.webContents.send('odk-personal-agent-mic'); await pause() }
const timer = setTimeout(() => { console.error('Inline voice acceptance timed out'); finish(1) }, 60000)
function finish(code) {
  clearTimeout(timer); win?.destroy()
  fs.rmSync(profile, { recursive: true, force: true }); app.exit(code)
}
async function noPopup() {
  assert.deepEqual(await evaluate(`({dialog:!!document.querySelector('#personal-agent-status, .agent-panel dialog, .agent-panel [aria-modal="true"], .agent-panel [popover], .agent-command-popup'),
    blocked:[...document.body.querySelectorAll('#home-desk, #app-view, #pages-viewport, #status-bar')].some(n=>n.inert),
    legacy:typeof window.odkPersonalAgentStatus, events:window.popupEvents||0})`),
  { dialog: false, blocked: false, legacy: 'undefined', events: 0 })
}
async function firstMic() {
  for (const state of ['idle', 'error', 'unavailable']) {
    await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'))
    await send({ state, message: 'Historical reply', transcript: 'Historical input' })
    const before = toggleCount
    toggleStatus = state === 'unavailable' ? { state, activated: true } : { state: 'starting' }
    await mic()
    const deadline = Date.now() + 2000
    while (toggleCount === before && Date.now() < deadline) await pause()
    assert.equal(toggleCount, before + 1, `${state}: first MIC invokes recording control`)
    assert.equal(await evaluate(`!!document.querySelector('.agent-composer')`), true)
    await noPopup()
  }
}
async function rapidMic() {
  await send({ state: 'idle' })
  await evaluate(`window.voiceRejections=[];window.addEventListener('unhandledrejection',e=>window.voiceRejections.push(String(e.reason)))`)
  deferToggle = true; toggleStatus = null
  const before = toggleCount
  await mic(); await mic()
  assert.equal(toggleCount, before + 1, 'Pending MIC invokes only once')
  await send({ state: 'recording', cancelInput: true }); await mic()
  assert.equal(toggleCount, before + 1, 'A status cannot release a pending control receipt')
  settleToggle({ accepted: true }); await pause()
  deferToggle = false; rejectToggle = true
  await mic()
  assert.equal(toggleCount, before + 2)
  rejectToggle = false; toggleStatus = { state: 'sending' }
  await mic()
  assert.equal(toggleCount, before + 3, 'Failure permits an explicit retry')
  await send({ state: 'thinking' }); await mic()
  assert.equal(toggleCount, before + 3, 'Busy input cannot submit again')
  assert.deepEqual(await evaluate('window.voiceRejections'), [])
  await noPopup()
}
app.whenReady().then(async () => {
  ipcMain.handle('odk-personal-agent-toggle', () => {
    toggleCount++
    if (rejectToggle) throw Error('Synthetic recording control failure')
    if (toggleStatus) win.webContents.send('odk-personal-agent-status', toggleStatus)
    if (deferToggle) return new Promise(resolve => { settleToggle = resolve })
    return { accepted: toggleStatus?.state !== 'unavailable' }
  })
  ipcMain.handle('odk-personal-agent-cancel', () => { win.webContents.send('odk-personal-agent-status', { state: 'idle', cancelInput: true }); return { accepted: true } })
  win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true,
    webPreferences: { offscreen: true, preload: path.resolve(__dirname, '../src/preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  const requests = []
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => { requests.push(details.url); callback({ cancel: true }) })
  await firstMic(); await rapidMic()
  await evaluate(`window.popupEvents=0;window.addEventListener('odk-personal-agent-visibility',()=>window.popupEvents++)`)
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
    for (const [width, height] of [[1280, 800], [480, 854], [320, 480]]) {
      win.setContentSize(width, height)
      await evaluate('window.dispatchEvent(new Event("resize"))'); await pause()
      await evaluate(`document.querySelectorAll('#dots .dot')[0].focus()` )
      for (const state of ['starting', 'recording', 'sending', 'transcribing', 'thinking', 'idle', 'error', 'unavailable']) {
        await evaluate('window.priorFocus=document.activeElement')
        await send({ state, cancelInput: true })
        await noPopup()
        assert.equal(await evaluate('document.activeElement===window.priorFocus'), true, `${theme}/${width}/${state}: status preserves focus`)
      }
      await send({ state: 'recording', cancelInput: true, level: 0 })
      let previous = 0
      for (const level of [0.04, 0.25, 1]) {
        await send({ state: 'recording', cancelInput: true, level })
        const measured = await evaluate(`document.querySelector('.agent-input-level span').getBoundingClientRect().width`)
        assert.ok(measured > previous); previous = measured
      }
      assert.equal(await evaluate(`!document.querySelector('.agent-cancel').hidden && !document.querySelector('.agent-send').disabled`), true)
      await evaluate(`document.querySelector('.agent-cancel').click()`); await pause()
      assert.equal(await evaluate(`document.querySelector('.agent-cancel').hidden`), true)
      await send({ state: 'thinking' })
      await evaluate(`document.querySelectorAll('#dots .dot')[0].click();document.querySelectorAll('#dots .dot')[1].click()`)
      assert.equal(await evaluate(`document.querySelectorAll('#dots .dot')[1].getAttribute('aria-current')`), 'page', 'Voice cannot block page navigation')
      await noPopup()
    }
  }
  // The controller remains safe when the resident panel is explicitly disabled.
  await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'), { query: { disabledPlugins: 'odk.page.personal-agent' } })
  for (const state of ['starting', 'recording', 'thinking', 'idle', 'error']) { await send({ state, message: 'Synthetic result' }); await noPopup() }
  assert.deepEqual(requests, [])
  assert.equal(win.isVisible(), false)
  console.log('VOICE_INPUT_UI_PASS: no popup/focus trap/inert navigation; inline meter/cancel; MIC pending/busy/retry; four themes x three sizes; disabled-panel safety')
  finish(0)
}).catch(error => { console.error(error); finish(1) })
