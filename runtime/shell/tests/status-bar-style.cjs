'use strict'
const { app, BrowserWindow, ipcMain, session } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { installHomePreviewFixtures } = require('./helpers/home-preview-fixtures')
if (process.platform === 'darwin') app.dock.hide()
app.commandLine.appendSwitch('force-device-scale-factor', '1')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-status-style-'))
const evidence = process.env.ODK_TEST_SCREENSHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'odk-status-evidence-'))
fs.mkdirSync(evidence, { recursive: true })
app.setPath('userData', profile)
let win
const deadline = setTimeout(() => finish(1, Error('State Bar style timed out')), 60000)
function finish(code, error) {
  clearTimeout(deadline)
  if (error) console.error(error)
  win?.destroy()
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
  app.exit(code)
}
function capturePaintedFrame(width, height) {
  return new Promise((resolve, reject) => {
    const contents = win.webContents
    const cleanup = () => { clearTimeout(timer); contents.removeListener('paint', painted) }
    const painted = (_event, _dirty, frame) => {
      const size = frame.getSize()
      if (frame.isEmpty() || size.width !== width || size.height !== height) return
      cleanup()
      resolve(frame)
    }
    const timer = setTimeout(() => { cleanup(); reject(Error('State Bar frame did not paint')) }, 5000)
    contents.on('paint', painted)
    contents.invalidate()
  })
}
app.whenReady().then(async () => {
  const readings = []
  session.defaultSession.setPermissionRequestHandler((_window, _permission, callback) => callback(false))
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))
  installHomePreviewFixtures(ipcMain)
  win = new BrowserWindow({ show: false, frame: false, width: 1920, height: 1280, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, '../src/preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } })
  const js = expression => win.webContents.executeJavaScript(expression)
  await win.loadFile(path.join(__dirname, '../src/renderer/index.html'))
  await js('window.odkShellReady')
  await js(`window.dispatchEvent(new CustomEvent('odk-gamepad-state', { detail: { connected: true, readable: true, id: 'State Bar fixture pad' } }))`)
  const visiblePadGlyphs = `[...document.querySelectorAll('#status-bar svg[data-tabler="device-gamepad-2"]')].filter(svg=>!svg.closest('[hidden]')&&svg.getClientRects().length).length`
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    for (const [width, height, expectedHeight] of [[1920, 1280, 64], [1280, 800, 64], [960, 640, 64], [768, 1024, 68], [960, 1440, 88], [480, 854, 64], [320, 480, 64]]) {
      win.setContentSize(width, height)
      await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      await js(`(async () => {
        await odkTheme.set('${theme}');
        const deadline=performance.now()+5000;
        window.dispatchEvent(new Event('resize'));
        while(innerWidth!==${width} || innerHeight!==${height} || window.__odkGrid.width!==${width} || window.__odkGrid.height!==${height}
          || [...document.querySelectorAll('link[rel=stylesheet]')].some(link=>!link.sheet)) {
          if(performance.now()>deadline) throw Error('Viewport or theme did not settle: '+JSON.stringify({viewport:[innerWidth,innerHeight],grid:[window.__odkGrid?.width,window.__odkGrid?.height],missingStyles:[...document.querySelectorAll('link[rel=stylesheet]')].filter(link=>!link.sheet).map(link=>link.getAttribute('href'))}));
          await new Promise(resolve=>requestAnimationFrame(resolve));
        }
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })()`)
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
      const state = await js(`(() => {
        const bar = document.getElementById('status-bar');
        const rect = bar.getBoundingClientRect();
        const material = getComputedStyle(bar);
        const frost = getComputedStyle(bar,'::before');
        const tint = material.backgroundColor;
        const tintAlpha = tint.includes('/') ? parseFloat(tint.split('/').at(-1))
          : tint.startsWith('rgba(') ? parseFloat(tint.split(',').at(-1)) : 1;
        const pi = document.getElementById('sb-pi-status');
        pi.focus({preventScroll:true});
        const piRect=pi.getBoundingClientRect();
        const agentRect=document.getElementById('personal-agent').getBoundingClientRect();
        const deskRect=document.getElementById('desk-content').getBoundingClientRect();
        const widget=document.querySelector('.widget');
        const devices = bar.querySelector('button[aria-label="Open Devices"]');
        const devicesRect = devices.getBoundingClientRect();
        const devicesStyle = getComputedStyle(devices);
        const piStyle = getComputedStyle(pi);
        const framelessPeripherals = devicesStyle.borderTopWidth==='0px' && devicesStyle.backgroundImage==='none'
          && devicesStyle.backgroundColor==='rgba(0, 0, 0, 0)' && devicesStyle.boxShadow==='none'
          && devicesStyle.backdropFilter==='none' && devicesStyle.borderTopLeftRadius==='0px';
        const piCapsule = piStyle.borderTopWidth==='1px' && piStyle.borderTopStyle==='solid'
          && (piStyle.backgroundColor!=='rgba(0, 0, 0, 0)' || piStyle.backgroundImage!=='none' || piStyle.backdropFilter!=='none');
        const remoteGlyph = devices.querySelector('.sb-remote svg[data-tabler]')?.dataset.tabler || null;
        const remoteDeviceGlyphs = [...devices.querySelectorAll('svg[data-tabler^="device-"]')].length;
        const gamepadGlyphs = [...bar.querySelectorAll('svg[data-tabler="device-gamepad-2"]')].filter(svg=>!svg.closest('[hidden]')&&svg.getClientRects().length).length;
        const cornerMarkers = [...bar.querySelectorAll('#sb-net, .sb-peripheral, #sb-pad')].flatMap(node=>['::before','::after'].flatMap(pseudo=>{const content=getComputedStyle(node,pseudo).content;return ['none','normal'].includes(content)?[]:[{target:node.id||node.className,pseudo,content}]}));
        const labels = {remote:bar.querySelector('.sb-remote')?.getAttribute('aria-label'),camera:bar.querySelector('.sb-camera')?.getAttribute('aria-label'),network:bar.querySelector('#sb-net')?.getAttribute('aria-label')};
        const controls = [...bar.querySelectorAll('#sb-pad, .sb-devices, #sb-pi-status, #sb-net, .sb-time')].filter(node=>node.getClientRects().length);
        return { viewport:[innerWidth,innerHeight,devicePixelRatio], theme:document.documentElement.dataset.theme, barBottom:rect.bottom, contentHeight:document.getElementById('home-desk').getBoundingClientRect().height, remoteGlyph, remoteDeviceGlyphs, gamepadGlyphs, cornerMarkers, labels, framelessPeripherals, piCapsule,
          material: {
            borders:[material.borderTopWidth,material.borderRightWidth,material.borderBottomWidth,material.borderLeftWidth],
            radius:material.borderTopLeftRadius,background:material.backgroundImage,shadow:material.boxShadow,
            blur:material.backdropFilter,tintAlpha},
          frost: {content:frost.content,blur:frost.backdropFilter,mask:frost.maskImage,
            insets:[frost.top,frost.right,frost.bottom,frost.left],
            border:frost.borderTopWidth,radius:frost.borderTopLeftRadius,shadow:frost.boxShadow,pointer:frost.pointerEvents},
          widgetFill:getComputedStyle(document.querySelector('.widget')).backgroundImage,
          sdk:document.documentElement.dataset.liquidGlass==='sdk'&&widget.classList.contains('lg-surface'),
          sharedMaterial:getComputedStyle(bar).getPropertyValue('--odk-glass-material').trim(),
          panesCorrect:innerWidth>=640?Math.abs(deskRect.left)<1&&Math.abs(agentRect.left-deskRect.right)<1&&Math.abs(deskRect.top-agentRect.top)<1:deskRect.top>=agentRect.bottom-1,
          bodyFill:getComputedStyle(document.body).backgroundImage,
          backdropFill:getComputedStyle(document.getElementById('liquid-glass-backdrop')).backgroundImage,
          devicesTarget:devicesRect.width>=44&&devicesRect.height>=44&&devices.contains(document.elementFromPoint(devicesRect.x+devicesRect.width/2,devicesRect.y+devicesRect.height/2)),
          piHeight:piRect.height, focused:document.activeElement===pi,
          hit:pi.contains(document.elementFromPoint(piRect.x+piRect.width/2,piRect.y+piRect.height/2)),
          focusOutline:getComputedStyle(pi).outlineStyle,
          inside:controls.every(node=>{const r=node.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=rect.top&&r.bottom<=rect.bottom+1}),
          overlap:controls.some((a,i)=>controls.slice(i+1).some(b=>{const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return Math.min(x.right,y.right)-Math.max(x.left,y.left)>1&&Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>1})) };
      })()`)
      if (state.barBottom !== expectedHeight) {
        await capturePaintedFrame(width, height)
        fs.writeFileSync(path.join(evidence, `before-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG())
      }
      assert.equal(state.barBottom, expectedHeight, `${theme} ${width}: State Bar gives spare height to content`)
      assert.equal(state.contentHeight, height - expectedHeight)
      readings.push({theme,width,height,statusHeight:state.barBottom,contentHeight:state.contentHeight})
      assert.deepEqual(state.viewport, [width,height,1])
      assert.equal(state.theme, theme)
      assert.equal(state.devicesTarget, true, 'Devices retains a reachable touch target')
      assert.equal(state.framelessPeripherals, true, theme + ' ' + width + ': peripheral icons have no enclosing capsule')
      assert.equal(state.piCapsule, true, theme + ' ' + width + ': Pi status keeps its designed capsule')
      assert.equal(state.remoteGlyph, 'server', 'Remote Control must use the service glyph')
      assert.equal(state.remoteDeviceGlyphs, 0, 'Remote Control must not use a device glyph')
      assert.equal(state.gamepadGlyphs, 1, 'A connected gamepad must show one gamepad glyph')
      assert.deepEqual(state.cornerMarkers, [], 'Status icons must not draw numeric, dash, or symbolic corner badges')
      assert.ok(state.labels.remote && state.labels.camera && state.labels.network, 'Status icons retain accessible state text')
      assert.notEqual(state.labels.remote, state.labels.camera, 'Remote and Camera retain distinct accessible states')
      assert.equal(state.panesCorrect,true,'Backdrop must not displace the Agent or desk pane')
      assert.equal(state.frost.content, '""')
      assert.deepEqual(state.frost.insets, ['0px','0px','0px','0px'], 'The frost covers the full bar without an inset card')
      assert.equal(state.frost.border, '0px')
      assert.equal(state.frost.radius, '0px')
      assert.equal(state.frost.shadow, 'none')
      assert.equal(state.frost.pointer, 'none')
      assert.equal(state.frost.blur, 'blur(24px)')
      assert.notEqual(state.frost.mask, 'none', 'Frost must fade before its lower edge')
      assert.deepEqual(state.material.borders, ['0px','0px','0px','0px'])
      assert.equal(state.material.radius, '0px')
      assert.equal(state.material.shadow, 'none')
      assert.equal(state.material.background, 'none')
      assert.equal(state.material.blur, 'none')
      assert.equal(state.material.tintAlpha, 0, 'The State Bar adds no independent tint to the shared backdrop')
      assert.equal(state.inside, true, `${theme} ${width}: status readings escaped the bar`)
      assert.equal(state.overlap, false, `${theme} ${width}: status readings overlap`)
      assert.equal(state.piHeight, 44)
      assert.equal(state.focused, true)
      assert.equal(state.hit, true, 'The glass surface must not intercept the Pi button')
      assert.notEqual(state.focusOutline, 'none')
      if (theme === 'liquid-glass') {
        assert.notEqual(state.sharedMaterial,'')
        assert.equal(state.widgetFill==='none',state.sdk,'Widget fill still belongs to its existing SDK or static material')
        assert.equal(state.bodyFill, state.backdropFill, 'The desk backdrop must continue into the State Bar')
        assert.notEqual(state.bodyFill, 'none')
      }
      await js('document.activeElement.blur()')
      const frame=await capturePaintedFrame(width, height)
      const bitmap=frame.getSize()
      const backingScale=bitmap.width/width
      assert.ok(backingScale>=1&&backingScale<=2, 'Capture backing scale must be recorded without clipping')
      assert.equal(bitmap.height/height,backingScale)
      if (theme === 'liquid-glass' && width >= 960) {
        const pixels = frame.toBitmap()
        const edge = Math.round(state.barBottom * backingScale)
        const steps = [0.08,0.3,0.7,0.92].map(fraction => {
          const x = Math.round(bitmap.width * fraction)
          const above = ((edge - 1) * bitmap.width + x) * 4
          const below = (edge * bitmap.width + x) * 4
          return Math.max(...[0,1,2].map(channel => Math.abs(pixels[above+channel] - pixels[below+channel])))
        })
        assert.ok(Math.max(...steps) <= 2, `State Bar lower edge must keep a continuous backdrop: ${JSON.stringify(steps)}`)
        console.log(`PASS State Bar pixel continuity ${width}: RGB edge steps=${steps.join(',')}`)
      }
      fs.writeFileSync(path.join(evidence, `${theme}-${width}.png`), frame.toPNG())
      console.log(`PASS ${theme} ${width}: direct frost without a card, contained single row, keyboard focus; viewport=${width}x${height}, backingScale=${backingScale}`)
    }
  }
  for (const feature of [{name:'prefers-reduced-transparency',value:'reduce'}, {name:'forced-colors',value:'active'}]) {
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[feature]})
    const fallback = await js(`(() => {const bar=document.getElementById('status-bar');const surface=getComputedStyle(bar);const frost=getComputedStyle(bar,'::before');return {blur:surface.backdropFilter,frostBlur:frost.backdropFilter,frostDisplay:frost.display,fill:surface.backgroundImage,shadow:surface.boxShadow}})()`)
    assert.equal(fallback.blur, 'none')
    assert.equal(fallback.frostBlur, 'none')
    assert.equal(fallback.frostDisplay, 'none')
    assert.equal(fallback.fill, 'none')
    assert.equal(fallback.shadow, 'none')
  }
  await js(`window.dispatchEvent(new CustomEvent('odk-gamepad-state', { detail: { connected: false, readable: false, id: null } }))`)
  assert.equal(await js(visiblePadGlyphs), 0, 'No gamepad must leave no gamepad glyph')
  fs.writeFileSync(path.join(evidence, 'metrics.json'), JSON.stringify({passed:true,readings}, null, 2))
  console.log('STATUS_BAR_EVIDENCE ' + evidence)
  finish(0)
}).catch(error => finish(1, error))
