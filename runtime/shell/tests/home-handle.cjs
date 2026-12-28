'use strict'
const { app, BrowserWindow, ipcMain, session } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { installHomePreviewFixtures } = require('./helpers/home-preview-fixtures')
const { createAppManagerEndpoint } = require('../src/app-manager-endpoint')
const { matchesContentDimension } = require('../src/panel')
if (process.platform === 'darwin') app.dock.hide()
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-home-handle-'))
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-home-handle-evidence-'))
app.setPath('userData', profile)
let win
const deadline = setTimeout(() => finish(1, Error('Home handle acceptance timed out')), 90000)
function finish(code, error) {
  clearTimeout(deadline)
  if (error) console.error(error)
  win?.destroy()
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
  app.exit(code)
}
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_win, _permission, done) => done(false))
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, done) => done({ cancel: true }))
  installHomePreviewFixtures(ipcMain)
  const endpoint = createAppManagerEndpoint()
  ipcMain.handle('odk-app-manager-intent', (_event, intent) => endpoint.dispatch(intent))
  win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, '../src/preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } })
  win.setContentSize(1280, 800)
  const js = expression => win.webContents.executeJavaScript(expression)
  await win.loadFile(path.join(__dirname, '../src/renderer/index.html'))
  await js('window.odkShellReady')
  await js(`window.until = async predicate => { const end=performance.now()+5000; while(!predicate()){if(performance.now()>end)throw Error('Handle condition timed out: '+predicate);await new Promise(r=>setTimeout(r,20))} }; void 0`)
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 3 })
  const input = (method, params) => win.webContents.debugger.sendCommand(method, params)
  async function key(key, code = key) {
    const n = { Escape:27, ArrowUp:38, ArrowLeft:37, ArrowRight:39, Enter:13 }[key]
    await input('Input.dispatchKeyEvent', { type:'keyDown', key, code, windowsVirtualKeyCode:n })
    await input('Input.dispatchKeyEvent', { type:'keyUp', key, code, windowsVirtualKeyCode:n })
  }
  async function handlePoint() {
    return js(`(() => { const r=document.querySelector('#dots .dot.active').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2} })()`)
  }
  let timestamp = Date.now()/1000 - 30
  async function touch(type, points) { timestamp+=0.12; await input('Input.dispatchTouchEvent', { type, touchPoints:points, timestamp }) }
  async function swipe(dx, dy, cancel = false, origin = null) {
    const p=origin || await handlePoint()
    await touch('touchStart',[{...p,id:1}])
    for(const part of [0.25,0.5,0.75,1]) await touch('touchMove',[{x:p.x+dx*part,y:p.y+dy*part,id:1}])
    await touch(cancel?'touchCancel':'touchEnd',[])
  }
  const open = () => js(`(async()=>{document.querySelectorAll('.dot')[0].click();document.querySelector('[data-widget="odk.tile.futu"] .widget-launch').click();await until(()=>odkAppPlatform.active()?.sourceWidget==='odk.tile.futu'&&!document.getElementById('app-view').hidden);await document.fonts.ready})()`)
  const isOpen = () => js(`!document.getElementById('app-view').hidden`)
  // Sample only a visible, ready surface. Hidden Widgets release their SDK surface.
  async function visibleFrame(selector) {
    return js(`(async()=>{
      await document.fonts.ready
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      const target=document.querySelector(${JSON.stringify(selector)})
      await until(()=>{
        if(!target?.isConnected)return false
        const style=getComputedStyle(target),box=target.getBoundingClientRect()
        if(style.visibility==='hidden'||box.width<2||box.height<2)return false
        if(document.documentElement.dataset.theme!=='liquid-glass')return true
        const lifecycle=document.documentElement.dataset.liquidGlass
        if(lifecycle==='fallback')return !target.classList.contains('lg-surface')
        return lifecycle==='sdk'&&target.classList.contains('lg-surface')
          &&style.clipPath!=='none'&&Boolean(style.getPropertyValue('--lg-radius').trim())
      })
      const style=getComputedStyle(target)
      const radius=style.clipPath!=='none'&&style.getPropertyValue('--lg-radius').trim()
        ?parseFloat(style.getPropertyValue('--lg-radius'))+'px':style.borderTopLeftRadius
      return [style.borderTopWidth,style.borderTopColor,radius]
    })()`)
  }
  async function pinchCard(kind = 'inward') {
    const origin=await js(`(()=>{const r=document.querySelector('#app-view .app-body').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,span:Math.min(240,r.width*.65)}})()`)
    const points=(span,dy=0)=>[{x:origin.x-span/2,y:origin.y+dy,id:1},{x:origin.x+span/2,y:origin.y+dy,id:2}]
    await touch('touchStart',points(origin.span))
    const span=kind==='spread'?origin.span*1.15:kind==='scroll'?origin.span:origin.span*.55
    await touch('touchMove',points(span,kind==='scroll'?-70:0))
    if(kind==='third') {
      await touch('touchStart',[...points(span),{x:origin.x,y:origin.y+50,id:3}])
      await touch('touchEnd',points(span))
      await touch('touchMove',points(origin.span*.4))
    }
    await touch(kind==='cancel'?'touchCancel':'touchEnd',[])
  }
  const regressions = []
  function check(condition, message) { if (!condition) regressions.push(message) }
  // Inject a standard pad at the browser boundary. The Shell's real poller and
  // gamepad mapping must deliver B; a Remote event alone cannot prove this path.
  await js(`window.fixturePad={index:0,id:'Acceptance gamepad',connected:true,mapping:'standard',buttons:Array.from({length:17},()=>({pressed:false,value:0}))};Object.defineProperty(navigator,'getGamepads',{configurable:true,value:()=>[fixturePad]});window.dispatchEvent(new Event('gamepadconnected'))`)
  async function padB(pressed) {
    await js(`fixturePad.buttons[1]={pressed:${pressed},value:${pressed ? 1 : 0}};window.dispatchEvent(new Event('gamepadconnected'))`)
  }
  for (const theme of ['instrument','pixel','border-beam','liquid-glass']) {
    await js(`(async()=>{await odkTheme.set('${theme}');await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})()`)
    const home=await js(`(() => {const control=document.getElementById('dots'),marks=[...control.querySelectorAll('.dot')],visible=marks.filter(n=>n.getClientRects().length);const active=marks.find(n=>n.classList.contains('active')),r=active&&active.getBoundingClientRect(),bar=active&&getComputedStyle(active,'::before');return {mode:control.dataset.mode,label:control.getAttribute('aria-label'),count:visible.length,total:marks.length,height:r?.height,width:r?.width,bar:bar&&[parseFloat(bar.width),parseFloat(bar.height)],capsule:getComputedStyle(control,'::before').content!=='none'||(getComputedStyle(control).borderTopWidth==='1px'&&(getComputedStyle(control).backgroundImage!=='none'||getComputedStyle(control).backgroundColor!=='rgba(0, 0, 0, 0)')),points:marks.filter(n=>n!==active).every(n=>parseFloat(getComputedStyle(n,'::after').width)===8)}})()`)
    assert.equal(home.mode,'pages','Home must display the page controller instead of the return handle')
    assert.equal(home.label,'Page controller')
    assert.equal(home.count,home.total,'Every page marker must be visible below the Widgets')
    assert.ok(home.height>=44 && home.width>=28,JSON.stringify(home))
    assert.equal(home.capsule,false,'The page controller keeps only unframed page markers')
    assert.ok(home.bar[0]>=16 && home.bar[1]>=6 && home.bar[1]<=10,JSON.stringify(home))
    assert.equal(home.points,true,'Every other page keeps its point')
    await input('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]})
    const forced=await js(`(()=>{const n=document.querySelector('.dot.active'),s=getComputedStyle(n,'::before');return {active:matchMedia('(forced-colors: active)').matches,marker:s.backgroundColor,text:getComputedStyle(n).color,adjust:s.forcedColorAdjust}})()`)
    assert.equal(forced.active,true)
    assert.equal(forced.marker,forced.text,'The forced-colors page marker must use the contrasting control foreground')
    assert.equal(forced.adjust,'none')
    await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    fs.writeFileSync(path.join(evidence,`${theme}-forced-home.png`),(await win.webContents.capturePage()).toPNG())
    await input('Emulation.setEmulatedMedia',{features:[]})
    await swipe(-100,0)
    assert.equal(await js(`document.querySelectorAll('.dot')[1].getAttribute('aria-current')`),'page')
    await js(`document.querySelector('.dot.active').focus()`)
    await key('ArrowLeft')
    assert.equal(await js(`document.activeElement===document.querySelector('.dot.active')`),true,'Page changes must retain focus on the handle')
    const sourceFrame=await visibleFrame('[data-widget="odk.tile.futu"]')
    await open()
    const appFrame=await visibleFrame('#app-view')
    const appHandle=await js(`(()=>{const control=document.getElementById('dots'),marks=[...control.querySelectorAll('.dot')],visible=marks.filter(n=>n.getClientRects().length),active=marks.find(n=>n.classList.contains('active'));const bar=getComputedStyle(active,'::before'),r=active.getBoundingClientRect();return {mode:control.dataset.mode,label:control.getAttribute('aria-label'),count:visible.length,height:r.height,width:r.width,bar:[parseFloat(bar.width),parseFloat(bar.height)],capsule:getComputedStyle(control,'::before').content!=='none'||getComputedStyle(control).borderTopWidth!=='0px'}})()`)
    assert.equal(appHandle.mode,'handle','An open App must replace the page controller with the return handle')
    assert.equal(appHandle.label,'Home handle')
    assert.equal(appHandle.count,1,'An open App shows one return handle')
    assert.ok(appHandle.height>=44 && appHandle.width>=100,JSON.stringify(appHandle))
    assert.ok(appHandle.bar[0]>=80 && appHandle.bar[1]>=4 && appHandle.bar[1]<=6,JSON.stringify(appHandle))
    assert.equal(appHandle.capsule,false)
    assert.equal(await js(`document.getElementById('app-back').getClientRects().length`),0)
    const chrome = await js(`(()=>{const title=document.getElementById('app-title'),s=getComputedStyle(title),r=title.getBoundingClientRect();return {header:document.querySelector('#app-view > .app-header').getBoundingClientRect().height,titleHidden:s.position==='absolute'&&r.width<=1&&r.height<=1,name:title.textContent,label:document.getElementById('app-view').getAttribute('aria-labelledby')}})()`)
    check(chrome.header===0 && chrome.titleHidden, theme+': no visible Shell title or empty header')
    check(chrome.name==='Futu holdings' && chrome.label==='app-title', theme+': retained accessible App name')
    // Compare visible surfaces at the same lifecycle stage, including SDK clipping.
    const frame=await js(`(() => {const card=document.getElementById('app-view'),s=getComputedStyle(card),inner=getComputedStyle(document.querySelector('#app-runtime > *')),r=card.getBoundingClientRect(),h=document.querySelector('.dot.active').getBoundingClientRect();return {outline:s.outlineStyle,innerBorder:inner.borderTopWidth,inside:r.left>=document.getElementById('desk-content').getBoundingClientRect().left&&r.right<=innerWidth&&r.bottom<=h.top,handleHit:document.querySelector('.dot.active').contains(document.elementFromPoint(h.x+h.width/2,h.y+h.height/2))}})()`)
    assert.deepEqual(appFrame,sourceFrame,'App card frame must match its source Widget')
    assert.equal(frame.outline,'none')
    assert.equal(frame.innerBorder,'0px')
    assert.equal(frame.inside,true)
    assert.equal(frame.handleHit,true)
    await input('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]})
    const forcedRest=await js(`(()=>{const n=document.querySelector('.dot.active'),s=getComputedStyle(n,'::before');return {mode:document.getElementById('dots').dataset.mode,dragging:document.getElementById('dots').hasAttribute('data-dragging'),marker:s.backgroundColor,text:getComputedStyle(n).color,adjust:s.forcedColorAdjust}})()`)
    assert.equal(forcedRest.mode,'handle')
    assert.equal(forcedRest.dragging,false)
    assert.equal(forcedRest.marker,forcedRest.text,'Resting App return must retain its forced-colors marker')
    assert.equal(forcedRest.adjust,'none')
    const forcedOrigin=await handlePoint()
    await touch('touchStart',[{...forcedOrigin,id:1}])
    await touch('touchMove',[{x:forcedOrigin.x,y:forcedOrigin.y-24,id:1}])
    const forcedDrag=await js(`(()=>{const n=document.querySelector('.dot.active');return {dragging:document.getElementById('dots').hasAttribute('data-dragging'),marker:getComputedStyle(n,'::before').backgroundColor,text:getComputedStyle(n).color}})()`)
    assert.equal(forcedDrag.dragging,true)
    assert.equal(forcedDrag.marker,forcedDrag.text,'Active App return must retain its forced-colors marker')
    await touch('touchCancel',[])
    await input('Emulation.setEmulatedMedia',{features:[]})
    await js(`document.querySelector('#app-runtime').setAttribute('tabindex','-1');document.querySelector('#app-runtime').focus()`)
    await key('Escape')
    await js(`document.getElementById('app-back').click()`)
    assert.equal(await isOpen(),true,'Escape and hidden Back cannot bypass handle return')
    await swipe(0,-16)
    assert.equal(await isOpen(),true,'Short movement must not return')
    await swipe(65,0)
    assert.equal(await isOpen(),true,'Horizontal App handle movement must not return')
    await swipe(0,-96,true)
    assert.equal(await isOpen(),true,'Cancelled gestures must not return')
    const body=await js(`(()=>{const r=document.querySelector('.app-body').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height*.7}})()`)
    await swipe(0,-96,false,body)
    assert.equal(await isOpen(),true,'Content scrolling cannot dismiss the App')
    assert.equal(await js(`getComputedStyle(document.getElementById('app-view')).touchAction`),'pan-x pan-y')
    for (const gesture of ['scroll','spread','cancel','third']) {
      await pinchCard(gesture)
      assert.equal(await isOpen(),true,gesture+' must not dismiss an App')
    }
    const zoomBefore=await js('visualViewport.scale')
    await pinchCard()
    await js(`until(()=>document.getElementById('app-view').hidden)`)
    assert.equal(await js(`document.getElementById('dots').dataset.mode`),'pages','Returning to the source Widget restores the page controller')
    assert.equal(await js(`[...document.querySelectorAll('#dots .dot')].every(n=>n.getClientRects().length)`),true,'Returning to the source Widget restores every page marker')
    assert.equal(await js('visualViewport.scale'),zoomBefore,'Return must not leave the Shell zoomed')
    assert.equal(await js(`document.activeElement===document.querySelector('[data-widget="odk.tile.futu"] .widget-launch')`),true,'Pinch restores source Widget focus')
    await open()
    await swipe(0,-96)
    await js(`until(()=>document.getElementById('app-view').hidden)`)
    assert.equal(await js(`document.activeElement===document.querySelector('[data-widget="odk.tile.futu"] .widget-launch')`),true)
    await open()
    await js(`document.querySelector('.dot.active').focus()`)
    await key('ArrowUp')
    await js(`until(()=>document.getElementById('app-view').hidden)`)
    await open()
    await padB(true)
    await js('new Promise(r=>setTimeout(r,100))')
    check(!await isOpen(),theme+': gamepad B returns from the App')
    if (await isOpen()) await js('odkAppPlatform.closeApp()')
    else check(await js(`document.activeElement===document.querySelector('[data-widget="odk.tile.futu"] .widget-launch')`),theme+': B restores source focus')
    await open()
    await js('new Promise(r=>setTimeout(r,100))')
    check(await isOpen(),theme+': held B does not close the next App')
    await padB(false)
    win.webContents.send('odk-personal-agent-status',{state:'recording',activated:true,transcript:'',message:''})
    await js('new Promise(r=>setTimeout(r,80))')
    check(await js('!document.querySelector("#personal-agent-status")'),theme+': recording creates no popup')
    await padB(true)
    await js('until(()=>document.getElementById("app-view").hidden)')
    check(!await isOpen(),theme+': recording cannot block App return')
    await padB(false)
    win.webContents.send('odk-personal-agent-status',{state:'idle',transcript:'',message:''})
    await js('odkAppPlatform.closeApp()')
    console.log(`PASS ${theme}: page controller below the Widgets, one App return handle, swipe-only pointer return, keyboard equivalent, gamepad B, retained focus and matching card frame`)
    await js('document.activeElement.blur(); new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    fs.writeFileSync(path.join(evidence,`${theme}-home.png`),(await win.webContents.capturePage()).toPNG())
    await open()
    await js('document.activeElement.blur(); new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    fs.writeFileSync(path.join(evidence,`${theme}-app.png`),(await win.webContents.capturePage()).toPNG())
    await js(`odkAppPlatform.closeApp()`)
  }
  await js(`delete navigator.getGamepads;delete window.fixturePad;window.dispatchEvent(new Event('gamepaddisconnected'))`)
  for (const [width,height] of [[1920,1280],[960,640],[480,854],[320,480]]) {
    win.setContentSize(width,height)
    const [contentWidth, contentHeight] = win.getContentSize()
    assert.ok(matchesContentDimension(contentWidth, width), `expected width ${width}, got ${contentWidth}`)
    assert.ok(matchesContentDimension(contentHeight, height), `expected height ${height}, got ${contentHeight}`)
    await js('window.dispatchEvent(new Event("resize"))')
    await js(`until(()=>window.__odkGrid.width===${contentWidth}&&window.__odkGrid.height===${contentHeight})`)
    await open()
    await js('document.getElementById("page-center").scrollIntoView({block:"end"})')
    const bounds=await js(`(()=>{const r=document.getElementById('app-view').getBoundingClientRect(),h=document.querySelector('.dot.active').getBoundingClientRect();return {inside:r.left>=0&&r.right<=innerWidth&&r.height>100,handle:h.y>=0&&h.bottom<=innerHeight+1&&h.height===44}})()`)
    assert.equal(bounds.inside,true);assert.equal(bounds.handle,true)
    await swipe(0,-96)
    await js('until(()=>document.getElementById("app-view").hidden)')
    console.log(`PASS ${contentWidth}x${contentHeight}: reachable bottom handle and contained App card`)
  }
  assert.deepEqual(regressions, [], 'App chrome and gamepad regressions')
  console.log('HOME_HANDLE_PASS '+evidence)
  finish(0)
}).catch(error=>finish(1,error))
