'use strict'
const { projectFutuPresentation } = require('../src/plugins/readings/futu')
const { app, BrowserWindow, ipcMain, session, nativeImage } = require('electron')
const phase = process.argv.find(argument => argument.startsWith('--navigation-phase='))?.split('=')[1]
const phases = ['continuations', 'responsive', 'glass-containment']
if (phase && !phases.includes(phase)) throw Error('Unknown navigation phase: ' + phase)
if (!phase && !process.argv.includes('--weread-compare') && !process.argv.includes('--weread-refresh')) {
  const { runFixture } = require('./helpers/electron-fixture')
  const results = phases.map(name => runFixture('widget-navigation.cjs', ['--navigation-phase=' + name], { timeout: 65000 }))
  console.log('WIDGET_NAVIGATION_PHASE_STATUS: ' + JSON.stringify(results.map(result => result.status)))
  for (const result of results) if (result.error) console.error(result.error)
  app.exit(results.every(result => result.status === 0 && !result.error && !result.signal) ? 0 : 1)
  return
}
if (process.platform === 'linux' && phase !== 'glass-containment') app.disableHardwareAcceleration()
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { capturePaintedPage } = require('./helpers/native-page-capture')
const { installHomePreviewFixtures } = require('./helpers/home-preview-fixtures')
const { createAppManagerEndpoint } = require('../src/app-manager-endpoint')
if (process.platform === 'darwin') app.dock.hide()
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-widget-navigation-'))
app.setPath('userData', profile)
let win
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-widget-polish-evidence-'))
const timeout = setTimeout(() => finish(1, Error('Widget navigation timed out')), 60000)
function finish(code, error) {
  clearTimeout(timeout)
  if (error) console.error(error)
  win?.destroy()
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
  app.exit(code)
}
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_window, _permission, callback) => callback(false))
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))
  const preview = installHomePreviewFixtures(ipcMain)
  let wereadReading, heldWeRead, wereadRequests = 0
  ipcMain.removeHandler('odk-weread-highlight')
  ipcMain.handle('odk-weread-highlight', async () => {
    wereadRequests++
    if (heldWeRead) await heldWeRead
    return wereadReading || {status:'live', highlight:preview.highlight}
  })
  const endpoint = createAppManagerEndpoint()
  let heldLaunch
  ipcMain.handle('odk-app-manager-intent', async (_event, intent) => {
    if (intent.type === 'open-app' && intent.appId === 'weather' && heldLaunch) {
      const launch = heldLaunch
      launch.calls++
      if (!await launch.gate.promise) return { ok: false, error: 'fixture-unavailable' }
    }
    return endpoint.dispatch(intent)
  })
  ipcMain.removeHandler('odk-app-manager-list')
  ipcMain.handle('odk-app-manager-list', () => endpoint.list())
  let reading = { state: 'live', snapshot: { totals: { plRatio: 0.021 }, positions: Array.from({ length: 40 }, (_, i) => ({ code: `US.STOCK${i}`, price: 10 + i, dayRatio: (i - 20) / 1000 })) } }
  ipcMain.removeHandler('odk-futu-holdings')
  ipcMain.handle('odk-futu-holdings', () => projectFutuPresentation(reading))
  win = new BrowserWindow({ show: false, width: 1920, height: 1280, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, '../src/preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } })
  win.setContentSize(1920, 1280)
  const js = source => win.webContents.executeJavaScript(source)
  await win.loadFile(path.join(__dirname, '../src/renderer/index.html'))
  await js('window.odkShellReady')
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  let touchTimestamp = Date.now() / 1000 - 60
  const touch = async (type, touchPoints) => {
    // CDP calls can complete within one clock tick on software hosts.
    // Use an ordered input timeline with a 100 ms press, as a real tap has.
    touchTimestamp += 0.1
    await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type, touchPoints, timestamp: touchTimestamp })
  }
  await js(`(async () => {
    window.until = async predicate => { const deadline = performance.now() + 5000; while (!predicate()) { if (performance.now() > deadline) throw Error('Condition timed out: ' + predicate.toString()); await new Promise(r => setTimeout(r, 20)); } };
    window.navigationInputTrace = [];
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'click', 'focusin', 'focusout']) {
      window.addEventListener(type, event => {
        navigationInputTrace.push({ type, target: event.target?.id || event.target?.className, related: event.relatedTarget?.className, pointerType: event.pointerType, pointerId: event.pointerId, x: event.clientX, y: event.clientY });
        if (navigationInputTrace.length > 20) navigationInputTrace.shift();
      }, true);
    }
    await document.fonts.ready;
    const ids = [...document.querySelectorAll('#pages-track > .page')].map(page => page.dataset.pageId);
    if (JSON.stringify(ids) !== JSON.stringify(['home', 'desk', 'reading'])) throw Error('Only three display pages belong in the desktop');
    if (document.querySelector('[data-plugin="odk.page.pi-sessions"], .page[data-page-id="pi-sessions"]')) throw Error('Pi Sessions App must not mount as a desktop page');
    if (!odkPlugins.byKind('app').some(app => app.appId === 'pi-sessions')) throw Error('Pi Sessions App registration missing');
    const tile = document.querySelector('[data-widget="odk.tile.futu"]');
    if (!tile.querySelector('button.widget-launch')) throw Error('Every Widget needs keyboard App navigation');
  })()`)
  async function capture(name) {
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const frame = await capturePaintedPage(win)
    assert.equal(frame.isEmpty(), false)
    fs.writeFileSync(path.join(evidence, name + '.png'), frame.toPNG())
  }
  if (phase === 'glass-containment') {
    const runs = []
    for (const [width, height] of [[1280, 800], [1920, 1280], [960, 640]]) {
      win.setContentSize(width, height)
      await js(`until(() => innerWidth === ${width} && innerHeight === ${height})`)
      // The resize handler applies the desk and composer widths on the next frame.
      await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
        await js(`(async () => {
          await odkTheme.set('${theme}');
          document.querySelectorAll('.dot')[1].click();
          await document.fonts.ready;
          await until(() => document.getElementById('pages-track').getAnimations().every(a => a.playState !== 'running'));
          if ('${theme}' === 'liquid-glass') await until(() => ['sdk', 'fallback'].includes(document.documentElement.dataset.liquidGlass));
        })()`)
        for (const pointer of ['mouse', 'touch']) {
          if (theme === 'liquid-glass') await js(`until(() => ['sdk', 'fallback'].includes(document.documentElement.dataset.liquidGlass))`)
          const state = await js(`(() => {
            const viewport = document.getElementById('pages-viewport').getBoundingClientRect();
            const widget = document.querySelector('[data-widget="odk.tile.hydra"]').getBoundingClientRect();
            const agent = document.getElementById('personal-agent').getBoundingClientRect();
            const header = document.querySelector('.agent-head');
            const capsule = document.querySelector('.agent-capsule');
            const composer = document.querySelector('.agent-composer').getBoundingClientRect();
            return { glass: document.documentElement.dataset.liquidGlass,
              origin: { x: widget.x + widget.width / 2, y: Math.min(widget.bottom, viewport.bottom) - Math.min(widget.height / 2, 80) },
              distance: viewport.width * .6,
              strip: { x: Math.ceil(agent.x) + 2, y: Math.ceil(viewport.y) + 20, width: 10, height: Math.min(240, Math.floor(viewport.height) - 40) },
              composer: [composer.x, composer.y, composer.width, composer.height],
              headerBackground: getComputedStyle(header).backgroundColor,
              capsule: [getComputedStyle(capsule).backgroundColor, getComputedStyle(capsule).borderTopWidth] };
          })()`)
          const before = await capturePaintedPage(win)
          if (pointer === 'mouse') await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
            type: 'mousePressed', ...state.origin, button: 'left', buttons: 1, clickCount: 1,
          })
          else await touch('touchStart', [{ ...state.origin, id: 1 }])
          for (const distance of [12, 40, .2 * state.distance, .5 * state.distance, state.distance]) {
            const point = { x: state.origin.x + distance, y: state.origin.y }
            if (pointer === 'mouse') await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
              type: 'mouseMoved', ...point, button: 'left', buttons: 1,
            })
            else await touch('touchMove', [{ ...point, id: 1 }])
          }
          assert.equal(await js(`document.getElementById('pages-track').classList.contains('dragging')`), true,
            'Native input must hold a real paging drag')
          const during = await capturePaintedPage(win)
          const prefix = `${theme}-${width}-${pointer}`
          fs.writeFileSync(path.join(evidence, prefix + '-before.png'), before.toPNG())
          fs.writeFileSync(path.join(evidence, prefix + '-drag.png'), during.toPNG())
          const oldPixels = before.crop(state.strip).toBitmap({ scaleFactor: 1 })
          const newPixels = during.crop(state.strip).toBitmap({ scaleFactor: 1 })
          let changedPixels = 0, maxChannelDelta = 0
          for (let i = 0; i < oldPixels.length; i += 4) {
            const delta = Math.max(...oldPixels.subarray(i, i + 4).map((value, channel) => Math.abs(value - newPixels[i + channel])))
            maxChannelDelta = Math.max(maxChannelDelta, delta)
            // A rebuilt SDK filter can round the unchanged gradient by 2/255.
            // The original leaked material changes these channels by 157/255.
            if (delta > 2) changedPixels++
          }
          const result = { theme, width, height, pointer, glass: state.glass, changedPixels, maxChannelDelta, strip: state.strip }
          runs.push(result)
          fs.writeFileSync(path.join(evidence, 'containment.json'), JSON.stringify({ synthetic: true, runs }, null, 2) + '\n')
          console.log('WIDGET_CONTAINMENT ' + JSON.stringify(result))
          assert.equal(changedPixels, 0, 'Paging must not paint Widget material behind Personal Agent messages: ' + prefix)
          assert.deepEqual(await js(`(() => {
            const header = document.querySelector('.agent-head'), capsule = document.querySelector('.agent-capsule');
            const composer = document.querySelector('.agent-composer').getBoundingClientRect();
            return { composer: [composer.x, composer.y, composer.width, composer.height],
              headerBackground: getComputedStyle(header).backgroundColor,
              capsule: [getComputedStyle(capsule).backgroundColor, getComputedStyle(capsule).borderTopWidth] };
          })()`), { composer: state.composer, headerBackground: state.headerBackground, capsule: state.capsule },
          'Paging preserves the transparent header, outlined capsule, and composer geometry')
          if (pointer === 'mouse') await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseReleased', x: state.origin.x + state.distance, y: state.origin.y, button: 'left', buttons: 0, clickCount: 1,
          })
          else await touch('touchEnd', [])
          await js(`(async () => {
            await until(() => document.querySelectorAll('.dot')[0].getAttribute('aria-current') === 'page');
            await until(() => document.getElementById('pages-track').getAnimations().every(a => a.playState !== 'running'));
            if ('${theme}' === 'liquid-glass' && '${state.glass}' === 'sdk') await until(() => {
              const viewport = document.getElementById('pages-viewport').getBoundingClientRect();
              return [...document.querySelectorAll('[data-page-id="home"] .widget')].filter(node => {
                const r = node.getBoundingClientRect();
                return r.left >= viewport.left && r.right <= viewport.right && r.top >= viewport.top && r.bottom <= viewport.bottom;
              }).every(node => node.classList.contains('lg-surface'));
            });
            document.querySelectorAll('.dot')[1].click();
            if ('${theme}' === 'liquid-glass' && '${state.glass}' === 'sdk') await until(() => document.querySelector('[data-widget="odk.tile.hydra"]').classList.contains('lg-surface'));
          })()`)
        }
        if (width === 960) {
          const scroll = await js(`(() => {
            document.querySelectorAll('.dot')[0].click();
            const page = document.querySelector('[data-page-id="home"]');
            page.scrollTop = 0;
            const r = page.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2, maximum: page.scrollHeight - page.clientHeight };
          })()`)
          assert.ok(scroll.maximum > 80, 'The compact fixture must require page scrolling')
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseWheel', x: scroll.x, y: scroll.y, deltaX: 0, deltaY: 80,
          })
          const afterScroll = await js(`(async () => {
            const page = document.querySelector('[data-page-id="home"]');
            await until(() => page.scrollTop > 0);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const viewport = document.getElementById('pages-viewport').getBoundingClientRect();
            return { top: page.scrollTop, glass: document.documentElement.dataset.liquidGlass,
              escaped: [...page.querySelectorAll('.lg-surface')].filter(node => {
                const r = node.getBoundingClientRect();
                return r.left < viewport.left || r.right > viewport.right || r.top < viewport.top || r.bottom > viewport.bottom;
              }).map(node => node.dataset.widget) };
          })()`)
          assert.deepEqual(afterScroll.escaped, [], 'Nested page scrolling releases glass outside the viewport')
          runs.push({ theme, width, height, pointer: 'wheel', ...afterScroll })
          fs.writeFileSync(path.join(evidence, 'containment.json'), JSON.stringify({ synthetic: true, runs }, null, 2) + '\n')
        }
      }
    }
    console.log('PASS Widget content and glass remain inside the desk during native mouse and touch paging')
    console.log('WIDGET_NAVIGATION_EVIDENCE ' + evidence)
    finish(0)
    return
  }
  async function compareWeRead(theme, variant = '', expectedCoverRatio = 3/4) {
    await js(`(async () => {
      await odkTheme.set('${theme}');
      document.querySelectorAll('.dot')[2].click();
      await until(() => [...document.querySelectorAll('link[rel=stylesheet]')].every(link => link.sheet));
      await document.fonts.ready;
      await until(() => !!document.querySelector('.weread-date')?.textContent && !document.querySelector('.weread-cover-wrap').hidden && Math.abs(document.querySelector('.widget .weread-cover').width/document.querySelector('.widget .weread-cover').height-${expectedCoverRatio})<0.01);
      document.querySelector('.widget.w-weread').scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      if (odkTheme.get()==='liquid-glass') await until(() => document.documentElement.dataset.liquidGlass==='fallback'
        || (document.documentElement.dataset.liquidGlass==='sdk' && document.querySelector('.widget.w-weread').classList.contains('lg-surface')));
    })()`)
    await capture(`${theme}${variant}-weread-widget`)
    if (theme === 'pixel') await verifyPixelCover('.widget .weread-cover', 'widget')
    const before = await js(`(() => {
      const tile = document.querySelector('.w-weread');
      const cover = tile.querySelector('.weread-cover').getBoundingClientRect();
      const properties = ['backgroundColor','backgroundImage','boxShadow','backdropFilter','borderTopWidth','borderTopStyle','borderTopColor','borderTopLeftRadius'];
      const styles = node => Object.fromEntries(properties.map(key => [key,getComputedStyle(node)[key]]));
      window.readingFrameStyles = styles;
      return {frame:styles(tile),coverRatio:cover.width/cover.height, quoteSize:parseFloat(getComputedStyle(tile.querySelector('.weread-text')).fontSize), text:tile.querySelector('.weread-text').textContent,
        metadata:['title','author','date'].map(key => {const n=tile.querySelector('.weread-'+key),s=getComputedStyle(n);return {text:n.textContent,size:parseFloat(s.fontSize),weight:s.fontWeight,color:s.color,lineHeight:s.lineHeight}})};
    })()`)
    await js(`(async () => {
      await odkAppPlatform.openApp({appId:'weread',widgetId:'odk.tile.weread',route:'reading'});
      await until(() => !!document.querySelector('.reading-book-title')?.textContent && document.querySelector('.weread-app')?.getAttribute('aria-busy')==='false' && document.querySelector('.reading-book-cover')?.complete && document.querySelector('.reading-book-cover').naturalWidth>0);
      if (odkTheme.get()==='liquid-glass') await until(() => document.documentElement.dataset.liquidGlass==='fallback' || (document.documentElement.dataset.liquidGlass==='sdk' && document.getElementById('app-view').classList.contains('lg-surface')));
    })()`)
    await capture(`${theme}${variant}-weread-app`)
    if (theme === 'pixel') await verifyPixelCover('.weread-app .weread-cover', 'app')
    const after = await js(`(() => {
      const card=document.getElementById('app-view');
      const cover=card.querySelector('.weread-cover'),box=cover.getBoundingClientRect();
      return {frame:readingFrameStyles(card),coverRatio:box.width/box.height,naturalRatio:cover.naturalWidth/cover.naturalHeight,quoteSize:parseFloat(getComputedStyle(card.querySelector('.reading-excerpt')).fontSize),text:card.querySelector('.reading-excerpt').textContent,
        metadata:[...card.querySelector('.reading-book-meta').children].map(n=>{const s=getComputedStyle(n);return {text:n.textContent,size:parseFloat(s.fontSize),weight:s.fontWeight,color:s.color,lineHeight:s.lineHeight}})};
    })()`)
    console.log('WEREAD_COMPARISON '+JSON.stringify({theme,before,after,evidence}))
    assert.deepEqual(after.frame,before.frame,theme+': WeRead App material and radius must match its Widget')
    assert.equal(after.text,before.text)
    assert.equal(await js("document.querySelector('.weread-app .reading-refresh')"),null,'WeRead must have no Refresh button')
    assert.ok(after.quoteSize>before.quoteSize,theme+': the larger App grows its excerpt independently of the Widget')
    assert.ok(after.quoteSize>=24 && after.quoteSize<=96,theme+': App primary text stays within its reading scale')
    assert.ok(Math.abs(after.coverRatio-after.naturalRatio)<0.01,'WeRead App must retain the original cover ratio')
    assert.ok(Math.abs(before.coverRatio-after.naturalRatio)<0.01,'WeRead Widget must retain the original cover ratio')
    for (let i=0;i<3;i++) {
      assert.equal(after.metadata[i].text,before.metadata[i].text)
      assert.ok(before.metadata[i].size >= (i===0?18:16),'WeRead Widget metadata must remain legible')
      assert.ok(after.metadata[i].size >= (i===0?18:16),'WeRead App metadata must remain legible')
      assert.equal(after.metadata[i].weight,before.metadata[i].weight)
      if (i>0) assert.equal(after.metadata[i].size,after.metadata[1].size,theme+': author and date share one supporting size')
      assert.equal(after.metadata[i].color,before.metadata[i].color)
    }
    await js('odkAppPlatform.closeApp()')
  }
  async function verifyPixelCover(selector, label) {
    const clip = await js(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)}), style = getComputedStyle(node);
      if (!style.filter.includes('odk-pixel-media-compact')) throw Error('WeRead cover lacks the shared Pixel filter');
      const box = node.getBoundingClientRect();
      return { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width), height: Math.ceil(box.height) };
    })()`)
    const filtered = await capturePaintedPage(win, clip)
    await js(`document.querySelector(${JSON.stringify(selector)}).style.filter = 'none'`)
    let unfiltered
    try { unfiltered = await capturePaintedPage(win, clip) }
    finally { await js(`document.querySelector(${JSON.stringify(selector)}).style.removeProperty('filter')`) }
    assert.notDeepEqual(filtered.toBitmap(), unfiltered.toBitmap(), `${label}: Pixel filter changes actual cover pixels`)
    assert.ok((await js(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).filter`)).includes('odk-pixel-media-compact'))
    fs.writeFileSync(path.join(evidence, 'pixel-'+label+'-cover.png'), filtered.toPNG())
    console.log('PASS Pixel '+label+' cover: actual filtered pixels and restored shared filter')
  }
  async function comparePortraitCover() {
    const cover=nativeImage.createFromBitmap(Buffer.from(Array(8).fill([80,160,100,255]).flat()),{width:2,height:4}).toDataURL()
    wereadReading={status:'live',highlight:{...preview.highlight,cover}}
    await js(`(async()=>{await odkRendererRuntime.setEnabled('odk.tile.weread',false);await odkRendererRuntime.setEnabled('odk.tile.weread',true)})()`)
    await compareWeRead('liquid-glass','-portrait',0.5)
    wereadReading=undefined
  }
  async function verifyWeReadRefresh() {
    await js(`(async()=>{
      await odkAppPlatform.openApp({appId:'weread',widgetId:'odk.tile.weread',route:'reading'});
      await until(()=>document.querySelector('.weread-app')?.getAttribute('aria-busy')==='false');
    })()`)
    for (const input of ['mouse','touch','keyboard']) {
      const title='Refreshed with '+input
      wereadReading={status:'live',highlight:{...preview.highlight,title}}
      let release
      heldWeRead = new Promise(resolve => { release = resolve })
      const before = await js(`(() => {
        const app = document.querySelector('.weread-app'), quote = app.querySelector('.weread-text');
        window.retainedWeReadQuote = quote;
        return [app, app.querySelector('.weread-page-viewport'), quote].map(node => {
          const box=node.getBoundingClientRect(); return [box.x,box.y,box.width,box.height];
        });
      })()`)
      const point=await js(`(()=>{const box=document.querySelector('.weread-app .weread-text').getBoundingClientRect();return {x:box.x+12,y:box.y+12}})()`)
      if (input==='mouse') {
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point})
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point})
      } else if (input==='touch') {
        await touch('touchStart',[{...point,id:1}])
        await touch('touchEnd',[])
      } else {
        await js("document.querySelector('.weread-app').focus()")
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})
      }
      try {
        await js(`until(()=>document.querySelector('.weread-app').getAttribute('aria-busy')==='true')`)
        await js(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`)
        const pending = await js(`(() => {
          const app=document.querySelector('.weread-app');
          return [app,app.querySelector('.weread-page-viewport'),app.querySelector('.weread-text')].map(node=>{
            const box=node.getBoundingClientRect();return [box.x,box.y,box.width,box.height];
          });
        })()`)
        assert.deepEqual(pending, before, input+': pending refresh must not move the reading canvas')
        assert.equal(await js(`retainedWeReadQuote === document.querySelector('.weread-app .weread-text')`), true)
      } finally { heldWeRead = undefined; release() }
      await js(`until(()=>document.querySelector('.reading-book-title')?.textContent===${JSON.stringify(title)} && document.querySelector('.weread-app').getAttribute('aria-busy')==='false')`)
    }
    await js(`document.querySelector('.weread-app .weread-text').focus({preventScroll:true});window.retainedWeReadQuote=document.activeElement;document.querySelector('.weread-app').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));until(()=>document.querySelector('.weread-app').getAttribute('aria-busy')==='false')`)
    assert.equal(await js(`document.activeElement===retainedWeReadQuote && retainedWeReadQuote.isConnected`), true, 'unchanged refresh retains excerpt focus')
    await js('odkAppPlatform.closeApp()')
    wereadReading=undefined
    console.log('PASS WeRead content refresh: native mouse, touch, and keyboard')
  }
  async function stressWeReadApp() {
    for (const [width,height] of [[1280,800],[960,640],[480,854],[320,480]]) {
      win.setContentSize(width,height)
      for (const theme of ['instrument','pixel','border-beam','liquid-glass']) {
        for (const language of ['cjk','english']) {
          wereadReading={status:'live',highlight:{markText:language==='cjk'?'完整摘录仍然可读，所有文字都必须保留。'.repeat(100):'Keep every word readable. LongEnglishWordsRemainComplete and a second paragraph.\n'.repeat(80), cover:language==='english'?preview.highlight.cover:undefined, title:'Long English 与中文书名'.repeat(5),author:'Long Author 示例作者'.repeat(5),createTime:Date.now()/1000}}
          await js(`(async()=>{
            await odkTheme.set('${theme}');
            await odkAppPlatform.openApp({appId:'weread',widgetId:'odk.tile.weread',route:'reading'});
            await until(()=>!!document.querySelector('.reading-book-title')?.textContent && document.querySelector('.weread-app')?.getAttribute('aria-busy')==='false');
            await document.fonts.ready;
            document.getElementById('app-view').scrollIntoView({block:'center'});
          })()`)
          await capture(`${theme}-weread-long-${language}-${width}`)
          assert.equal(await js(`(() => {try {
            const card=document.getElementById('app-view'), surface=card.querySelector('.weread-app');
            const viewport=surface.querySelector('.weread-page-viewport'), bounds=viewport.getBoundingClientRect();
            for (const node of [surface, ...surface.querySelectorAll('*')]) {
              const style=getComputedStyle(node);
              if (['auto','scroll','hidden'].includes(style.overflowY) && node.textContent.trim() && !node.classList.contains('sr-only')) throw Error('WeRead text must not use a scroll view: '+node.className);
            }
            for(let node=surface.parentElement;node && node!==document.body;node=node.parentElement) {
              const s=getComputedStyle(node);
              if (['auto','scroll'].includes(s.overflowY) && node.scrollHeight>node.clientHeight+1) throw Error('WeRead ancestor must not scroll: '+node.id+' '+node.className+' '+s.overflowY);
            }
            const label=surface.querySelector('.weread-page-number').textContent;
            if(!/^Page 1 of [0-9]+$/.test(label) || Number(label.split(' of ')[1])<2) throw Error('Long reading needs named pages: '+label);
            const pages=Number(label.split(' of ')[1]);
            if(parseFloat(getComputedStyle(surface.querySelector('.weread-text')).fontSize)<24) throw Error('Long App readings must paginate at 24px or larger');
            for (const node of surface.querySelectorAll('.weread-text,.weread-title,.weread-author,.weread-date')) {
              if(parseFloat(getComputedStyle(node).fontSize)<14) throw Error('Unreadable text size');
              const text=node.firstChild;
              for(let index=0;index<text.length;index++) {
                const range=document.createRange();range.setStart(text,index);range.setEnd(text,index+1);
                for(const r of range.getClientRects()) {
                  const column=Math.floor((r.left-bounds.left+0.5)/bounds.width);
                  if(column<0||column>=pages||r.top<bounds.top-1||r.bottom>bounds.bottom+1||r.right>bounds.left+(column+1)*bounds.width+1) throw Error('Reading character is clipped: '+JSON.stringify({class:node.className,index,rect:r.toJSON(),bounds:bounds.toJSON(),pages}));
                }
              }
            }
            for(const button of surface.querySelectorAll('.weread-pagination button')) {
              const r=button.getBoundingClientRect();
              if(r.width<44||r.height<44||r.bottom>card.getBoundingClientRect().bottom+1) throw Error('Page target is too small or clipped');
            }
            const handle=document.querySelector('#dots .dot.active').getBoundingClientRect();
            if(handle.height<44||handle.bottom>innerHeight+1||handle.top<card.getBoundingClientRect().bottom-1) throw Error('The return handle is not visible below the reading');
            if(innerWidth<640) {
              const agent=document.getElementById('personal-agent');
              if(getComputedStyle(agent).visibility!=='hidden') throw Error('Compact background controls remain focusable');
              const backgroundControl=agent.querySelector('.agent-keys');
              if(!backgroundControl) throw Error('The current Agent keyboard control is missing');
              backgroundControl.focus();
              if(agent.contains(document.activeElement)) throw Error('Focus moved behind the compact reading');
            }
            surface.focus();
          } catch(error) {return error.stack} })()`),undefined)
          const requestsBeforePaging = wereadRequests
          const key = async (key, code) => {
            await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code})
            await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code})
          }
          await key('End',35)
          assert.equal(await js(`(() => {try {
            const surface=document.querySelector('.weread-app');
            const label=surface.querySelector('.weread-page-number').textContent;
            const numbers=label.match(/[0-9]+/g);
            if(numbers[0]!==numbers[1]) throw Error('End did not reach the final page');
            if(!surface.querySelector('.weread-pagination button:last-child').disabled) throw Error('Next remains enabled at end');
          } catch(error) {return error.stack} })()`),undefined)
          const dateOnFinalPage = await js(`(() => {
            const surface=document.querySelector('.weread-app'), viewport=surface.querySelector('.weread-page-viewport').getBoundingClientRect();
            const range=document.createRange();range.selectNodeContents(surface.querySelector('.weread-date'));
            return range.getBoundingClientRect().left>=viewport.left-1;
          })()`)
          // A final cover can occupy the page after the last metadata character.
          if (!dateOnFinalPage) await key('PageUp',33)
          assert.equal(await js(`(() => {
            const surface=document.querySelector('.weread-app'), viewport=surface.querySelector('.weread-page-viewport').getBoundingClientRect();
            const range=document.createRange();range.selectNodeContents(surface.querySelector('.weread-date'));
            const r=range.getBoundingClientRect();
            return r.left>=viewport.left-1 && r.right<=viewport.right+1 && r.top>=viewport.top-1 && r.bottom<=viewport.bottom+1;
          })()`),true,'The last metadata character must remain reachable')
          await key('Home',36)
          await key('Tab',9)
          await key('Tab',9)
          assert.equal(await js(`(() => {
            const surface=document.querySelector('.weread-app'), viewport=surface.querySelector('.weread-page-viewport');
            const bounds=viewport.getBoundingClientRect(), focused=document.activeElement;
            return surface.contains(focused) && viewport.scrollLeft===0 && viewport.scrollTop===0
              && [...focused.getClientRects()].some(r=>r.width>0 && r.height>0 && r.left<bounds.right && r.right>bounds.left && r.top<bounds.bottom && r.bottom>bounds.top);
          })()`),true,'Tab keeps a visible reading focus without scrolling the clipped viewport')
          await key('Home',36)
          await key('PageDown',34)
          assert.equal(await js("document.querySelector('.weread-page-number').textContent.startsWith('Page 2 of')"),true)
          await key('PageUp',33)
          assert.equal(await js("document.querySelector('.weread-page-number').textContent.startsWith('Page 1 of')"),true)
          const point = async selector => js(`(() => {const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
          const nextPoint = await point('.weread-pagination button:last-child')
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...nextPoint})
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...nextPoint})
          assert.equal(await js("document.querySelector('.weread-page-number').textContent.startsWith('Page 2 of')"),true)
          const previousPoint = await point('.weread-pagination button:first-child')
          await touch('touchStart',[{...previousPoint,id:1}])
          await touch('touchEnd',[])
          assert.equal(await js("document.querySelector('.weread-page-number').textContent.startsWith('Page 1 of')"),true)
          assert.equal(wereadRequests, requestsBeforePaging, 'Paging must not refresh the source')
          assert.equal(await js("odkAppPlatform.active().appId"),'weread')
          if (width===1280 && theme==='instrument' && language==='cjk') {
            const readingPoint=await point('.weread-page-viewport')
            await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',deltaX:0,deltaY:400,...readingPoint})
            assert.equal(await js("document.querySelector('.weread-page-number').textContent.startsWith('Page 1 of')"),true)
            assert.equal(await js("document.querySelector('.weread-page-viewport').scrollTop"),0)
            win.setContentSize(480,854)
            await js(`(async()=>{
              await odkTheme.set('pixel');
              await document.fonts.ready;
              await until(()=>{
                const surface=document.querySelector('.weread-app'),viewport=surface.querySelector('.weread-page-viewport'),content=surface.querySelector('.reading-content');
                const pages=Math.round(content.scrollWidth/viewport.clientWidth);
                return viewport.clientWidth<480 && surface.querySelector('.weread-page-number').textContent==='Page 1 of '+pages;
              });
            })()`)
            await key('End',35)
            assert.equal(await js(`(() => {
              const viewport=document.querySelector('.weread-page-viewport').getBoundingClientRect(), range=document.createRange();
              range.selectNodeContents(document.querySelector('.weread-app .weread-date'));
              const r=range.getBoundingClientRect();
              return r.left>=viewport.left-1 && r.right<=viewport.right+1 && r.bottom<=viewport.bottom+1;
            })()`),true,'Resize and theme changes retain the final reading character')
            await js("document.querySelector('.weread-app .weread-foot').focus()")
            win.setContentSize(320,480)
            await js(`until(()=>{
              const viewport=document.querySelector('.weread-page-viewport'),content=document.querySelector('.weread-app .reading-content');
              return viewport.clientWidth<320 && parseFloat(content.style.columnWidth)===viewport.clientWidth;
            })`)
            assert.equal(await js(`(() => {
              const viewport=document.querySelector('.weread-page-viewport'),bounds=viewport.getBoundingClientRect();
              const focused=document.activeElement;
              return focused.classList.contains('weread-foot') && viewport.scrollLeft===0 && viewport.scrollTop===0
                && [...focused.getClientRects()].some(r=>r.width>0 && r.height>0 && r.left<bounds.right && r.right>bounds.left && r.top<bounds.bottom && r.bottom>bounds.top);
            })()`),true,'Resize keeps already focused book details visible')
            win.setContentSize(width,height)
          }
          await js('odkAppPlatform.closeApp()')
          assert.equal(await js("getComputedStyle(document.getElementById('personal-agent')).visibility"),'visible')
        }
      }
    }
    wereadReading=undefined
    console.log('PASS WeRead App: 32 long English/CJK layouts with and without covers retain every character without scroll views')
  }
  if (process.argv.includes('--weread-refresh')) {
    await verifyWeReadRefresh()
    console.log('WIDGET_NAVIGATION_EVIDENCE '+evidence)
    finish(0)
    return
  }
  if (process.argv.includes('--weread-compare')) {
    win.setContentSize(1280,800)
    for (const theme of ['liquid-glass','instrument','pixel','border-beam']) await compareWeRead(theme)
    for (const [width,height] of [[1920,1280],[960,640],[480,854],[320,480]]) {
      win.setContentSize(width,height)
      await compareWeRead('liquid-glass','-'+width)
    }
    win.setContentSize(1280,800)
    await comparePortraitCover()
    await verifyWeReadRefresh()
    await stressWeReadApp()
    console.log('WIDGET_NAVIGATION_EVIDENCE '+evidence)
    await js("odkTheme.set('instrument')")
    finish(0)
    return
  }
  if (phase === 'continuations') {
  await js("odkTheme.set('pixel')")
  await js("document.fonts.ready")
  const widgetLaunch = '[data-widget="odk.tile.weather"] .widget-launch'
  const point = await js(`(() => {
    const button = document.querySelector(${JSON.stringify(widgetLaunch)});
    if (button.querySelector('.widget-launch-cue, svg') || button.textContent.trim()) {
      throw Error('Widget App entry must have no visible navigation prompt');
    }
    if (button.getAttribute('aria-label') !== 'Open Weather') throw Error('Widget launch must keep its accessible name');
    const rect = button.getBoundingClientRect();
    return { x:Math.round(rect.x + rect.width / 2), y:Math.round(rect.y + rect.height / 2) };
  })()`)
  const clickWidget = async (type) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type, button: 'left', clickCount: 1, ...point,
  })
  await capture('widget-launch-ready')
  heldLaunch = { gate: Promise.withResolvers(), calls: 0 }
  await clickWidget('mousePressed')
  assert.notEqual(await js(`getComputedStyle(document.querySelector(${JSON.stringify(widgetLaunch)})).backgroundColor`), 'rgba(0, 0, 0, 0)')
  await clickWidget('mouseReleased')
  await js(`until(() => document.querySelector(${JSON.stringify(widgetLaunch)}).getAttribute('aria-busy') === 'true')`)
  await capture('widget-launch-opening')
  await clickWidget('mousePressed')
  await clickWidget('mouseReleased')
  heldLaunch.gate.resolve(false)
  await js("until(() => !document.querySelector('#app-view').hidden && document.querySelector('#app-action').textContent === 'Retry')")
  await js('odkAppPlatform.closeApp()') // Drain any duplicated platform transition.
  assert.equal(heldLaunch.calls, 1)
  await capture('widget-launch-retry')
  await js("document.querySelector('#app-back').click()")
  await js(`until(() => document.activeElement === document.querySelector(${JSON.stringify(widgetLaunch)}))`)
  heldLaunch = { gate: Promise.withResolvers(), calls: 0 }
  await clickWidget('mousePressed')
  await clickWidget('mouseReleased')
  await js(`until(() => document.querySelector(${JSON.stringify(widgetLaunch)}).getAttribute('aria-busy') === 'true')`)
  await js("document.querySelectorAll('#dots .dot')[1].click()")
  await js("until(() => document.querySelectorAll('#dots .dot')[1].getAttribute('aria-current') === 'page')")
  heldLaunch.gate.resolve(true)
  await js("until(() => odkAppPlatform.active()?.appId === 'weather' && !document.getElementById('app-view').hidden)")
  await capture('widget-launch-opened')
  await js('odkAppPlatform.closeApp()')
  await js(`until(() => document.activeElement === document.querySelector(${JSON.stringify(widgetLaunch)})
    && document.querySelectorAll('#dots .dot')[0].getAttribute('aria-current') === 'page')`)
  await capture('widget-launch-returned')
  heldLaunch = null
  console.log('PASS Prompt-free Widget launch, press, delayed request, retry, and source restoration')
  const hit = await js(`(() => {
    const launch = document.querySelector('[data-widget="odk.tile.futu"] .widget-launch');
    const rect = launch.getBoundingClientRect();
    const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
    if (document.elementFromPoint(x, y) !== launch) throw Error('Widget continuation does not cover its reading');
    return { x, y };
  })()`)
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...hit })
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: 1, y: 1 })
  assert.equal(await js('document.getElementById("pages-track").classList.contains("dragging")'), false, 'Releasing outside the pager must cancel a pending tap')
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...hit })
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: hit.x - 60, y: hit.y })
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: hit.x - 60, y: hit.y })
  await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  assert.equal(await js('document.getElementById("app-view").hidden'), true, 'Paging drag must not launch an App')
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...hit })
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...hit })
  await js(`(async () => {
    await until(() => !document.getElementById('app-view').hidden && odkAppPlatform.active()?.sourceWidget === 'odk.tile.futu');
    await odkAppPlatform.closeApp();
  })()`)
  const swipeDistance = await js('document.getElementById("pages-viewport").clientWidth * 0.4')
  await touch('touchStart', [{ ...hit, id: 1 }])
  for (const fraction of [0.1, 0.3, 0.7, 1]) {
    await touch('touchMove', [{ x: hit.x - swipeDistance * fraction, y: hit.y, id: 1 }])
  }
  await touch('touchEnd', [])
  assert.equal(await js('document.querySelectorAll(".dot")[1].classList.contains("active")'), true, 'Touch swipe must survive capture transfer from its Widget button')
  assert.equal(await js('document.getElementById("app-view").hidden'), true, 'Touch paging must not launch an App')
  await js('document.querySelectorAll(".dot")[0].click()')
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    await js(`odkTheme.set('${theme}')`)
    await js(`(async () => {
      await until(() => [...document.querySelectorAll('link[rel=stylesheet]')].every(link => link.sheet));
      await document.fonts.ready;
    })()`)
    const widgetIds = await js(`[...document.querySelectorAll('#pages-track .widget')].map(tile => tile.dataset.widget)`)
    for (const widgetId of widgetIds) {
      const point = await js(`(async () => {
        const tile = document.querySelector('[data-widget="${widgetId}"]');
        const page = tile.closest('[data-page-id]');
        const pages = [...document.querySelectorAll('#pages-track > .page')];
        document.querySelectorAll('.dot')[pages.indexOf(page)].click();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const launch = tile.querySelector('.widget-launch');
        const rect = launch.getBoundingClientRect();
        const point = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
        if (document.elementFromPoint(point.x, point.y) !== launch) throw Error('Widget is not reachable: ' + tile.dataset.widget);
        return point;
      })()`)
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point })
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point })
      await js(`(async () => {
        const tile = document.querySelector('[data-widget="${widgetId}"]');
        const launch = tile.querySelector('.widget-launch');
        await until(() => !document.getElementById('app-view').hidden && odkAppPlatform.active()?.sourceWidget === tile.dataset.widget);
        const pane = document.getElementById('desk-content').getBoundingClientRect();
        const frame = document.getElementById('app-view').getBoundingClientRect();
        if (frame.left < pane.left || frame.right > pane.right || frame.width >= pane.width || frame.top < document.getElementById('status-bar').getBoundingClientRect().bottom - 1) throw Error('App card must remain inside the desk pane');
        if (getComputedStyle(tile).visibility !== 'hidden') throw Error('Widget must stay hidden behind its App: ' + JSON.stringify({ theme: odkTheme.get(), widget: tile.dataset.widget, visibility: getComputedStyle(tile).visibility }));
        if (document.getElementById('personal-agent').inert || document.getElementById('status-bar').inert) throw Error('Resident surfaces must stay usable');
        if (document.getElementById('app-view').getAttribute('aria-modal') === 'true') throw Error('Pane App is not modal');
        if (getComputedStyle(tile).borderTopStyle === 'none') throw Error('Widget outline missing');
        if (!await odkAppPlatform.closeApp()) throw Error('Close rejected: ' + tile.dataset.widget + ', info=' + document.getElementById('app-view').textContent);
        await until(() => document.activeElement === launch);
      })()`)
      // Offscreen hosts must present the restored page before a native tap.
      await win.webContents.capturePage()
      await touch('touchStart', [{ ...point, id: 1 }])
      await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await touch('touchEnd', [])
      await js(`(async () => {
        await until(() => !document.getElementById('app-view').hidden && odkAppPlatform.active()?.sourceWidget === '${widgetId}');
        await odkAppPlatform.closeApp();
        await until(() => document.activeElement === document.querySelector('[data-widget="${widgetId}"] .widget-launch'));
      })()`)
    }
    await js(`(async () => {
      const launch = document.querySelector('[data-widget="odk.tile.pomodoro"] .widget-launch');
      document.querySelectorAll('.dot')[0].click();
      launch.click();
      await until(() => !!document.getElementById('pomodoro-toggle'));
      document.getElementById('pomodoro-toggle').click();
      await odkAppPlatform.closeApp();
      await until(() => document.querySelector('[data-widget="odk.tile.pomodoro"] .pomodoro-state').textContent === 'Focusing');
      launch.click();
      await until(() => !!document.getElementById('pomodoro-toggle'));
      document.getElementById('pomodoro-toggle').click();
      await odkAppPlatform.closeApp();
      await until(() => document.querySelector('[data-widget="odk.tile.pomodoro"] .pomodoro-state').textContent === 'Paused');
      launch.click();
      await until(() => !!document.getElementById('pomodoro-reset'));
      document.getElementById('pomodoro-reset').click();
      await odkAppPlatform.closeApp();
      await until(() => document.querySelector('[data-widget="odk.tile.pomodoro"] .pomodoro-state').hidden === true && document.querySelector('[data-widget="odk.tile.pomodoro"] .ring-mmss').textContent === '25:00');
    })()`)
    console.log('PASS ' + theme + ': Pomodoro Widget follows actual App start, pause, and reset')
    await js(`document.querySelectorAll('.dot')[2].click(); document.getElementById('sb-pi-status').focus()`)
    for (const type of ['keyDown', 'char', 'keyUp']) {
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'char' ? { text: '\r' } : {}) })
    }
    await js(`(async () => {
      const launch = document.querySelector('[data-widget="odk.tile.pi-sessions"] .widget-launch');
      await until(() => document.querySelector('#pages-track .page[data-page-id="home"]').getBoundingClientRect().left === document.getElementById('pages-viewport').getBoundingClientRect().left);
      if (document.activeElement !== launch || !document.getElementById('app-view').hidden || odkAppPlatform.active()) throw Error('Status must focus the Home Widget without opening its App: ' + JSON.stringify({ activeElement: { tag: document.activeElement?.tagName, id: document.activeElement?.id, widget: document.activeElement?.closest('[data-widget]')?.dataset.widget }, appHidden: document.getElementById('app-view').hidden, activeApp: odkAppPlatform.active(), index: [...document.querySelectorAll('#dots .dot')].findIndex(dot => dot.classList.contains('active')), trace: navigationInputTrace }));
      if (document.getElementById('sb-pi-status').title !== 'Show Agent Sessions widget') throw Error('Status action must identify the Widget');
    })()`)
    console.log('PASS ' + theme + ': three display pages and Pi status focuses its sole Widget App entry')
    await js(`(async () => {
      document.querySelectorAll('.dot')[0].click();
      const overview = document.querySelector('#home-summary .dash');
      if (parseFloat(getComputedStyle(overview).borderTopWidth) !== 0) throw Error('Overview must stay borderless');
      if (getComputedStyle(document.getElementById('status-bar'), '::before').backdropFilter === 'none') throw Error('State Bar frost layer must be blurred');
      const tile = document.querySelector('[data-widget="odk.tile.futu"]'); tile.querySelector(".widget-launch").click();
      await until(() => document.querySelectorAll('.futu-app .futu-holding').length === 40);
      const list = document.querySelector('.futu-app .futu-holdings');
      if (list.scrollHeight <= list.clientHeight) throw Error('Complete holdings list must scroll');
      for (const [selector, minimum] of [['.reading-head h2', 24], ['.futu-toolbar label', 20], ['#futu-search', 20], ['#futu-order', 20], ['.futu-note', 20]]) {
        const size = parseFloat(getComputedStyle(document.querySelector('.futu-app ' + selector)).fontSize);
        if (size < minimum) throw Error(selector + ' is too small at the reference desk size: ' + size);
      }
      const rowStyle = getComputedStyle(list.children[1]);
      if (parseFloat(rowStyle.borderTopWidth) < 1 || rowStyle.borderTopStyle === 'none') throw Error('App holdings must retain visible row separators');
      for (const [column, selector, expected] of [[2, '.futu-price', '10.00'], [3, '.futu-pill', '-2.00%']]) {
        const heading = document.querySelector('.futu-columns > :nth-child(' + column + ')').getBoundingClientRect();
        const value = list.querySelector(selector);
        if (value.textContent !== expected) throw Error('Holding does not show the source price and return');
        if (Math.abs(heading.right - value.getBoundingClientRect().right) > 1) throw Error('Holding value does not align with its heading');
      }
      const search = document.getElementById('futu-search');
      const order = document.getElementById('futu-order');
      search.value = 'STOCK39'; search.dispatchEvent(new Event('input'));
      if (list.children.length !== 1 || !list.textContent.includes('STOCK39')) throw Error('Search must filter by symbol');
      if (document.querySelector('.futu-results').textContent !== 'Matching holdings') throw Error('Search must not expose counts');
      search.value = ''; search.dispatchEvent(new Event('input'));
      order.value = 'up-first'; order.dispatchEvent(new Event('change'));
      if (!list.firstElementChild.querySelector('.futu-pill').classList.contains('is-gain')) throw Error('Sort must group directions');
      order.value = 'symbol'; order.dispatchEvent(new Event('change'));
      list.scrollTop = 280;
      window.holdingsScroll = list.scrollTop;
      document.querySelector('.futu-app .reading-refresh').click();
      await until(() => !document.querySelector('.futu-app .reading-refresh').disabled);
      if (list.scrollTop !== window.holdingsScroll) throw Error('Refresh must preserve holdings scroll');
      list.scrollTop = list.scrollHeight;
      if (list.lastElementChild.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom + 1) throw Error('Last holding must be reachable');
      await odkAppPlatform.closeApp();
      const reading = document.querySelector('[data-page-id="reading"] .widget-grid');
      const excerpt = reading.querySelector('.w-weread');
      if (getComputedStyle(excerpt).gridColumn !== '1 / 4' || getComputedStyle(excerpt).gridRow !== '1 / 3') throw Error('WeRead must span 3x2');
    })()`)
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved',x:0,y:0})
    // Compare every source and continuation after native launches, not just Futu.
    for (const features of [[], [{name:'prefers-reduced-transparency',value:'reduce'}], [{name:'prefers-contrast',value:'more'}], [{name:'forced-colors',value:'active'}]]) {
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features})
      await js(`(async()=>{
        const frameStyle=n=>{const s=getComputedStyle(n);return [s.borderTopWidth,s.borderTopStyle,s.borderTopColor,s.borderTopLeftRadius,s.backgroundColor,s.backgroundImage,s.boxShadow,s.backdropFilter]};
        let commonFrame;
        for(const tile of document.querySelectorAll('#pages-track .widget')){
          const pages=[...document.querySelectorAll('#pages-track > .page')];
          document.querySelectorAll('.dot')[pages.indexOf(tile.closest('.page'))].click();
          document.activeElement?.blur();
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          if(odkTheme.get()==='liquid-glass') await until(()=>document.documentElement.dataset.liquidGlass==='fallback'||(document.documentElement.dataset.liquidGlass==='sdk'&&tile.classList.contains('lg-surface')));
          const assertFrame=n=>{
            const s=getComputedStyle(n),sdk=odkTheme.get()==='liquid-glass'&&document.documentElement.dataset.liquidGlass==='sdk'&&n.classList.contains('lg-surface');
            if(sdk&&(s.borderTopColor!=='rgba(0, 0, 0, 0)'||s.boxShadow!=='none'))throw Error('SDK edge has a second CSS frame: '+n.className);
            if(!sdk&&(s.borderTopWidth!=='1px'||s.borderTopStyle!=='solid'||s.borderTopColor==='rgba(0, 0, 0, 0)'))throw Error('Fallback frame missing: '+n.className);
          };
          assertFrame(tile);
          const source=frameStyle(tile);
          if(commonFrame&&JSON.stringify(source)!==JSON.stringify(commonFrame))throw Error('Widget uses a different Shell frame: '+tile.dataset.widget+JSON.stringify({source,commonFrame}));
          commonFrame=source;
          if(!await odkAppPlatform.openApp({appId:tile.dataset.openApp,widgetId:tile.dataset.widget,route:'home'}))throw Error('Frame fixture App failed to open: '+tile.dataset.widget);
          const card=document.getElementById('app-view');
          if(odkTheme.get()==='liquid-glass') await until(()=>document.documentElement.dataset.liquidGlass==='fallback'||(document.documentElement.dataset.liquidGlass==='sdk'&&card.classList.contains('lg-surface')));
          const app=frameStyle(card);
          assertFrame(card);
          if(JSON.stringify(source)!==JSON.stringify(app))throw Error('Frame mismatch '+tile.dataset.widget+': '+JSON.stringify({source,app}));
          await odkAppPlatform.closeApp();
        }
      })()`)
    }
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[]})
    await js(`(async () => { await odkAppPlatform.openApp({ appId: 'futu' }); await until(() => document.querySelectorAll('.futu-app .futu-holding').length === 40); })()`)
    await capture(`${theme}-futu`)
    await js(`(async () => { await odkAppPlatform.closeApp(); document.querySelectorAll('.dot')[2].click(); })()`)
    await capture(`${theme}-reading`)
    await compareWeRead(theme)
    await js(`document.querySelectorAll('.dot')[1].click()`)
    await capture(`${theme}-desk`)
    await js(`document.querySelectorAll('.dot')[0].click()`)
    await capture(`${theme}-home`)
    console.log(`PASS ${theme}: native mouse and touch on all Widgets, pane bounds, focus, materials, complete scrolling holdings, 3x2 reading`)
  }
  }
  if (phase === 'responsive') {
  for (const [width, height] of [[1280, 776], [960, 640], [480, 854], [320, 480]]) {
    win.setContentSize(width, height)
    await js(`window.dispatchEvent(new Event('resize'))`)
    await js(`(async () => {
      await until(() => window.__odkGrid.width === ${width} && window.__odkGrid.height === ${height});
      await odkTheme.set('instrument');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const launch = document.querySelector('[data-widget="odk.tile.futu"] .widget-launch');
      launch.scrollIntoView({ block: 'center' }); launch.focus({ preventScroll: true });
      if (document.activeElement !== launch) throw Error('Compact launch did not focus');
    })()`)
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await js(`(async () => {
      await until(() => document.querySelectorAll('.futu-app .futu-holding').length === 40);
      const frame = document.getElementById('app-view').getBoundingClientRect();
      const pane = document.getElementById('desk-content').getBoundingClientRect();
      if (frame.width >= pane.width || frame.width > innerWidth) throw Error('Compact App escaped its pane');
      for (const selector of ['.futu-toolbar label', '#futu-search', '#futu-order', '.futu-note']) {
        const node = document.querySelector('.futu-app ' + selector);
        if (parseFloat(getComputedStyle(node).fontSize) < 16) throw Error(selector + ' is below the compact body size');
      }
      const list = document.querySelector('.futu-app .futu-holdings');
      list.focus(); list.scrollTop = list.scrollHeight;
      const last = list.lastElementChild;
      if (last.querySelector('.futu-price').textContent !== '49.00' || last.querySelector('.futu-pill').textContent !== '+1.90%') throw Error('App must retain compact prices and returns');
      if ([...last.children].some(value => value.clientWidth <= 0 || value.scrollWidth > value.clientWidth + 1)) throw Error('Compact values are clipped');
      if (list.scrollWidth > list.clientWidth + 1) throw Error('Compact list overflows horizontally');
    })()`)
    await capture(`instrument-futu-${width}`)
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    assert.equal(await js('document.getElementById("app-view").hidden'), false, 'Escape cannot bypass the Widget App handle')
    await js('document.querySelector("#dots .dot.active").focus()')
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 })
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 })
    await js(`(async () => {
      await until(() => document.getElementById('app-view').hidden);
      await until(() => document.activeElement === document.querySelector('[data-widget="odk.tile.futu"] .widget-launch'));
    })()`)
    console.log(`PASS ${width}x${height}: native Enter/handle return, compact prices, returns, and scroll containment`)
  }
  for (const state of ['unconfigured', 'needs-auth', 'unavailable', 'syncing', 'live']) {
    reading = { state, snapshot: state === 'live' ? { totals: {}, positions: [] } : null }
    await js(`(async () => {
      await odkAppPlatform.openApp({ appId: 'futu' });
      document.querySelector('.futu-app .reading-refresh').click();
      await until(() => !document.querySelector('.futu-app .reading-refresh').disabled);
      if (document.querySelectorAll('.futu-app .futu-holding').length) throw Error('Missing positions must not be fabricated');
      if (!document.querySelector('.futu-app .futu-note').textContent.trim()) throw Error('Missing state label');
      await odkAppPlatform.closeApp();
    })()`)
  }
  reading = { state: 'unavailable', updatedAt: Date.now(), snapshot: { totals: { plRatio: 0.01 }, positions: Array.from({ length: 40 }, (_, i) => ({ code: 'US.' + 'LONGOPTION'.repeat(8) + i, price: i + 1, dayRatio: 0.01 })) } }
  win.setContentSize(960, 640)
  await js(`(async () => {
    await odkAppPlatform.openApp({ appId: 'futu' });
    await until(() => document.querySelectorAll('.futu-app .futu-holding').length === 40);
    const list = document.querySelector('.futu-app .futu-holdings');
    list.scrollTop = 240; const scroll = list.scrollTop;
    document.querySelector('.futu-app .reading-refresh').click();
    await until(() => !document.querySelector('.futu-app .reading-refresh').disabled);
    if (list.scrollTop !== scroll) throw Error('Stale refresh reset scroll');
    if ([...list.querySelectorAll('.futu-price, .futu-pill')].some(value => !value.clientWidth || value.scrollWidth > value.clientWidth + 1)) throw Error('Long App symbols hide prices or returns');
    if (!document.querySelector('.futu-app .futu-note').textContent.includes('Stale')) throw Error('Retained holdings must be labelled stale');
    await odkAppPlatform.closeApp();
  })()`)
  console.log('PASS stale refresh preserves scroll and long symbols retain prices and returns')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
  assert.equal(await js('getComputedStyle(document.getElementById("status-bar")).backdropFilter'), 'none')
  assert.equal(await js('getComputedStyle(document.getElementById("status-bar"), "::before").backdropFilter'), 'none')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
  console.log('PASS reduced transparency uses solid chrome')
  await js(`(async () => {
    await odkRendererRuntime.setEnabled('odk.tile.futu', false);
    if (document.querySelector('[data-widget="odk.tile.futu"]')) throw Error('Disabled Widget remains mounted');
    await odkRendererRuntime.setEnabled('odk.tile.futu', true);
    const original = odkPlugins.get('odk.tile.futu');
    await odkRendererRuntime.replace({ ...original, opensApp: undefined });
    const tile = document.querySelector('[data-widget="odk.tile.futu"]');
    if (tile.querySelectorAll('.widget-launch').length !== 1) throw Error('Replacement lost its Shell continuation');
    tile.querySelector('.widget-launch').click();
    await until(() => odkAppPlatform.active()?.appId === 'futu');
    await odkAppPlatform.closeApp();
    await odkRendererRuntime.restoreDefault('odk.tile.futu');
    if (document.querySelectorAll('[data-widget="odk.tile.futu"] .widget-launch').length !== 1) throw Error('Recovery duplicated its Shell continuation');
  })()`)
  console.log('PASS disable, replacement, and recovery preserve exactly one App continuation')
  console.log('PASS Futu empty, unconfigured, unauthorized, unavailable, and loading states')
  assert.equal(await js('document.querySelectorAll("#pages-track .widget .widget-launch").length'), 8)
  await comparePortraitCover()
  await stressWeReadApp()
  }
  console.log('WIDGET_NAVIGATION_EVIDENCE ' + evidence)
  await js("odkTheme.set('instrument')")
  finish(0)
}).catch(async error => {
  if (win && !win.isDestroyed()) {
    try { console.error('INPUT_TRACE ' + JSON.stringify(await win.webContents.executeJavaScript('window.navigationInputTrace'))) } catch {}
  }
  finish(1, error)
})
