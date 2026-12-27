const { app, BrowserWindow, ipcMain } = require('electron')
const nativeGpu = (process.argv.includes('--native-gpu') || (process.platform === 'linux' && process.arch === 'arm64' && require('../src/gpu-config').resolveGpuBackend() === 'mali'))
  ? require('./helpers/native-gpu').nativeGpuCheck(app) : null
if (process.platform === 'linux' && !nativeGpu) app.disableHardwareAcceleration()
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { capturePaintedPage } = require('./helpers/native-page-capture')
const { installGeometryFixtures, personalAgentIdentityScript } = require('./helpers/live-fixtures')

if (process.platform === 'darwin') app.dock.hide()
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-agent-home-'))
app.setPath('userData', profile)
installGeometryFixtures(ipcMain, { state: process.argv.includes('--overview-synthesis-only') ? 'live' : 'unavailable' })
if(process.argv.includes('--overview-synthesis-only')) {
  const endpoint=require('../src/app-manager-endpoint').createAppManagerEndpoint()
  for(const channel of ['odk-app-manager-list','odk-app-manager-state'])ipcMain.removeHandler(channel)
  ipcMain.handle('odk-app-manager-list',()=>endpoint.list())
  ipcMain.handle('odk-app-manager-state',(_event,id)=>endpoint.get(id))
  ipcMain.handle('odk-app-manager-intent',(_event,intent)=>endpoint.dispatch(intent))
}
ipcMain.removeHandler('odk-personal-agent-status')
let initial = { state: 'idle', jev: {status:'verified'}, briefing: { state: 'empty', items: [], generatedAt: Date.now(), omittedSources: 0 } }
ipcMain.handle('odk-personal-agent-status', () => initial)
let piCalls=[]
let piLogin=false
ipcMain.handle('odk-personal-agent-config',(_event,command)=>{
  piCalls.push(command.action)
  const base={providers:[{id:'fixture',name:'Fixture provider',methods:['api_key','oauth']}],models:[{provider:'fixture',id:'fixture-chat',name:'Fixture chat'}],selected:{provider:'fixture',id:'fixture-chat'},thinkingLevel:'off',thinkingLevels:['off','low'],busy:false}
  if(command.action==='login'){piLogin=true;return {...base,login:{state:'prompt',prompt:{type:'secret',message:'Enter fixture API key'}}}}
  if(command.action==='answer'){assert.equal(command.value,'synthetic-secret');piLogin=false;return {...base,login:{state:'done'}}}
  if(command.action==='cancel')piLogin=false
  return base
})
ipcMain.handle('odk-personal-agent-auth-open',()=>true)
let win
let micToggles = 0
let micAccepted = true
let micCancels = 0
let cancelAccepted = true
const stopRequests = []
ipcMain.handle('odk-personal-agent-stop-turn', (_event, id) => { stopRequests.push(id); return { sent: true } })
ipcMain.handle('odk-personal-agent-cancel', () => { micCancels++;if(cancelAccepted)publishStatus({state:'idle',cancelInput:true});return {accepted:cancelAccepted} })
let sentText = []
let sentReplyTo = []
let textAccepted = true
let textDelivery = 'refused'
let completeBeforeReceipt = false
ipcMain.handle('odk-personal-agent-text', async (_event, text, replyTo) => {
  sentText.push(text);sentReplyTo.push(replyTo)
  if (completeBeforeReceipt) {
    publishStatus({ state: 'thinking', transcript: text, message: 'Working' })
    publishStatus({ state: 'idle', transcript: text, message: 'Already completed' })
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return { accepted: textAccepted, delivery: textAccepted ? 'accepted' : textDelivery }
})
ipcMain.handle('odk-personal-agent-toggle', () => { micToggles++; return { accepted: micAccepted } })
const timeoutMs = process.platform === 'linux' && process.arch === 'arm64'
  && !process.argv.some(arg => /^--.*-only$/.test(arg) || ['--adaptive-copy', '--session-reply-legacy-host'].includes(arg))
  ? 240000 : 60000
const timer = setTimeout(() => {
  console.error(`Agent Home acceptance timed out after ${timeoutMs}ms on ${process.arch}`)
  finish(1)
}, timeoutMs)
const evaluate = async script => {
  try { return await win.webContents.executeJavaScript(script) }
  catch (error) { console.error('Agent fixture script failed:', script); throw error }
}
async function until(script, label) {
  const deadline = Date.now() + 4500
  while (Date.now() < deadline) {
    if (await evaluate(script)) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail(label)
}
async function finish(code) {
  clearTimeout(timer)
  if (nativeGpu && code === 0) {
    try { await nativeGpu(win) } catch (error) { console.error(error); code = 1 }
  }
  if (win && !win.webContents.isDestroyed() && win.webContents.debugger.isAttached()) win.webContents.debugger.detach()
  win?.destroy()
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
  app.exit(code)
}
async function capturePaintedFrame() { return (await capturePaintedPage(win)).toPNG() }
async function resize(width, height) {
  win.setContentSize(width, height)
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  })
  await evaluate(`window.dispatchEvent(new Event('resize'))`)
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (await evaluate(`innerWidth === ${width} && innerHeight === ${height} && devicePixelRatio === 1 && __odkGrid?.width === ${width} && __odkGrid?.height === ${height}`)) {
      // The first pass changes --status-h. Measure the desk again after that style reaches layout.
      await evaluate(`document.fonts.ready.then(()=>new Promise(resolve=>{window.dispatchEvent(new Event('resize'));requestAnimationFrame(()=>requestAnimationFrame(resolve))}))`)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail(`Agent viewport did not settle at ${width}x${height}`)
}
function publishStatus(frame) { win.webContents.send('odk-personal-agent-status', require('../src/personal-agent-frame').projectConversationFrame({jev:{status:'verified'},...frame})) }
async function send(briefing) {
  publishStatus({ state: 'idle', message: '', briefing })
  await evaluate(`new Promise(resolve => setTimeout(resolve, 30))`)
}
async function assertAllSourceOverview() {
  const previousView = await evaluate(`({width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme})`)
  const { HomeBriefing } = await import('../../../integrations/personal-agent/src/home-briefing.mjs')
  const { generateHomeSelection } = await import('../../../integrations/personal-agent/src/home-template.mjs')
  const { declaredSources } = await import('../../../integrations/personal-agent/tests/helpers/declared-sources.mjs')
  const { createTaskReadings } = await import('../../../integrations/personal-agent/src/producer-readings.mjs')
  const { parseHomeBriefing } = require('../src/home-briefing-frame')
  const source = (id, label, icon, value) => ({ id, label, kind: 'app', state: 'live', value,
    home: { mode: 'optional', priority: 0, icon, fields: Object.keys(value) } })
  const sources = [source('futu', 'Futu holdings', 'portfolio', { todayChangePercent: 0.02 }),
    source('weather', 'Weather', 'weather', { temperatureC: 25, condition: 'cloudy' }),
    source('pi', 'Pi sessions', 'sessions', { total: 1, sessions: [{ project: 'Desk', goal: 'Review release', state: 'waiting', activity: 'Needs input' }] }),
    source('odk.tile.hydra', 'Hydra plants', 'plants', { plants: [{ id: 1, name: 'Plant 1', soilPercent: 54.6, online: true, stale: false, soilStale: false, measuredAt: new Date().toISOString() }] }),
    source('quota', 'API quota', 'quota', { accounts: [{ name: 'Main', remainingPercent: 2 }] }),
    source('reading', 'Reading', 'reading', { title: 'A synthetic book' })]
  const task = { taskId: '00000000-0000-0000-0000-000000000001', identity: { name: 'Release agent' }, state: 'failed',
    updatedAt: new Date().toISOString(), request: 'Check the release', verification: { status: 'needs_review' } }
  const access = await declaredSources({ readings: sources, providers: [
    createTaskReadings({ list: () => ({ tasks: [task], total: 1 }), status: () => task }),
  ] })
  const seen = new Set()
  const makeBriefing = includeAll => new HomeBriefing({ list: access.list, read: access.read, publish() {},
    generate: input => generateHomeSelection(input.readings, { choose: async request => {
      for (const variable of request.variables) seen.add(variable.serviceId)
      const failed = request.variables.find(variable => variable.icon === 'tasks' && variable.text.includes('state: failed'))
      const quota = request.variables.find(variable => variable.icon === 'quota' && variable.text.includes('remaining percentage:'))
      const chosen = [failed, quota]
      if (includeAll) for (const candidate of request.variables) {
        if (candidate.displayable && !chosen.some(item => item.serviceId === candidate.serviceId)) chosen.push(candidate)
      }
      return { items: [{ sources: chosen.map(item => item.selector) }] }
    } }) })
  const partial = makeBriefing(false)
  const home = makeBriefing(true)
  try {
    await partial.refresh()
    const subset = parseHomeBriefing(partial.frame)
    assert.equal(subset.coverage.readSources, 7)
    assert.equal(subset.coverage.selectedSources, 2)
    assert.deepEqual(subset.items.flatMap(item => item.segments.map(segment => segment.icon)), ['tasks', 'quota'])
    assert.equal(seen.size, 7, 'Each service reaches the model under an anonymous identity')
    await send(subset)
    assert.equal(await evaluate("document.querySelector('#dash-narrative').textContent"), subset.items[0].text)
    await home.refresh()
    const frame = parseHomeBriefing(home.frame)
    assert.equal(frame.state, 'live')
    assert.equal(frame.coverage.readSources, 7)
    assert.equal(frame.coverage.selectedSources, 7, 'the model explicitly selected a fact from each service')
    assert.match(frame.items[0].text, /failed.*\b2\.00%/)
    assert.match(frame.items.map(item => item.text).join(' '), /Today change is \+0\.02%/)
    assert.match(frame.items.map(item => item.text).join(' '), /25\.00°C/)
    await resize(1280, 800)
    for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
      await evaluate(`(async()=>{await odkTheme.set('${theme}');await document.fonts.ready})()`)
      await send(frame)
      const result = await evaluate(`(()=>{const n=document.querySelector('#dash-narrative');return {text:n.textContent,remaining:n.querySelector('.dash-remaining[data-level="critical"]')?.textContent,coverage:n.getAttribute('aria-description'),overflow:n.scrollWidth>n.clientWidth+1}})()`)
      assert.equal(result.text, frame.items.map(item => item.text).join(' '))
      assert.equal(result.remaining, '2.00%', theme)
      assert.match(result.coverage, /Read 7 of 7/)
      assert.equal(result.overflow, false, theme)
      const captureDir=process.argv.find(arg=>arg.startsWith('--capture-dir='))?.slice('--capture-dir='.length)
      if (theme === 'pixel') fs.writeFileSync(path.join(os.tmpdir(), 'odk-overview-generated.png'), await capturePaintedFrame())
      const { compileHomeSelection, homeFactVariables, resolveHomeTemplate } = await import('../../../integrations/personal-agent/src/home-template.mjs')
      const report = source('odk.remote.audit', 'Remote Pi report', 'sessions', { report: '**Permission gap** needs repair', verification: 'reported_unverified' })
      const facts = homeFactVariables([report])
      const raw = compileHomeSelection({ items: [{ sources: [facts.findIndex(fact => fact.factId.endsWith(':report'))] }] }, facts)
      const bound = resolveHomeTemplate(raw, [report])
      await send({ state: 'live', generatedAt: Date.now(), omittedSources: 0, items: bound.items.map(item => ({ text: item.text, segments: item.segments, sources: [{ id: report.id, label: report.label, state: report.state }] })) })
      const rendered = await evaluate(`({ text: document.querySelector('#dash-narrative').textContent, strong: document.querySelector('#dash-narrative strong')?.textContent })`)
      assert.equal(rendered.strong, 'Permission gap', theme)
      assert.match(rendered.text, /reported: Permission gap needs repair/)
      assert.doesNotMatch(rendered.text, /reported_unverified|verification:/)
      const plant = sources.find(source => source.id === 'odk.tile.hydra')
      const plantFacts = homeFactVariables([plant])
      const plantRaw = compileHomeSelection({ items: [{ sources: [plantFacts.findIndex(fact => fact.factId.endsWith(':plants.0.soilPercent'))] }] }, plantFacts)
      const plantBound = resolveHomeTemplate(plantRaw, [plant])
      await send({ state: 'live', generatedAt: Date.now(), omittedSources: 0, items: plantBound.items.map(item => ({ text: item.text, segments: item.segments, sources: [{ id: plant.id, label: plant.label, state: plant.state }] })) })
      const plantRender = await evaluate(`(()=>{const n=document.querySelector('#dash-narrative');return {text:n.textContent,overflow:n.scrollWidth>n.clientWidth+1}})()`)
      assert.match(plantRender.text, /Plant 1 Soil moisture is OK at 54\.60%/, theme)
      assert.equal(plantRender.overflow, false, theme)
      if(captureDir) {
        const facts=homeFactVariables(sources)
        const selected=[facts.findIndex(fact=>fact.icon==='portfolio'),facts.findIndex(fact=>fact.factId.endsWith(':plants.0.soilPercent')),
          facts.findIndex(fact=>fact.icon==='quota'&&fact.factId.endsWith(':accounts.0.remainingPercent'))]
        assert.ok(selected.every(index=>index>=0),'The populated palette preview keeps its source facts')
        const bound=resolveHomeTemplate(compileHomeSelection({items:[{sources:selected}]},facts),sources)
        await send({state:'live',generatedAt:Date.now(),omittedSources:0,items:bound.items.map(item=>({text:item.text,segments:item.segments,sources:item.readingIds.map(id=>{const source=sources.find(source=>source.id===id);return {id,label:source.label,state:source.state}})}))})
        fs.mkdirSync(captureDir,{recursive:true})
        const bounds=await evaluate(`(()=>{const r=document.querySelector('#home-summary').getBoundingClientRect();return {x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width),height:Math.floor(r.height)}})()`)
        fs.writeFileSync(path.join(captureDir,'overview-'+theme+'.png'),(await capturePaintedPage(win,bounds)).toPNG())
      }
      {
        const paletteFrame={ state: 'live', generatedAt: Date.now(), omittedSources: 0, items: [{ text: 'API quota Main 6% remaining, Spare account 88% remaining, Critical account 2% remaining, Plant 1 dry at 8%, Plant 2 OK at 54%, Plant 3 wet at 85%, Plant 4 low at 25%, Greenhouse humidity percent: 71%, Greenhouse humidity percent: 50%, +1.20% today, -1.20% today, 0.00% today. Task failed, waiting, completed.',
          segments: [
            { text: 'API quota Main 6% remaining, Spare account 88% remaining, Critical account 2% remaining', icon: 'quota' },
            { text: 'Plant 1 dry at 8%', icon: 'plants' },
            { text: 'Plant 2 OK at 54%', icon: 'plants' },
            { text: 'Plant 3 wet at 85%', icon: 'plants' },
            { text: 'Plant 4 low at 25%', icon: 'plants' },
            { text: 'Greenhouse humidity percent: 71%, Greenhouse humidity percent: 50%', icon: 'plants' },
            { text: '+1.20% today, -1.20% today, 0.00% today', icon: 'portfolio' },
            { text: 'Task failed, waiting, completed', icon: 'tasks' },
          ], sources: [{ id: 'quota', label: 'Quota', state: 'live' }, { id: 'hydra', label: 'Hydra', state: 'live' }, { id: 'futu', label: 'Futu', state: 'live' }] }] }
        await send(paletteFrame)
        const severity = await evaluate(`(()=>{const n=document.querySelector('#dash-narrative');return {
          soilDry: n.querySelector('.dash-soil[data-status="dry"]')?.textContent,
          soilDryValue: n.querySelector('.dash-soil-value[data-status="dry"]')?.textContent,
          soilOk: n.querySelector('.dash-soil[data-status="ok"]')?.textContent,
          soilOkValue: n.querySelector('.dash-soil-value[data-status="ok"]')?.textContent,
          soilWet: n.querySelector('.dash-soil[data-status="wet"]')?.textContent,
          remainingLow: n.querySelector('.dash-remaining[data-level="low"]')?.textContent,
          remainingOk: n.querySelector('.dash-remaining[data-level="ok"]')?.textContent,
          humidityHigh: n.querySelector('.dash-humidity[data-level="high"]')?.textContent,
          humidityOk: n.querySelector('.dash-humidity[data-level="ok"]')?.textContent,
          change: n.querySelector('.dash-change[data-direction="up"]')?.textContent }})()`)
        assert.equal(severity.soilDry, 'dry', theme)
        assert.equal(severity.soilDryValue, '8%', theme)
        assert.equal(severity.soilOk, 'OK', theme)
        assert.equal(severity.soilOkValue, '54%', theme)
        assert.equal(severity.soilWet, 'wet', theme)
        assert.equal(severity.remainingLow, '6%', theme)
        assert.equal(severity.remainingOk, '88%', theme)
        assert.equal(severity.humidityHigh, '71%', theme)
        assert.equal(severity.humidityOk, '50%', theme)
        assert.equal(severity.change, '+1.20%', theme)
        const colors = await evaluate(`(()=>{const n=document.querySelector('#dash-narrative');
          const wet=n.querySelector('.dash-soil[data-status="wet"]'), okSoil=n.querySelector('.dash-soil[data-status="ok"]');
          const high=n.querySelector('.dash-humidity[data-level="high"]'), okHumidity=n.querySelector('.dash-humidity[data-level="ok"]');
          return {wet:getComputedStyle(wet).color, okSoil:getComputedStyle(okSoil).color,
            high:getComputedStyle(high).color, okHumidity:getComputedStyle(okHumidity).color}})()`)
        assert.equal(colors.wet, colors.okSoil, 'wet soil must not use a separate blue')
        assert.equal(colors.high, colors.okHumidity, 'high humidity must not use a separate blue')
        const tokens = await evaluate(`(()=>{const doc=document;
          const probe=name=>{const s=doc.createElement('span');s.style.color='var(--odk-accent-'+name+')';doc.body.append(s);const c=getComputedStyle(s).color;s.remove();return c};
          const n=doc.querySelector('#dash-narrative');
          return {red:probe('red'), green:probe('green'), blue:probe('blue'),
            dry:getComputedStyle(n.querySelector('.dash-soil[data-status="dry"]')).color,
            low:getComputedStyle(n.querySelector('.dash-soil[data-status="low"]')).color,
            ok:getComputedStyle(n.querySelector('.dash-soil[data-status="ok"]')).color,
            wet:getComputedStyle(n.querySelector('.dash-soil[data-status="wet"]')).color,
            high:getComputedStyle(n.querySelector('.dash-humidity[data-level="high"]')).color,
            quotaCritical:getComputedStyle(n.querySelector('.dash-remaining[data-level="critical"]')).color,
            quotaHealthy:getComputedStyle(n.querySelector('.dash-remaining[data-level="ok"]')).color,
            stateCritical:getComputedStyle(n.querySelector('.dash-state[data-level="critical"]')).color,
            stateWarning:getComputedStyle(n.querySelector('.dash-state[data-level="warning"]')).color,
            stateHealthy:getComputedStyle(n.querySelector('.dash-state[data-level="healthy"]')).color,
            down:getComputedStyle(n.querySelector('.dash-change[data-direction="down"]')).color,
            zero:getComputedStyle(n.querySelector('.dash-change:not([data-direction])')).color,
            primary:getComputedStyle(n.querySelector('.dash-fact')).color}})()`)
        assert.notEqual(tokens.red, tokens.green, 'Widget red and green stay distinct')
        assert.equal(tokens.dry, tokens.red, theme+' dry matches the Widget red')
        assert.equal(tokens.low, tokens.red, theme+' low matches the Widget red')
        assert.equal(tokens.ok, tokens.green, theme+' OK matches the Widget green')
        assert.equal(tokens.wet, tokens.green, theme+' wet matches the Widget green')
        assert.equal(tokens.high, tokens.green, theme+' humidity matches the Widget green')
        for(const key of ['quotaCritical','stateCritical','stateWarning','down'])assert.equal(tokens[key],tokens.red,theme+' '+key+' matches the Widget red')
        for(const key of ['quotaHealthy','stateHealthy'])assert.equal(tokens[key],tokens.green,theme+' '+key+' matches the Widget green')
        assert.equal(tokens.zero,tokens.primary,theme+' zero remains neutral')
        assert.notEqual(tokens.wet, tokens.blue, 'Overview does not apply the blue token')
        if(process.argv.includes('--overview-synthesis-only')) {
          await evaluate(`odkAppPlatform.openApp({appId:'futu'})`)
          try {
            await evaluate(`(async()=>{const deadline=performance.now()+3000;while(!document.querySelector('.futu-pill.is-loss')&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));if(!document.querySelector('.futu-pill.is-loss'))throw Error('Futu App readings unavailable')})()`)
            const parity=await evaluate(`(()=>{
              const style=document.documentElement.style,n=document.querySelector('#dash-narrative');
              const color=selector=>getComputedStyle(document.querySelector(selector)).color;
              const read=()=>({widget:color('.widget .futu-ratio.is-gain'),appGreen:color('.futu-app .futu-pill.is-gain'),appRed:color('.futu-app .futu-pill.is-loss'),
                overviewGreen:getComputedStyle(n.querySelector('.dash-change[data-direction="up"]')).color,
                overviewRed:getComputedStyle(n.querySelector('.dash-soil[data-status="dry"]')).color,
                overviewWarning:getComputedStyle(n.querySelector('.dash-remaining[data-level="low"]')).color});
              const original=read(),keys=['--odk-accent-red','--odk-accent-green'],saved=keys.map(key=>[style.getPropertyValue(key),style.getPropertyPriority(key)]);
              try {style.setProperty(keys[0],'#ee7766');style.setProperty(keys[1],'#66cc88');return {original,changed:read()}}
              finally {keys.forEach((key,i)=>saved[i][0]?style.setProperty(key,...saved[i]):style.removeProperty(key))}
            })()`)
            for(const [state,colors]of Object.entries(parity)) {
              assert.equal(colors.overviewGreen,colors.widget,theme+' '+state+' Overview and Widget gain')
              assert.equal(colors.overviewGreen,colors.appGreen,theme+' '+state+' Overview and App gain')
              assert.equal(colors.overviewRed,colors.appRed,theme+' '+state+' Overview and App loss')
              assert.equal(colors.overviewWarning,colors.appRed,theme+' '+state+' Overview warning and App loss')
            }
          } finally {await evaluate(`odkAppPlatform.closeApp()`)}
        }
        await send({...paletteFrame,state:'stale'})
        assert.equal(await evaluate(`(()=>{const n=document.querySelector('#dash-narrative');return [...n.querySelectorAll('.dash-change')].every(value=>!value.dataset.direction&&getComputedStyle(value).color===getComputedStyle(value.closest('.dash-fact')).color)})()`),true,theme+' retained portfolio values remain neutral')
        assert.equal(await evaluate(`(()=>{const n=document.querySelector('#dash-narrative');return n.scrollWidth>n.clientWidth+1})()`), false)
      }
    }
  } finally {
    partial.close()
    home.close()
    access.close()
    await resize(previousView.width, previousView.height)
    await evaluate(`odkTheme.set(${JSON.stringify(previousView.theme || 'pixel')})`)
  }
}
async function assertOverviewMarkdown() {
  const previousView = await evaluate(`({width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme})`)
  const text = '**发布** _ready_ `code` 25°C\n\n- First\n- Second [docs](https://example.test) ![alt](https://example.test/a.png) <img src=x onerror=alert(1)>'
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) for (const [width,height] of [[1280,800],[480,854],[320,480]]) {
    await resize(width,height)
    await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
    await send({ state: 'live', generatedAt: 1000, omittedSources: 0, items: [{ text, segments: [{text,icon:'weather'}], sources: [{id:'weather',label:'Weather',state:'live'}] }] })
    const result = await evaluate(`(()=>{const n=document.querySelector('#dash-narrative');return {strong:n.querySelector('strong')?.textContent,em:n.querySelector('em')?.textContent,code:n.querySelector('code')?.textContent,li:n.querySelectorAll('li').length,assets:n.querySelectorAll('img,a,script,iframe').length,temp:n.querySelector('.dash-temperature')?.textContent,change:n.querySelector('.dash-change')?.dataset.direction,text:n.textContent,overflow:n.scrollWidth>n.clientWidth+1}})()`)
    assert.equal(result.strong,'发布');assert.equal(result.em,'ready');assert.equal(result.code,'code');assert.equal(result.li,2)
    assert.equal(result.assets,0);assert.equal(result.temp,'25°C');assert.equal(result.change,undefined);assert.equal(result.overflow,false)
    assert.match(result.text,/<img src=x onerror=alert\(1\)>/)
    fs.writeFileSync(path.join(os.tmpdir(),'odk-overview-markdown-'+theme+'-'+width+'.png'),await capturePaintedFrame())
  }
  await resize(previousView.width,previousView.height)
  await evaluate(`odkTheme.set(${JSON.stringify(previousView.theme || 'pixel')})`)
}
async function assertOverviewRefreshIndicator({ ownerConversation = false } = {}) {
  const retained = {state:'idle',message:'',jev:{status:'verified'}}
  if (ownerConversation) {
    Object.assign(retained,{transcript:'What is on my desk?',message:'Your existing answer stays here.'})
    publishStatus({...retained,state:'thinking'})
    publishStatus(retained)
    await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.match(await evaluate(`document.querySelector('.agent-conversation').textContent`),/Your existing answer stays here/)
  }
  await evaluate(`window.overviewChatNodes=[...document.querySelector('.agent-conversation').children];window.overviewChatText=document.querySelector('.agent-conversation').textContent;window.overviewPresence=document.querySelector('.dash-presence')`)
  for (const theme of ['instrument','pixel','border-beam','liquid-glass']) {
    await evaluate(`window.odkTheme.set('${theme}');document.fonts.ready`)
    for (const [width,height] of [[1920,1280],[480,854],[320,480]]) {
      await resize(width,height)
      let position
      for (const state of ['empty','loading','live','stale','error','unavailable']) {
        const items=['live','stale','loading','error'].includes(state)?[{text:'Synthetic desk reading.',sources:[{id:'desk',label:'Desk',state:'live'}]}]:[]
        publishStatus({...retained,briefing:{state,items,generatedAt:1000,omittedSources:0}})
        await evaluate('new Promise(r=>setTimeout(r,30))')
        assert.equal(await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');return c.textContent===window.overviewChatText&&c.children.length===window.overviewChatNodes.length&&window.overviewChatNodes.every((n,i)=>c.children[i]===n)})()`),true,'automatic Overview refresh never appends conversation text')
        const result=await evaluate(`(()=>{const n=document.querySelector('.dash-presence'),r=n.getBoundingClientRect(),w=document.querySelector('.dash-wd').getBoundingClientRect(),s=getComputedStyle(n),spinner=getComputedStyle(n,'::after'),probe=document.createElement('span');probe.style.color='var(--odk-accent-red)';document.body.append(probe);const red=getComputedStyle(probe).color;probe.remove();return {same:n===window.overviewPresence,display:s.display,width:r.width,height:r.height,left:r.left,top:r.top,near:r.left>=w.right&&r.left-w.right<40,clearance:r.left-w.right,center:Math.abs(r.top+r.height/2-w.top-w.height/2),background:s.backgroundColor,red,animation:spinner.animationName,border:spinner.borderTopWidth,busy:document.querySelector('#dash-narrative').getAttribute('aria-busy')==='true',narrative:document.querySelector('#dash-narrative').textContent}})()`)
        assert.equal(result.same,true,'the indicator node survives refresh')
        assert.ok(result.display!=='none'&&result.width>=16&&result.height>=16&&result.clearance>=8&&result.near&&result.center<1,JSON.stringify({theme,width,state,...result}))
        if(!position)position={left:result.left,top:result.top,width:result.width,height:result.height}
        assert.deepEqual({left:result.left,top:result.top,width:result.width,height:result.height},position,'spinner keeps the dot footprint')
        if(state==='loading') {assert.equal(result.animation,'odk-overview-refresh');assert.equal(result.border,'2px');assert.equal(result.busy,true);assert.equal(result.narrative,'Synthetic desk reading.')}
        else if(['error','stale','unavailable'].includes(state)) {
          assert.equal(result.animation,'none');assert.equal(result.background,'rgba(0, 0, 0, 0)')
          assert.equal(await evaluate(`document.querySelector('.dash-presence').getAttribute('role')`),'status')
          assert.match(await evaluate(`document.querySelector('.dash-presence').getAttribute('aria-label')`),/retry|reconnect|confirm/i)
          assert.equal(result.narrative,['stale','error'].includes(state)?'Synthetic desk reading.':'')
          assert.equal(await evaluate(`document.querySelectorAll('.dash-availability').length`),0)
        } else {assert.equal(result.animation,'none');assert.equal(result.background,result.red)}
        if((width===480 || width===1920)&&['empty','loading','error'].includes(state))fs.writeFileSync(path.join(os.tmpdir(),'odk-overview-'+theme+'-'+state+'-'+width+'.png'),(await capturePaintedPage(win)).toPNG())
      }
    }
  }
  publishStatus({...retained,briefing:{state:'error',items:[],generatedAt:1000,omittedSources:0}})
  await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelector('#dash-narrative').textContent`),'')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  assert.equal(await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`),true)
  publishStatus({...retained,briefing:{state:'loading',items:[],generatedAt:1000,omittedSources:0}})
  await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.dash-presence'),'::after').animationName`),'none')
  assert.equal(await evaluate(`document.querySelector('#dash-narrative').textContent`),'Personal Agent has no new desk briefing.')
  assert.equal(await evaluate(`document.querySelector('#dash-narrative').getAttribute('aria-busy')`),'true')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]})
  assert.equal(await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`),false)
  await evaluate('delete window.overviewChatNodes;delete window.overviewChatText;delete window.overviewPresence')
  await resize(1920,1280);await evaluate("window.odkTheme.set('instrument')")
}

async function assertOptionalJudgmentStatus() {
  const count=await evaluate(`document.querySelector('.agent-conversation').children.length`)
  for(const jev of ['unavailable','disabled','auth_rejected','missing_credential','checking']) {
    publishStatus({state:'idle',jev:{status:jev},judgment:{status:'ready',provider:'model',model:'synthetic/model-v1'}})
    await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'','ordinary judgment availability does not require Jev authentication')
    assert.equal(await evaluate(`document.querySelector('.agent-jev-status')`),null,'optional provider metadata stays out of the conversation')
  }
  publishStatus({state:'idle',jev:{status:'verified'},judgment:{status:'unavailable',provider:'model'}})
  await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Connection unavailable')
  assert.equal(await evaluate(`document.querySelector('.agent-conversation').children.length`),count,'judgment status never inserts chat text')
  for(const theme of ['instrument','pixel','border-beam']) {
    await evaluate(`window.odkTheme.set('${theme}');document.fonts.ready`)
    for(const [width,height]of [[1920,1280],[480,854],[320,480]]) {
      await resize(width,height)
      publishStatus({state:'idle',jev:{status:'disabled'},judgment:{status:'ready',provider:'model',model:'synthetic/model-v1'},briefing:{state:'error',generatedAt:1,omittedSources:0,items:[{text:'2 Synthetic sessions',segments:[{text:'2 Synthetic sessions',icon:'sessions'}],sources:[{id:'synthetic.sessions',label:'Synthetic sessions',state:'live'}]}]}})
      await evaluate('new Promise(r=>setTimeout(r,20))')
      assert.match(await evaluate(`document.querySelector('#dash-narrative').textContent`),/2 Synthetic sessions/)
      const layout=await evaluate(`(()=>{const s=document.querySelector('.agent-head').getBoundingClientRect(),c=document.querySelector('.agent-conversation').getBoundingClientRect(),f=document.querySelector('.agent-composer').getBoundingClientRect();return {visible:s.top>=0&&c.top<=s.top&&s.bottom<c.bottom,conversation:c.height,composer:f.bottom,overflow:document.documentElement.scrollWidth-innerWidth}})()`)
      assert.ok(layout.visible&&layout.conversation>=40&&layout.composer<=height&&layout.overflow<=1,JSON.stringify({theme,width,...layout}))
      if(theme==='instrument'&&[1920,320].includes(width)){await evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))');fs.writeFileSync(path.join(os.tmpdir(),'odk-optional-judgment-'+width+'.png'),(await capturePaintedPage(win)).toPNG())}
    }
  }
  await resize(1920,1280)
}

async function assertJevStartupStatus() {
  const states = [['checking','Connecting…'],['verified',''],['disabled','Connection unavailable'],['missing_credential','Connection unavailable'],['auth_rejected','Connection unavailable'],['unavailable','Connection unavailable'],[undefined,'Connection unavailable']]
  const count=await evaluate(`document.querySelector('.agent-conversation').children.length`)
  for (const [status,caption] of states) {
    for (let repeat=0;repeat<2;repeat++) {
      publishStatus({state:'idle',jev:status?{status}:undefined})
      await evaluate('new Promise(r=>setTimeout(r,20))')
      assert.deepEqual(await evaluate(`({count:document.querySelectorAll('.agent-jev-status').length,caption:document.querySelector('.agent-state').textContent})`),{count:0,caption})
      if(repeat===0)await evaluate(`window.readinessCaptionNode=document.querySelector('.agent-state').firstChild`)
      else assert.equal(await evaluate(`document.querySelector('.agent-state').firstChild===window.readinessCaptionNode`),true,'replayed status preserves the same live-region text node')
    }
  }
  assert.equal(await evaluate(`document.querySelector('.agent-conversation').children.length`),count,'provider readiness never adds chat text')
  await evaluate('delete window.readinessCaptionNode')
  for(const theme of ['instrument','pixel','border-beam']){
    await resize(480,854);await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
    publishStatus({state:'idle',jev:{status:'unavailable'},judgment:{status:'ready',provider:'model',model:'synthetic/model'}})
    await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'')
    assert.equal(await evaluate(`document.querySelector('.agent-jev-status')`),null)
  }
  await resize(320,480)
  publishStatus({state:'idle',jev:{status:'checking'}});await evaluate('new Promise(r=>setTimeout(r,30))')
  const geometry=await evaluate(`(()=>{const h=document.querySelector('.agent-head').getBoundingClientRect(),list=document.querySelector('.agent-conversation'),c=list.getBoundingClientRect(),f=document.querySelector('.agent-composer').getBoundingClientRect();return {header:h.bottom,start:c.top+parseFloat(getComputedStyle(list).paddingBlockStart),height:c.height,composer:f.bottom}})()`)
  assert.ok(geometry.header<=geometry.start&&geometry.height>=40&&geometry.composer<=480,JSON.stringify(geometry))
  await resize(1920,1280);await evaluate("odkTheme.set('instrument')")
}

async function assertNotificationMessagesAreIndependent() {
  const notification = message => ({ state: 'idle', transcript: 'Question 中文', message: 'Final response', notifications: [{ id: message, message }] })
  publishStatus(notification('滴滴订单结果尚未确认'))
  publishStatus(notification('滴滴订单状态已更新'))
  await evaluate(`new Promise(r => setTimeout(r, 30))`)
  const messageLayout = await evaluate(`(() => {
    const conversation = document.querySelector('.agent-conversation')
    const replies = [...conversation.querySelectorAll('.agent-message-assistant')]
    const last = replies.slice(-2)
    return { display: getComputedStyle(conversation).display, gap: getComputedStyle(conversation).rowGap,
      texts: replies.map(node => node.querySelector('.agent-message-body').textContent),
      visibleGap: last.length === 2 ? last[1].getBoundingClientRect().top - last[0].getBoundingClientRect().bottom : 0 }
  })()`)
  assert.equal(messageLayout.display, 'grid', 'conversation lays out independent messages as separate rows')
  assert.equal(messageLayout.gap, '24px', 'conversation visibly separates independent messages')
  assert.ok(messageLayout.visibleGap >= 24, 'independent notifications have a full message gap')
  assert.deepEqual(messageLayout.texts.slice(-3), ['Final response', '滴滴订单结果尚未确认', '滴滴订单状态已更新'])
  assert.equal(await evaluate(`document.querySelectorAll('.agent-message-assistant').length`), 3, 'each notification creates one assistant message')
  publishStatus(notification('滴滴订单状态已更新'))
  await evaluate(`new Promise(r => setTimeout(r, 20))`)
  assert.equal(await evaluate(`document.querySelectorAll('.agent-message-assistant').length`), 3, 'replayed notification events do not duplicate messages')
}

async function assertSimpleConversation() {
  assert.equal(await evaluate(`document.querySelector('.agent-composer textarea').placeholder`),'Message…','compact composer uses a single short placeholder')
  assert.match(await evaluate(`document.querySelector('.agent-composer textarea').getAttribute('aria-label')`),/Personal Agent/,'accessible input label retains the agent identity')
  const source={key:'1a'.repeat(32),revision:'2b'.repeat(32),threadId:'3c'.repeat(32),machine:'Synthetic Mac',sessionId:'synthetic-session-00000000-0000-4000-8000-000000000001',project:'/synthetic/training',taskName:'中文识别训练',control:'report_only',availability:'live'}
  const item={id:'4d'.repeat(32),at:1000,text:'合成示例：**中文识别训练有新进展**，验证集 CER 降到 37.35%，检查点已保存到 `Drive`。<b>独立测试还没做</b>。',presentation:'assistant_update',sources:[source]}
  const frame={state:'idle',judgment:{status:'ready',provider:'model',model:'synthetic/test'},jev:{status:'disabled'},agents:{state:'live',tasks:[]},remote:{state:'partial',messages:[item],replies:[],heldCount:1,expiredMessages:2}}
  const child={taskId:'99999999-9999-4999-8999-999999999999',identity:{id:'synthetic-checker',name:'Synthetic design agent',avatar:'code',revision:'9'.repeat(64)},state:'running',updatedAt:new Date().toISOString()}
  publishStatus({...frame,agents:{...frame.agents,tasks:[child]}});await evaluate('new Promise(r=>setTimeout(r,30))')
  const observed=await evaluate(`(()=>{const article=document.querySelector('[data-remote-id="${item.id}"]');return {primary:article.textContent,strong:article.querySelector('strong')?.textContent,code:article.querySelector('code')?.textContent,html:!!article.querySelector('b'),details:article.querySelectorAll('details,summary').length,task:article.querySelector('.agent-session-open').textContent}})()`)
  assert.doesNotMatch(observed.primary,/Session|synthetic-session|Synthetic Mac|Report only|Source:|Revision:/)
  assert.match(observed.primary,/中文识别训练有新进展/);assert.match(observed.primary,/Reply/)
  assert.equal(observed.strong,'中文识别训练有新进展')
  assert.equal(observed.code,'Drive')
  assert.equal(observed.html,false)
  assert.equal(observed.details,0);assert.equal(observed.task,'中文识别训练')
  assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Thinking...','active child work appears in the header')
  assert.equal(await evaluate(`document.querySelector('.agent-status-dot')`),null)
  assert.equal(await evaluate(`document.querySelector('.agent-child-avatar svg')!==null`),true)
  publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelector('.agent-state').hidden`),true,'ready without active work is quiet')
  assert.equal(await evaluate(`document.querySelector('.agent-remote-coverage, .agent-history-earlier')`),null)
  publishStatus({...frame,state:'thinking'});await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Thinking...')
  assert.equal(await evaluate(`document.querySelector('.agent-state').hidden`),false)
  publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${item.id}"] .agent-session-reply').length`),1,'single and multiple sources use one Reply per task row')
  await evaluate(`document.querySelector('.agent-session-reply').click()`)
  assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),false,'single-source reply retains its exact reference')
  await evaluate(`document.querySelector('.agent-reply-cancel').click()`)
  const second={...source,key:'5e'.repeat(32),revision:'6f'.repeat(32),threadId:'7a'.repeat(32),sessionId:'synthetic-second-session',project:'/synthetic/v8',taskName:'外壳模型调整'}
  const multi={...item,id:'8b'.repeat(32),at:2000,text:'合成示例：v8 模型完成，前留白缩到 10 mm、前两角改为 R12，可编辑模型包已生成。原键盘和触控板位置未改；实体下盖与触控板仍需试装。',sources:[source,second]}
  const next={...frame,remote:{...frame.remote,messages:[multi,item]}}
  publishStatus(next);await evaluate('new Promise(r=>setTimeout(r,30))')
  await evaluate(`document.querySelector('[data-remote-id="${multi.id}"] .agent-session-reply').focus({preventScroll:true})`)
  assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),true,'multi-source Reply never selects the first source implicitly')
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${multi.id}"] .agent-session-open').length`),2)
  await evaluate(`document.querySelector('[data-remote-id="${multi.id}"] .agent-session-reply[data-source-key="${second.key}"]').click()`)
  assert.match(await evaluate(`document.querySelector('.agent-reply-session').textContent`),/外壳模型调整/)
  await evaluate(`document.querySelector('.agent-reply-cancel').click()`)
  const reply={id:'11111111-1111-4111-8111-111111111111',threadId:source.threadId,sessionId:source.sessionId,text:'请继续检查这个结果。',replyTo:{messageId:item.id,sourceKey:source.key,sourceRevision:source.revision},status:'answered',at:3000,answer:'合成示例：已完成检查。'}
  const replies={...next,remote:{...next.remote,replies:[reply]}}
  publishStatus(replies);await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelector('.agent-reply-status').hidden`),true,'successful receipt does not repeat a status beside the owner message')
  for(const status of ['unknown','failed']){
    publishStatus({...replies,remote:{...replies.remote,replies:[{...reply,status}]}});await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`(()=>{const n=document.querySelector('.agent-reply-status'),r=n.getBoundingClientRect();return r.width>0&&r.height>0})()`),true,'uncertain and failed delivery remain visible')
  }
  publishStatus(replies);await evaluate('new Promise(r=>setTimeout(r,20))')
  await evaluate(`document.querySelectorAll('.agent-update-sources').forEach(d=>d.open=false)` )
  for(const theme of ['instrument','pixel','border-beam','liquid-glass']){
    await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
    for(const [width,height]of [[1920,1280],[1280,800],[480,854],[320,480]]){
      await resize(width,height);await evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))')
      const reading=await evaluate(`(() => {
        const font = selector => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)
        const bubbles = [...document.querySelectorAll('.agent-message-assistant .agent-message-bubble')].map(node => Math.round(node.getBoundingClientRect().width)).filter(Boolean)
        return { bubbles, weekday: font('#home-summary .dash-wd'), date: font('#home-summary .dash-date') }
      })()`)
      assert.ok(reading.bubbles.length > 1 && new Set(reading.bubbles).size === 1, JSON.stringify(reading))
      if (width === 1280) assert.ok(reading.weekday >= 38 && reading.date >= 18, JSON.stringify(reading))
      const geometry=await evaluate(`(()=>{const p=document.querySelector('.agent-panel').getBoundingClientRect(),c=document.querySelector('.agent-composer').getBoundingClientRect(),v=document.querySelector('.agent-conversation');return {viewport:innerWidth,panel:{left:p.left,right:p.right,width:p.width},overflow:v.scrollWidth>v.clientWidth+1,composer:c.bottom<=p.bottom&&c.right<=p.right,reply:[...document.querySelectorAll('.agent-session-reply')].filter(n=>getComputedStyle(n).display!=='none').every(n=>n.getBoundingClientRect().height>=44),scroller:getComputedStyle(v).overflowY}})()`)
      assert.ok(geometry.panel.left>=0&&geometry.panel.right<=width, 'Agent fits viewport: '+JSON.stringify(geometry));assert.equal(geometry.overflow,false);assert.equal(geometry.composer,true);assert.equal(geometry.reply,true);assert.equal(geometry.scroller,'auto')
      await assertSessionActionGeometry(item.id, theme, width)
      fs.writeFileSync(path.join(os.tmpdir(),`odk-simple-agent-${theme}-${width}.png`),(await capturePaintedPage(win)).toPNG())
    }
  }
  const longName='Android 客户端连接与设备输入验证'.repeat(3).slice(0,40)
  for(const taskName of [longName,'A']) {
    publishStatus({...frame,remote:{...frame.remote,messages:[{...item,sources:[{...source,taskName}]}]}})
    await evaluate('new Promise(r=>setTimeout(r,30))')
    for(const theme of ['instrument','pixel','border-beam','liquid-glass']) for(const [width,height]of [[1920,1280],[1280,800],[480,854],[320,480]]) {
      await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
      await resize(width,height)
      const named=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),n=document.querySelector('[data-remote-id="${item.id}"] .agent-session-open');return {text:n.textContent,overflow:c.scrollWidth-c.clientWidth,height:n.getBoundingClientRect().height}})()`)
      assert.equal(named.text,taskName,'task names update in place without changing the source reference')
      assert.ok(named.overflow<=1&&named.height>=44,JSON.stringify(named))
      await assertSessionActionGeometry(item.id, theme+' task-name', width)
    }
  }
  for(const theme of ['instrument','pixel','border-beam','liquid-glass']) for(const features of [[{name:'prefers-contrast',value:'more'}],[{name:'forced-colors',value:'active'}]]) {
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features})
    await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
    const accessible=await evaluate(`(()=>{const task=document.querySelector('[data-remote-id="${item.id}"] .agent-session-open'),reply=task.parentElement.querySelector('.agent-session-reply'),t=getComputedStyle(task),r=getComputedStyle(reply);task.focus();return t.color===r.color&&t.borderTopWidth==='0px'&&t.backgroundImage==='none'&&t.boxShadow==='none'&&getComputedStyle(task).outlineStyle==='solid'&&task.getBoundingClientRect().height>=44})()`)
    assert.equal(accessible,true,theme+': high-contrast task labels retain full readable emphasis')
  }
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]})
  for(const [voiceFailure,failure] of Object.entries({microphone:'Microphone unavailableRecord again',timeout:'Recording timed out.Record again',unavailable:'Recording connection lost.Record again',protocol:'Recording transfer failed.Record again',invalid_audio:'Recording audio is invalid.Record again',cleanup:'Recording cleanup failedCheck status'})) {
    publishStatus({...frame,state:'error',transcript:'',voiceFailure,message:'Updated owner wording'});await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelector('.agent-input-notice').textContent`),failure,'voice failures retain their actual safe cause')
  }
  publishStatus({...frame,state:'idle',transcript:'',message:''});await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'','cancelled voice returns to a quiet ready header')
  assert.equal(await evaluate(`(() => {
    document.querySelector('.agent-keys').click()
    const input = document.querySelector('.agent-composer textarea')
    input.value = 'Ready for another request'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return !input.hidden && !input.disabled && !document.querySelector('.agent-send').disabled
  })()`),true,'cancellation leaves text input available')
  publishStatus({...frame,remote:{...frame.remote,state:'unavailable'}});await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Task updates unavailable','actual connection failure remains visible in the header')
}

async function assertSessionActionGeometry(id, theme, width) {
  const plain=`(()=>{const task=document.querySelector('[data-remote-id="${id}"] .agent-session-open'),s=getComputedStyle(task),icon=task.querySelector('svg[aria-hidden="true"]'),name=task.querySelector('.agent-session-name');return !!icon&&!!name&&s.borderTopWidth==='0px'&&s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.backgroundImage==='none'&&s.boxShadow==='none'&&s.backdropFilter==='none'})()`
  assert.equal(await evaluate(plain),true,theme+': session reference is only an icon and plain text')
  if(width===1280&&!theme.includes('task-name')) {
    await win.webContents.debugger.sendCommand('DOM.enable');await win.webContents.debugger.sendCommand('CSS.enable')
    const {root:dom}=await win.webContents.debugger.sendCommand('DOM.getDocument')
    const {nodeId}=await win.webContents.debugger.sendCommand('DOM.querySelector',{nodeId:dom.nodeId,selector:`[data-remote-id="${id}"] .agent-session-open`})
    try { for(const state of ['hover','active']) {
      await win.webContents.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[state]})
      assert.equal(await evaluate(plain),true,theme+': '+state+' keeps the reference unframed')
    } } finally {await win.webContents.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]})}
  }
  const geometry = await evaluate(`(()=>{
    const article=document.querySelector('[data-remote-id="${id}"]'),task=article.querySelector('.agent-session-open'),reply=article.querySelector('.agent-session-reply');
    const t=task.getBoundingClientRect(),r=reply.getBoundingClientRect(),s=getComputedStyle(task),range=document.createRange();range.selectNodeContents(task.querySelector('.agent-session-name'));const text=range.getBoundingClientRect(),icon=task.querySelector('svg').getBoundingClientRect();
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');canvas.width=canvas.height=1;
    const rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data]};
    const rs=getComputedStyle(reply),probe=document.createElement('i');probe.style.color='var(--odk-surface)';document.body.append(probe);const surface=rgba(getComputedStyle(probe).color);probe.remove();
    return {padding:[parseFloat(s.paddingInlineStart),parseFloat(s.paddingInlineEnd)],iconWidth:icon.width,iconGap:text.left-icon.right,center:Math.abs(t.y+t.height/2-r.y-r.height/2),taskHeight:t.height,replyHeight:r.height,replyWidth:r.width,taskWidth:t.width,textWidth:text.width,lines:range.getClientRects().length,borders:parseFloat(s.borderInlineStartWidth)+parseFloat(s.borderInlineEndWidth),fontSize:parseFloat(s.fontSize),foreground:rgba(s.color),replyForeground:rgba(rs.color),surface};
  })()`)
  assert.ok(geometry.iconWidth>=16&&geometry.iconWidth<=20&&geometry.iconGap>=5&&geometry.iconGap<=8, 'Task icon and name stay compact: '+JSON.stringify({theme,width,...geometry}))
  assert.ok(Math.abs(geometry.center-2)<=1&&geometry.taskHeight>=44&&geometry.replyHeight>=44&&geometry.taskWidth>=44&&geometry.replyWidth>=44, 'Task and Reply retain the optical offset and touch targets: '+JSON.stringify({theme,width,...geometry}))
  assert.ok(geometry.lines>1||geometry.taskWidth<=Math.max(44,geometry.textWidth+geometry.iconWidth+geometry.iconGap+geometry.padding.reduce((a,b)=>a+b,0))+1,'Task reference must fit its label: '+JSON.stringify({theme,width,...geometry}))
  const luminance=rgba=>rgba.slice(0,3).map(n=>n/255).map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4).reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0)
  const ink=luminance(geometry.foreground),surface=luminance(geometry.surface),contrast=(Math.max(ink,surface)+0.05)/(Math.min(ink,surface)+0.05)
  assert.ok(geometry.fontSize>=14&&contrast>=4.5&&ink<luminance(geometry.replyForeground),'Task label must stay readable and secondary to Reply: '+JSON.stringify({theme,width,contrast,...geometry}))
}

async function assertCapsuleRefreshStability() {
  const evidence = process.env.ODK_TEST_SCREENSHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'odk-capsule-refresh-'))
  fs.mkdirSync(evidence, { recursive: true })
  const report = [], failures = []
  const cases = [
    ['task-source', { remote: { state: 'unavailable', messages: [] } }, 'Task updates unavailable'],
    ['connecting', { jev: { status: 'checking' } }, 'Connecting…'],
    ['connection', { judgment: { status: 'unavailable', provider: 'model' } }, 'Connection unavailable'],
  ]
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    for (const [width, height] of [[1280, 800], [1920, 1280], [320, 480]]) {
      await resize(width, height)
      await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
      for (const [scenario, status, caption] of cases) {
        const snapshot = { state: 'idle', proposals: [], ...status }
        publishStatus(snapshot)
        await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        const start = await evaluate(`(() => {
          const capsule = document.querySelector('.agent-capsule'), state = document.querySelector('.agent-state')
          window.refreshAnimations = capsule.getAnimations({ subtree: true })
          for (const animation of refreshAnimations) { animation.pause(); animation.currentTime = 0 }
          window.captionMutations = 0
          window.captionObserver = new MutationObserver(records => captionMutations += records.length)
          captionObserver.observe(state, { childList: true, characterData: true, subtree: true })
          return { caption: state.textContent, opacity: Number(getComputedStyle(capsule).opacity),
            nameOpacity: Number(getComputedStyle(document.querySelector('.agent-name')).opacity), transform: getComputedStyle(capsule).transform }
        })()`)
        assert.equal(start.caption, caption)
        if (theme === 'liquid-glass' && width === 1280 && scenario === 'task-source') {
          fs.writeFileSync(path.join(evidence, 'liquid-glass-1280x800-status-start.png'), await capturePaintedFrame())
        }
        publishStatus(snapshot)
        await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        const repeated = await evaluate(`(() => {
          captionObserver.disconnect()
          const animations = document.querySelector('.agent-capsule').getAnimations({ subtree: true })
          const result = { mutations: captionMutations, sameAnimations: animations.length === refreshAnimations.length && animations.every((a, i) => a === refreshAnimations[i]) }
          delete window.captionObserver; delete window.captionMutations; delete window.refreshAnimations
          return result
        })()`)
        const name = theme + ' ' + width + 'x' + height + ' ' + scenario
        if (repeated.mutations || !repeated.sameAnimations) failures.push(name + ': repeated snapshot changes the caption or restarts its animation')
        if (start.opacity !== 1 || start.nameOpacity !== 1 || start.transform !== 'none') failures.push(name + ': the capsule frame or name dims or scales')
        report.push({ theme, width, height, scenario, start, repeated })
      }
    }
  }
  fs.writeFileSync(path.join(evidence, 'refresh-stability.json'), JSON.stringify({ passed: failures.length === 0, report, failures }, null, 2))
  console.log('CAPSULE_REFRESH_EVIDENCE ' + evidence)
  assert.deepEqual(failures, [])
}

async function assertCapsuleStack() {
  await assertCapsuleRefreshStability()
  const readOutline = `(() => {
    const style = getComputedStyle(document.querySelector('.agent-capsule'))
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1
    const ctx=canvas.getContext('2d'),rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data]}
    const fill=rgba(style.backgroundColor),border=rgba(style.borderTopColor),edge=border.slice(0,3).map((value,i)=>value*border[3]/255+fill[i]*(1-border[3]/255))
    const luminance=color=>color.slice(0,3).map(value=>value/255).map(value=>value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4).reduce((sum,value,i)=>sum+value*[0.2126,0.7152,0.0722][i],0)
    const light=luminance(edge),dark=luminance(fill)
    return {
      visible: ['Top', 'Right', 'Bottom', 'Left'].every(side =>
        style['border' + side + 'Width'] === '1px' &&
        style['border' + side + 'Style'] === 'solid' &&
        !['transparent', 'rgba(0, 0, 0, 0)'].includes(style['border' + side + 'Color'])),
      radius: parseFloat(style.borderTopLeftRadius),
      edgeContrast:Number(((Math.max(light,dark)+0.05)/(Math.min(light,dark)+0.05)).toFixed(3)),
      fillAlpha:fill[3],
    }
  })()`
  assert.equal(await evaluate(`document.querySelector('.agent-identity').querySelector('svg,summary,details,form,input,button,[tabindex]')`),null,'the Agent capsule has no arrow, editor or keyboard control')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  for(const theme of ['instrument','pixel','border-beam','liquid-glass'])for(const [width,height] of [[1280,800],[480,854],[320,480]]) {
    await resize(width,height)
    await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
    publishStatus({state:'thinking'})
    await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    const outline = await evaluate(readOutline)
    assert.ok(outline.visible && (theme === 'pixel' || outline.radius > 0), theme+' '+width+': thinking shows the themed capsule outline')
    assert.ok(outline.fillAlpha===255&&outline.edgeContrast>=3,theme+' '+width+': the name capsule separates from messages '+JSON.stringify(outline))
    const r=await evaluate(`(()=>{const avatar=document.querySelector('.agent-avatar'),identity=document.querySelector('.agent-identity'),name=document.querySelector('.agent-name'),state=document.querySelector('.agent-state'),pill=identity.querySelector('.agent-capsule'),a=avatar.getBoundingClientRect(),n=name.getBoundingClientRect(),s=state.getBoundingClientRect(),p=pill.getBoundingClientRect();return {front:Number(getComputedStyle(avatar).zIndex)>Number(getComputedStyle(identity).zIndex),nameClear:n.top>=a.bottom+2,below:s.top>=n.bottom,contained:n.left>=p.left&&n.right<=p.right&&s.bottom<=p.bottom,caption:state.textContent,motion:pill.getAnimations().length}})()`)
    assert.ok(r.front&&r.nameClear&&r.below&&r.contained,theme+' '+width+': avatar in front, name clear, status below '+JSON.stringify(r))
    const centered=await evaluate(`(()=>{const pill=document.querySelector('.agent-identity .agent-capsule').getBoundingClientRect(),name=document.querySelector('.agent-name').getBoundingClientRect(),state=document.querySelector('.agent-state').getBoundingClientRect();return {horizontal:Math.abs(name.x+name.width/2-pill.x-pill.width/2),vertical:Math.abs((name.top+state.bottom)/2-pill.y-pill.height/2)}})()`)
    assert.ok(centered.horizontal<=0.5&&centered.vertical<=0.5,theme+' '+width+': visible title group centers in its capsule '+JSON.stringify(centered))
    assert.equal(r.caption,'Thinking...');assert.equal(r.motion,0,'reduced motion remains static')
    publishStatus({state:'idle'});await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    assert.equal(await evaluate(`document.querySelector('.agent-state').hidden`),true,'idle hides redundant status')
    assert.deepEqual(await evaluate(readOutline), outline, theme+' '+width+': idle keeps the same outline without a status line')
    const idleCenter=await evaluate(`(()=>{const pill=document.querySelector('.agent-identity .agent-capsule').getBoundingClientRect(),name=document.querySelector('.agent-name').getBoundingClientRect();return {horizontal:Math.abs(name.x+name.width/2-pill.x-pill.width/2),vertical:Math.abs(name.y+name.height/2-pill.y-pill.height/2)}})()`)
    assert.ok(idleCenter.horizontal<=0.5&&idleCenter.vertical<=0.5,theme+' '+width+': idle title centers in its capsule '+JSON.stringify(idleCenter))
  }
  const readonly=await evaluate(`(()=>{const n=document.querySelector('.agent-capsule');n.click();n.focus();return {role:n.getAttribute('role'),tab:n.tabIndex,focused:document.activeElement===n,editor:!!document.querySelector('.agent-identity-form'),pointer:getComputedStyle(n).pointerEvents}})()`)
  assert.deepEqual(readonly,{role:'group',tab:-1,focused:false,editor:false,pointer:'none'},'capsule only presents identity and status')
  await resize(320,480)
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]})
  await evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
  publishStatus({state:'transcribing'})
  await evaluate(`new Promise(r=>requestAnimationFrame(r))`)
  assert.equal(await evaluate(`(()=>{const a=document.querySelector('.agent-state').getAnimations();window.capsuleMotion=a[0];return a.length===1&&a[0].effect.getTiming().iterations===1&&a[0].effect.getTiming().duration<=300&&document.querySelector('.agent-capsule').getAnimations().length===0})()`),true,'status changes run one bounded text reaction without animating the frame')
  publishStatus({state:'transcribing'})
  await evaluate(`new Promise(r=>requestAnimationFrame(r))`)
  assert.equal(await evaluate(`document.querySelector('.agent-state').getAnimations()[0]===window.capsuleMotion`),true,'identical frames preserve the current animation')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
  assert.equal(await evaluate(`document.querySelector('.agent-state').getAnimations().length`),0,'preference change cancels the reaction')
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]})
  await evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
  publishStatus({state:'recording'})
  await evaluate(`new Promise(r=>requestAnimationFrame(r))`)
  assert.equal(await evaluate(`document.querySelector('.agent-state').getAnimations().length`),1,'recording starts one text reaction before hiding')
  await evaluate(`Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))`)
  assert.equal(await evaluate(`document.querySelector('.agent-state').getAnimations().length`),0,'hidden document cancels the reaction')
  publishStatus({state:'thinking'})
  await evaluate(`new Promise(r=>requestAnimationFrame(r))`)
  assert.equal(await evaluate(`document.querySelector('.agent-state').getAnimations().length`),0,'hidden updates remain static')
  await evaluate(`delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))`)
  publishStatus({state:'recording'})
  await evaluate(`new Promise(r=>requestAnimationFrame(r))`)
  assert.equal(await evaluate(`document.querySelector('.agent-state').getAnimations().length`),1,'visible status starts one text reaction before release')
  await evaluate(`window.releasedCapsule=document.querySelector('.agent-identity .agent-capsule');odkRendererRuntime.setEnabled('odk.page.personal-agent',false)`)
  assert.equal(await evaluate(`releasedCapsule.getAnimations({subtree:true}).length`),0,'release cancels the reaction')
  await evaluate(`odkRendererRuntime.setEnabled('odk.page.personal-agent',true)`)
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
  publishStatus({state:'idle'})
  await evaluate(`new Promise(r=>requestAnimationFrame(r))`)
  assert.equal(await evaluate(`document.querySelector('.agent-state').hidden`),true,'idle hides redundant Ready text')
  await resize(1280,800);await evaluate(`odkTheme.set('liquid-glass');document.fonts.ready`)
  publishStatus({state:'thinking'})
  await evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
  fs.writeFileSync(path.join(os.tmpdir(),'odk-agent-capsule-stack.png'),await capturePaintedFrame())
  console.log('AGENT_CAPSULE_STACK_PASS')
}

async function assertThreadNavigationInput() {
  const source={key:'a7'.repeat(32),revision:'b7'.repeat(32),threadId:'c7'.repeat(32),machine:'Synthetic Mac',sessionId:'synthetic-overlay-session',taskName:'Thread check',control:'report_only',availability:'live'}
  const messages=Array.from({length:16},(_,i)=>({id:(i+1).toString(16).padStart(64,'0'),at:1000+i,presentation:'assistant_update',text:'Thread result '+i+'. '+'Content remains readable. '.repeat(6),sources:[source]}))
  const other={...messages.at(-1),id:'d7'.repeat(32),at:1020,sources:[{...source,key:'e7'.repeat(32),threadId:'f7'.repeat(32),sessionId:'other-session',taskName:'Another task'}]}
  for(const theme of ['instrument','pixel','border-beam','liquid-glass'])for(const [width,height]of [[1280,800],[320,480]]) {
    await resize(width,height)
    await evaluate(`(async()=>{await odkTheme.set('${theme}');await document.fonts.ready})()`)
    publishStatus({state:'idle',remote:{state:'live',messages:[...messages,other],total:messages.length+1,replies:[]}})
    await until(`!!document.querySelector('[data-remote-id="${other.id}"]:not([hidden])')`, 'the complete conversation is visible')
    assert.equal(await evaluate(`document.querySelector('.agent-thread-back').getClientRects().length`),0,'the complete conversation has no return control')
    const headerHeight=await evaluate(`document.querySelector('.agent-header-overlay').getBoundingClientRect().height`)
    await evaluate(`document.querySelector('[data-remote-id="${messages.at(-1).id}"] .agent-session-open').click()`)
    await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`)
    const band=await evaluate(`(() => {
      const list=document.querySelector('.agent-conversation'),header=document.querySelector('.agent-header-overlay'),back=header.querySelector('button');
      list.scrollTop=0;
      const r=header.getBoundingClientRect(), b=back.getBoundingClientRect(), style=getComputedStyle(back);
      const x=list.getBoundingClientRect().right-24, y=b.top+b.height/2, buttonX=b.left+b.width/2;
      return {headerHeight:r.height,clearStart:list.querySelector('.agent-message:not([hidden])').getBoundingClientRect().top>=r.bottom,
        scroller:!!document.elementFromPoint(x,y)?.closest('.agent-conversation'),
        button:back.contains(document.elementFromPoint(buttonX,y)) && b.width>=44 && b.height>=44 && b.top>=r.top && b.bottom<=r.bottom,
        surface:(style.backgroundColor!=='rgba(0, 0, 0, 0)'||style.backgroundImage!=='none')&&style.borderTopWidth==='1px',
        clean:back.getAttribute('aria-label')==='Back to conversation' && !back.textContent.trim() && !header.textContent.includes('Thread check'),
        x,y,buttonX,scrollTop:list.scrollTop,buttonTop:b.top};
    })()`)
    assert.equal(band.headerHeight,headerHeight,theme+' '+width+': the thread adds no header height')
    assert.ok(band.clearStart&&band.scroller&&band.button&&band.surface&&band.clean,theme+' '+width+': the return control fits in the header and the conversation accepts scroll input '+JSON.stringify(band))
    assert.equal(await evaluate(`document.querySelector('[data-remote-id="${other.id}"]').hidden`),true,'the exact session stays selected')
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',x:band.x,y:band.y,deltaX:0,deltaY:80})
    await until(`document.querySelector('.agent-conversation').scrollTop>${band.scrollTop}`,theme+' '+width+': native wheel scrolls below the header')
    assert.equal(await evaluate(`document.querySelector('.agent-thread-back').getBoundingClientRect().top`),band.buttonTop)
    for(const type of ['mousePressed','mouseReleased'])await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x:band.buttonX,y:band.y})
    assert.equal(await evaluate(`document.querySelector('.agent-thread-back').hidden && !document.querySelector('[data-remote-id="${other.id}"]').hidden`),true,'native click restores the complete conversation')
  }
}

async function assertRemoteConversationHistory() {
  const source={key:'b'.repeat(64),revision:'c'.repeat(64),threadId:'d'.repeat(64),machine:'Synthetic Mac',sessionId:'session',project:'/synthetic/legacy',control:'report_only',availability:'live'}
  const legacy={id:'e'.repeat(64),at:1000,text:'Legacy <img src=x onerror=alert(1)> report',sources:[source]}
  const item={...legacy,id:'f'.repeat(64),at:2000,presentation:'assistant_update',text:'消息链路已恢复。\n设备输入仍待核验。',sources:[{...source,taskName:'Android 客户端连接'}]}
  const frame={state:'idle',remote:{state:'partial',messages:[item,legacy],hasMore:true,omitted:8,total:4,heldCount:1}}
  publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelector('.agent-conversation details, .agent-conversation summary, .agent-earlier-updates, .agent-remote-coverage, .agent-history-earlier')`),null,'conversation has messages rather than metadata disclosures')
  assert.equal(await evaluate(`document.querySelector('[data-remote-id="${legacy.id}"] img')`),null,'remote text remains literal')
  assert.equal(await evaluate(`document.querySelector('[data-remote-id="${legacy.id}"]').parentElement.className`),'agent-conversation','legacy messages share the same timeline')
  assert.equal(await evaluate(`document.querySelector('[data-remote-id="${item.id}"] .agent-session-open').textContent`),'Android 客户端连接')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  await evaluate(`document.querySelector('[data-remote-id="${item.id}"] .agent-session-open').focus()`)
  for(const type of ['keyDown','char','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='char'?{text:'\r'}:{})})
  assert.equal(await evaluate(`document.querySelector('.agent-thread-back').hidden`),false,'task name opens the thread by keyboard')
  await evaluate(`document.querySelector('.agent-thread-back').focus()`)
  for(const type of ['keyDown','char','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='char'?{text:'\r'}:{})})
  assert.equal(await evaluate(`document.querySelector('.agent-thread-back').hidden && document.activeElement===document.querySelector('.agent-conversation')`),true,'keyboard return focuses the complete conversation')
  const button=await evaluate(`document.querySelector('[data-remote-id="${item.id}"] .agent-session-open').getBoundingClientRect().height`)
  assert.ok(button>=44)
  publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${item.id}"]').length`),1,'reconnect never duplicates the update')
}


async function assertThreadCoverageRestore() {
  const source={key:'a2'.repeat(32),revision:'b2'.repeat(32),threadId:'c2'.repeat(32),taskName:'Task connection',machine:'Synthetic Mac',sessionId:'synthetic-coverage-session',project:'/synthetic/coverage',control:'report_only',availability:'live'}
  const item={id:'d2'.repeat(32),at:9000,text:'Synthetic completed task for coverage checks',presentation:'assistant_update',sources:[source]}
  for(const state of ['stale','partial','live','unavailable']) {
    publishStatus({state:'idle',remote:{state,messages:[item],replies:[],total:1}});await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.equal(await evaluate(`document.querySelector('.agent-remote-coverage')`),null)
    await evaluate(`document.querySelector('[data-remote-id="${item.id}"] .agent-session-open').click()`)
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('.agent-header-overlay button')).some(button=>button.getClientRects().length&&button.textContent.trim()==='All messages')`),false,'the selected thread has no visible All messages label')
    await evaluate(`document.querySelector('.agent-thread-back').click()`)
    assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),({unavailable:'Task updates unavailable',stale:'Task updates may be out of date'}[state] || ''))
    await evaluate(`document.querySelector('[data-source-key="${source.key}"]').click();document.querySelector('.agent-reply-cancel').click()`)
    assert.equal(await evaluate(`document.querySelector('.agent-remote-coverage')`),null,'thread navigation never restores removed metadata')
  }
}

async function assertThreadProjectionUpdate() {
  const source={key:'a1'.repeat(32),revision:'b1'.repeat(32),threadId:'c1'.repeat(32),machine:'Synthetic Mac',sessionId:'synthetic-alias-session',project:'/synthetic/alias',control:'report_only',availability:'live'}
  const item={id:'d1'.repeat(32),at:7000,text:'Synthetic completed task with a remapped thread',presentation:'assistant_update',sources:[source]}
  const oldReply={id:'34567890-1234-4123-8123-123456789abc',threadId:source.threadId,sessionId:source.sessionId,text:'Earlier owner reply',replyTo:{messageId:item.id,sourceKey:source.key,sourceRevision:source.revision},status:'delivered',at:7001}
  const frame={state:'idle',remote:{state:'live',messages:[item],replies:[oldReply],total:1}}
  publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,30))')
  await evaluate(`window.__projectionArticle=document.querySelector('[data-remote-id="${item.id}"]');document.querySelector('[data-source-key="${source.key}"]').click();document.querySelector('textarea').value='Keep alias draft'`)
  const canonical={...source,threadId:'e1'.repeat(32)}
  const projected={...frame,remote:{...frame.remote,messages:[{...item,sources:[canonical]}]}}
  publishStatus(projected);await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelector('[data-remote-id="${item.id}"]').dataset.threadId`),canonical.threadId,'same immutable message receives the new canonical thread projection')
  assert.equal(await evaluate(`document.querySelector('[data-remote-id="${item.id}"]')===window.__projectionArticle`),true,'projection updates retain the article identity')
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${item.id}"]').length`),1)
  assert.equal(await evaluate(`document.querySelector('textarea').value`),'Keep alias draft')
  assert.equal(await evaluate(`document.querySelector('[data-reply-id="${oldReply.id}"]').hidden`),false,'an earlier owner reply follows its exact source projection for display')
  await evaluate(`document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit();new Promise(r=>setTimeout(r,30))`)
  const reference={messageId:item.id,sourceKey:source.key,sourceRevision:source.revision}
  assert.deepEqual(sentReplyTo.at(-1),reference,'thread projection never changes the immutable wire reference')
  const reply={id:'23456789-1234-4123-8123-123456789abc',threadId:canonical.threadId,sessionId:source.sessionId,text:'Keep alias draft',replyTo:reference,status:'delivered',at:8000}
  publishStatus({...projected,remote:{...projected.remote,replies:[reply,oldReply]}});await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelector('[data-reply-id="${reply.id}"]').hidden`),false,'the canonical durable reply stays in the selected thread')
  await evaluate(`document.querySelector('[data-remote-id="${item.id}"] .agent-session-open').click()`)
  assert.equal(await evaluate(`document.querySelector('[data-reply-id="${reply.id}"]').hidden`),false,'the original session action also uses the new projection')
  await evaluate(`document.querySelector('.agent-thread-back').click()`)
}

async function assertThreadReferences() {
  const at=Date.now()
  const source={key:'14'.repeat(32),revision:'24'.repeat(32),threadId:'34'.repeat(32),sessionId:'synthetic-reference',machine:'Fixture',project:'/synthetic/panel',taskName:'Codex 会话',control:'report_only',availability:'live'}
  const name='面板同步检查'
  const first={id:'44'.repeat(32),at,text:'主界面已显示任务状态，接下来检查另一台设备的显示。',sources:[source],presentation:'assistant_update',verification:'reported_unverified',synthesisVerification:'passed'}
  const other={...first,id:'54'.repeat(32),at:at+100,text:'另一台设备也上线了。',sources:[{...source,key:'64'.repeat(32),threadId:'74'.repeat(32),sessionId:'synthetic-unrelated',taskName:name}]}
  const next={...first,id:'84'.repeat(32),at:at+200,text:'两台设备的状态已同步。空白状态仍需单独验证。',sources:[{...source,revision:'94'.repeat(32),taskName:name}]}
  const owner={id:'acbd1234-1234-4123-8123-123456789abc',at:at+300,threadId:source.threadId,sessionId:source.sessionId,
    text:'请检查一段较长的引用 '.repeat(12).trim(),replyTo:{messageId:next.id,sourceKey:source.key,sourceRevision:next.sources[0].revision},status:'answered',answer:'引用现在随消息气泡一起显示。'}
  const selector=item=>`[data-remote-id="${item.id}"]`
  const ownerReference = JSON.stringify(`.agent-message-reference[aria-label^="Original message: ${owner.text.slice(0, 30)}"]`)
  const read=async (messages,replies=[],decisions=[])=>{publishStatus({state:'idle',jev:{status:'verified'},remote:{state:'live',messages,replies,decisions,total:3}});await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')}
  await read([other,first])
  await evaluate(`window.__referenceOrigin=document.querySelector('${selector(first)}')`)
  await read([next])
  const result=await evaluate(`(() => {
    const get={first:document.querySelector('${selector(first)}'),next:document.querySelector('${selector(next)}'),other:document.querySelector('${selector(other)}')}
    return {retained:get.first===window.__referenceOrigin,
      names:[get.first,get.next].map(row=>row.querySelector('.agent-session-name').textContent),
      references:[get.first,get.next,get.other].map(row=>row.querySelectorAll('.agent-message-reference').length)}
  })()`)
  assert.deepEqual(result,{retained:true,names:[name,name],references:[0,0,0]},'synchronized updates use the task name without previous-update excerpts')
  const nativeName='会话原名 · Compare the title from both devices and keep the same reply target'
  await read([{...next,sources:[{...next.sources[0],sessionName:nativeName}]}])
  assert.deepEqual(await evaluate(`[${[first,next,other].map(item=>JSON.stringify(selector(item))).join(',')}].map(selector=>document.querySelector(selector).querySelector('.agent-session-name').textContent)`),[nativeName,nativeName,name])
  assert.equal(await evaluate(`document.querySelector('${selector(first)}')===window.__referenceOrigin`),true,'renaming leaves the existing message intact')
  await read([{...next,sources:[{...next.sources[0],sessionName:''}]}])
  const laidOut={...next,replyPresentation:{text:'',ui:{type:'Suggestion',props:{},children:[
    {type:'Readings',props:{},children:[
      {type:'Reading',props:{label:'设备状态',value:'已同步'},children:[]},
      {type:'Reading',props:{label:'空白状态',value:'仍需单独验证'},children:[]},
    ]},
  ]}}}
  await evaluate(`window.projectedUpdate=document.querySelector('${selector(next)}')`)
  await read([laidOut]);await read([laidOut])
  assert.equal(await evaluate(`document.querySelector('${selector(next)}')===window.projectedUpdate`),true,'a later card updates the existing message')
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${selector(next)} .openui-reading .personal-agent-preview-value')).map(node=>node.textContent)`),['已同步','仍需单独验证'])
  assert.equal(await evaluate(`document.querySelector('${selector(next)} .agent-message-reference')`),null,'adding OpenUI does not add a previous-update excerpt')
  assert.equal(await evaluate(`document.querySelector('${selector(next)} .agent-session-name').textContent`),name)
  assert.equal(await evaluate(`document.querySelector('${selector(next)} .agent-session-reply').disabled`),false)
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  for (const type of ['keyDown','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
  await evaluate(`document.querySelector('${selector(first)} .agent-session-open').focus({preventScroll:true})`)
  for (const type of ['keyDown','char','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='char'?{text:'\r'}:{})})
  assert.equal(await evaluate(`document.activeElement===document.querySelector('.agent-thread-back')&&document.activeElement.matches(':focus-visible')`),true,'keyboard entry focuses the return button in the header')
  assert.deepEqual(await evaluate(`[${JSON.stringify(selector(first))}, ${JSON.stringify(selector(next))}, ${JSON.stringify(selector(other))}].map(selector => document.querySelector(selector).hidden)`),
    [false,false,true],'the shared title opens only the matching thread')
  if (process.argv.includes('--thread-references-only')) {
    await evaluate(`odkTheme.set('instrument');document.fonts.ready`)
    await resize(1280,800)
    await evaluate(`document.querySelector('.agent-conversation').scrollTop=0;
      new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`)
    fs.writeFileSync(path.join(os.tmpdir(),'odk-thread-reference-preview.png'),(await capturePaintedPage(win)).toPNG())
  }
  await evaluate(`document.querySelector('.agent-thread-back').click()`)
  await read([next],[owner]);await read([next],[owner])
  assert.equal(await evaluate(`document.querySelectorAll(${ownerReference}).length`),1,'a replayed native answer quotes its exact owner message once')
  await evaluate(`document.querySelector(${ownerReference}).focus()`)
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  for (const type of ['keyDown','char','keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='char'?{text:'\r'}:{})})
  assert.equal(await evaluate(`document.activeElement === document.querySelector('[data-reply-id="${owner.id}"]')`),true,'the explicit reply excerpt focuses its owner message')
  const decision = { id: 'ac'.repeat(32), threadId: source.threadId, sessionId: owner.sessionId, kind: 'approval',
    taskName: name, label: 'Confirm a read-only check', at: at + 500 }
  const notice = '[data-gateway-decision-id="' + decision.id + '"]'
  await read([next], [owner], [decision])
  await read([next], [owner], [decision, decision])
  assert.equal(await evaluate('document.querySelectorAll(' + JSON.stringify(notice) + ').length'), 1)
  assert.equal(await evaluate('document.querySelectorAll(' + JSON.stringify(notice + ' button') + ').length'), 1)
  await evaluate('document.querySelector(' + JSON.stringify(notice + ' .agent-session-open') + ').click()')
  assert.equal(await evaluate(`!document.querySelector('.agent-thread-back').hidden && document.querySelector('${selector(other)}').hidden`),true,'the decision opens its exact thread')
  await read([next], [owner])
  assert.equal(await evaluate('document.querySelector(' + JSON.stringify(notice) + ')'), null)
  await evaluate("document.querySelector('.agent-thread-back').click()")
  const opening = '> **开头总结**与正文对齐。'
  const rest = '原值保留 `>`。\n\n> 原文摘录保持引用样式。'
  const plainQuote = { ...next, id: 'a7'.repeat(32), at: at + 600, text: opening + '\n\n' + rest }
  const structuredQuote = { ...plainQuote, id: 'a8'.repeat(32), at: at + 700,
    replyPresentation: { text: opening, ui: { type: 'Suggestion', props: {},
      children: [{ type: 'Text', props: { value: rest }, children: [] }] } } }
  const structuredHeading = { ...plainQuote, id: 'a9'.repeat(32), at: at + 800, text: '审阅完成。\n待核验的项保持提示。',
    replyPresentation: { text: '', ui: { type: 'Suggestion', props: {}, children: [{ type: 'Stack', props: {}, children: [
      { type: 'Heading', props: { value: '审阅完成。' }, children: [] },
      { type: 'Readings', props: {}, children: [
        { type: 'Reading', props: { label: '源码审阅', value: 'CLEAR' }, children: [] },
        { type: 'Reading', props: { label: 'SHA-256', value: 'a'.repeat(64) }, children: [] },
      ] },
      { type: 'Text', props: { value: '待核验的项保持提示。', tone: 'warn' }, children: [] },
    ] }] } } }
  await read([structuredHeading, structuredQuote, plainQuote, next], [owner])
  for (const theme of ['instrument','pixel','border-beam','liquid-glass']) {
    await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
    for (const [width,height] of [[1280,800],[320,480]]) {
      await resize(width,height)
      const focus = await evaluate(`(() => {
        const controls = document.querySelectorAll('${selector(next)} .agent-message-session button')
        return [...controls].map(control => {
          const radius = getComputedStyle(control).borderRadius
          const before = control.getBoundingClientRect().toJSON()
          control.focus({preventScroll: true})
          const style = getComputedStyle(control)
          const after = control.getBoundingClientRect().toJSON()
          return {visible:control.matches(':focus-visible'), color:style.outlineColor, width:style.outlineWidth,
            offset:style.outlineOffset, radius:style.borderRadius, sameRadius:style.borderRadius===radius,
            paddingStart:style.paddingInlineStart, paddingEnd:style.paddingInlineEnd,
            stable:JSON.stringify(before)===JSON.stringify(after)}
        })
      })()`)
      assert.equal(focus.length,2)
      assert.equal(focus[0].radius,focus[1].radius,`${theme} at ${width}px: the task reference shares the Reply button radius`)
      assert.equal(focus[0].paddingEnd,focus[0].paddingStart,`${theme} at ${width}px: the task reference keeps equal inline insets`)
      for (const control of focus) assert.ok(control.visible&&control.width==='2px'&&control.offset==='-2px'&&control.sameRadius&&control.stable,JSON.stringify({theme,width,control}))
      const geometry=await evaluate(`(() => {
        const line=document.querySelector(${ownerReference})
        const quoted=line.querySelector('span'),body=line.nextElementSibling
        const list=document.querySelector('.agent-conversation')
        return {placement:body.matches('.agent-message-bubble')&&line.getBoundingClientRect().bottom<=body.getBoundingClientRect().top,
          contained:body.getBoundingClientRect().right<=list.getBoundingClientRect().right+1&&list.scrollWidth<=list.clientWidth+1,
          overflow:list.scrollWidth-list.clientWidth,
          target:line.getBoundingClientRect().height,ellipsized:getComputedStyle(quoted).textOverflow==='ellipsis',
          body:parseFloat(getComputedStyle(body).fontSize)}
      })()`)
      assert.ok(geometry.placement&&geometry.contained&&geometry.target>=44&&geometry.ellipsized&&geometry.body===24,JSON.stringify({theme,width,...geometry}))
      const quotes = await evaluate(`(() => [${JSON.stringify(selector(plainQuote))}, ${JSON.stringify(selector(structuredQuote))}].map(selector => {
        const message = document.querySelector(selector)
        const lead = message.querySelector('.agent-message-body > .openui-reply-text > blockquote:first-child')
        const later = [...message.querySelectorAll('blockquote')].at(-1)
        const style = getComputedStyle(lead)
        return { border: style.borderInlineStartWidth, inset: style.paddingInlineStart,
          sameColor: style.color === getComputedStyle(lead.parentElement).color,
          paragraphGap: getComputedStyle(lead.firstElementChild).marginBlockStart,
          bodySize: getComputedStyle(lead.firstElementChild).fontSize, distinctQuote: later !== lead && parseFloat(getComputedStyle(later).borderInlineStartWidth) > 0,
          code: message.querySelector('code').textContent }
      }))()`)
      for (const quote of quotes) assert.deepEqual(quote, { border: '0px', inset: '0px', sameColor: true, paragraphGap: '0px',
        bodySize: '24px', distinctQuote: true, code: '>' }, JSON.stringify({ theme, width, quote }))
      const heading = await evaluate(`(() => {
        const body = document.querySelector('${selector(structuredHeading)} .agent-message-body')
        const title = body.querySelector('.openui-heading')
        const warning = body.querySelector('.openui-text[data-tone="warn"]')
        const withheld = body.querySelector('.openui-reading[data-withheld="true"]')
        const style = getComputedStyle(title)
        return { border: style.borderInlineStartWidth, inset: style.paddingInlineStart, font: style.fontSize,
          maskedReadingHidden: Boolean(withheld) && getComputedStyle(withheld).display === 'none',
          visibleResult: body.innerText.includes('CLEAR') && !body.innerText.includes('Value withheld.'),
          warningRetained: parseFloat(getComputedStyle(warning).borderInlineStartWidth) > 0 }
      })()`)
      assert.deepEqual(heading, { border: '0px', inset: '0px', font: '24px', maskedReadingHidden: true, visibleResult: true, warningRetained: true }, JSON.stringify({ theme, width, heading }))
    }
  }
  const id = '11111111-1111-4111-8111-111111111111'
  const otherRouteId = '22222222-2222-4222-8222-222222222222'
  const reminder = { id, ruleId: 'intent-' + id, ruleVersion: JSON.stringify({ scheduledRide: true }),
    advice: 'Previously offered route', nextStep: '查看预估价', offered: true, status: 'expired', action: null,
    rideContinued: true, rideStartAvailable: false, rideEstimateAvailable: false }
  const otherRoute = { ...reminder, id: otherRouteId, advice: 'Another route', rideContinued: false, rideStartAvailable: true, rideStartLabel: '打车' }
  publishStatus({ state: 'idle', proposals: [reminder, otherRoute],
    proposalCapabilities: { read: true, respond: true, acknowledge: false },
    replyActions: [{ id: 'b'.repeat(64), label: '重新查价', context: '报价已过期' }] })
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  const ride = await evaluate(`(() => {
    const history = document.querySelector('.personal-agent-proposal[data-proposal-id="${id}"]')
    return { history: history?.textContent.trim(), oldButtons: history?.querySelectorAll('button').length,
      otherButtons: document.querySelectorAll('[data-proposal-id="${otherRouteId}"][data-proposal-action="ride-start"]').length,
      current: [...document.querySelectorAll('.agent-reply-actions button')].map(button => button.textContent) }
  })()`)
  assert.deepEqual(ride, { history: 'Previously offered route', oldButtons: 0, otherButtons: 1, current: ['重新查价'] })
  await resize(1920,1280)
}

async function assertDuplicateRemoteIds() {
  const id='9'.repeat(64)
  const source={key:'8'.repeat(64),revision:'7'.repeat(64),threadId:'6'.repeat(64),machine:'Synthetic Mac',sessionId:'synthetic-legacy-session',project:'/synthetic/legacy',control:'report_only',availability:'live'}
  const other={...source,key:'5'.repeat(64),revision:'4'.repeat(64),threadId:'3'.repeat(64),sessionId:'synthetic-other-session',taskName:'Legacy second task'}
  const first={id,at:4000,text:'Synthetic legacy snapshot one',sources:[source]}
  const second={id,at:5000,text:'Synthetic legacy snapshot two',sources:[other]}
  const publish=async messages=>{publishStatus({state:'idle',remote:{state:'live',messages,replies:[],total:messages.length}});await evaluate('new Promise(r=>setTimeout(r,30))')}
  await publish([second,first])
  const reply={id:'34567890-1234-4123-8123-123456789abc',at:5500,threadId:other.threadId,sessionId:other.sessionId,text:'Follow up on the second task',replyTo:{messageId:id,sourceKey:other.key,sourceRevision:other.revision},status:'delivered'}
  publishStatus({state:'idle',remote:{state:'live',messages:[second,first],replies:[reply],total:2}});await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.match(await evaluate(`document.querySelector('[data-reply-id="${reply.id}"]').textContent`),/Legacy second task/,'durable reply labels resolve the complete source identity')
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${id}"]').length`),2,'legacy duplicate IDs preserve distinct immutable source snapshots')
  await evaluate(`document.querySelector('[data-source-key="${other.key}"]').click()`)
  assert.match(await evaluate(`document.querySelector('.agent-reply-context').textContent`),/Legacy second task/)
  await evaluate(`document.querySelector('.agent-reply-cancel').click()`)
  const ambiguous={...first,at:6000,text:'Synthetic conflicting snapshot with the same reference'}
  await publish([ambiguous,second,first]);await publish([ambiguous,second,first])
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${id}"]').length`),3,'replayed snapshots do not duplicate or hide legacy records')
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-source-key="${source.key}"]')].map(b=>b.disabled)`),[true,true],'the same reference with conflicting bodies is not actionable')
  assert.equal(await evaluate(`document.querySelector('[data-source-key="${other.key}"]').disabled`),false,'a distinct exact reference remains actionable')
  assert.match(await evaluate(`document.querySelector('.agent-conversation').textContent`),/Reply reference is ambiguous/)
  await evaluate(`document.querySelector('[data-source-key="${source.key}"]').dispatchEvent(new MouseEvent('click'))`)
  assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),true,'synthetic clicks cannot bypass an ambiguous reference')
  const renamed={...second,sources:[{...other,sessionName:'Renamed native session'}]}
  const removal={messageId:id,sourceKey:source.key,sourceRevision:source.revision}
  const reconciled={state:'idle',remote:{state:'live',messages:[renamed],replies:[reply],total:1,supersededMessages:[removal]}}
  publishStatus(reconciled);await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${id}"]').length`),1,'the duplicate leaves an already open conversation')
  assert.match(await evaluate(`document.querySelector('[data-remote-id="${id}"]').textContent`),/Renamed native session/)
  publishStatus(reconciled);await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${id}"]').length`),1,'repeated migration frames keep the one original')
}

async function assertSessionReplies({ geometry = true } = {}) {
  const first={key:'b'.repeat(64),revision:'c'.repeat(64),threadId:'d1'.repeat(32),machine:'Synthetic Mac',sessionId:'training-'+ '1'.repeat(220),project:'/synthetic/training',taskName:'中文识别训练',control:'report_only',availability:'live'}
  const second={...first,key:'e'.repeat(64),revision:'f'.repeat(64),threadId:'d2'.repeat(32),sessionId:'22222222-2222-4222-8222-222222222222',project:'/synthetic/v8',taskName:'外壳模型调整'}
  const item={id:'a1'.repeat(32),at:1000,text:'合成示例：训练与 v8 模型都有新的完成结果。',presentation:'assistant_update',verification:'reported_unverified',synthesisVerification:'passed',sources:[first,second]}
  const frame={state:'idle',remote:{state:'live',messages:[item],replies:[],total:1}}
  publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${item.id}"] .agent-session-reply').length`),2,'multiple sessions require explicit reply choices')
  assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),true,'incoming updates do not silently select a target')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  await evaluate(`document.querySelector('[data-remote-id="${item.id}"] [data-source-key="${second.key}"]').focus()`)
  for(const type of ['keyDown','char','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='char'?{text:'\r'}:{})})
  assert.match(await evaluate(`document.querySelector('.agent-reply-context').textContent`),/外壳模型调整/)
  await evaluate(`document.querySelector('textarea').value='Keep this draft';document.querySelector('.agent-reply-cancel').focus()`)
  for(const type of ['keyDown','char','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='char'?{text:'\r'}:{})})
  assert.equal(await evaluate(`document.querySelector('textarea').value`),'Keep this draft')
  assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),true)
  await evaluate(`document.querySelector('[data-remote-id="${item.id}"] [data-source-key="${first.key}"]').click()`)
  textAccepted=false
  await evaluate(`document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit();new Promise(r=>setTimeout(r,30))`)
  const expected={messageId:item.id,sourceKey:first.key,sourceRevision:first.revision}
  assert.deepEqual(sentReplyTo.at(-1),expected)
  assert.equal(await evaluate(`document.querySelector('textarea').value`),'Keep this draft')
  assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),false,'refusal retains the exact reference')
  publishStatus({state:'unavailable'});await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelector('.agent-send').disabled`),true)
  assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),false)
  textAccepted=true;publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,20))')
  await evaluate(`document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit();new Promise(r=>setTimeout(r,30))`)
  assert.deepEqual(sentReplyTo.at(-1),expected)
  assert.equal(await evaluate(`document.querySelector('textarea').value`),'')
  assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),true)
  const owner={id:'12345678-1234-4123-8123-123456789abc',threadId:first.threadId,sessionId:first.sessionId,text:'Keep this draft',replyTo:expected,status:'delivered',at:2000}
  const completed={...item,id:'a2'.repeat(32),at:3000,threadId:first.threadId,text:'合成示例：同一训练会话的后续检查已完成。',sources:[first]}
  const updated={...frame,remote:{...frame.remote,messages:[completed,item],replies:[owner],total:2}}
  publishStatus(updated);await evaluate('new Promise(r=>setTimeout(r,30))');publishStatus(updated);await evaluate('new Promise(r=>setTimeout(r,20))')
  assert.equal(await evaluate(`document.querySelectorAll('[data-reply-id="${owner.id}"]').length`),1,'durable owner replies do not duplicate on reconnect')
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.agent-conversation > [data-thread-id="${first.threadId}"]')].map(n=>n.querySelector('.agent-message-body').firstChild.textContent)`),['Keep this draft',completed.text])
  for(const theme of geometry ? ['instrument','pixel','border-beam'] : []) {
    await evaluate(`window.odkTheme.set('${theme}');document.fonts.ready`)
    for(const [width,height] of [[1920,1280],[480,854],[320,480]]) {
      await resize(width,height)
      await evaluate(`document.querySelector('[data-remote-id="${item.id}"] [data-source-key="${first.key}"]').click()`)
      const geometry=await evaluate(`(()=>{const c=document.querySelector('.agent-composer').getBoundingClientRect(),r=document.querySelector('.agent-reply-context').getBoundingClientRect(),l=document.querySelector('.agent-conversation'),b=document.querySelector('.agent-reply-cancel').getBoundingClientRect();return {composer:c.bottom,reference:r.bottom,composerTop:c.top,touch:b.height,overflow:l.scrollWidth-l.clientWidth,bodyOverflow:document.documentElement.scrollWidth-innerWidth,region:l.clientHeight,panel:document.querySelector('.agent-panel').getBoundingClientRect().height,head:document.querySelector('.agent-head').getBoundingClientRect().height,refHeight:r.height,gap:getComputedStyle(document.querySelector('.agent-panel')).gap,flex:getComputedStyle(l).flex}})()`)
      assert.equal(await evaluate(`document.querySelector('.agent-thread-back').getClientRects().length`),0,'Cancel reply is the only return control in a referenced reply')
      console.log('SESSION_REPLY_GEOMETRY',JSON.stringify({theme,width,...geometry}))
      assert.ok(geometry.composer<=height&&geometry.reference<=geometry.composerTop&&geometry.touch>=44&&geometry.overflow<=1&&geometry.bodyOverflow<=1&&geometry.region>=40,JSON.stringify({theme,width,...geometry}))
      await evaluate('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))')
      fs.writeFileSync(path.join(os.tmpdir(),`odk-session-reply-${theme}-${width}.png`),(await capturePaintedPage(win)).toPNG())
    }
  }
  await evaluate(`document.querySelector('.agent-reply-cancel').click();document.querySelector('textarea').value='Ordinary after reply';document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit();new Promise(r=>setTimeout(r,30))`)
  assert.equal(sentReplyTo.at(-1),undefined,'ordinary sends never inherit the old reference')
  assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Thinking...','an accepted unbound receipt without a status push keeps its Thinking... caption')
  publishStatus({state:'thinking',transcript:'Ordinary after reply'});publishStatus({state:'idle',transcript:'Ordinary after reply',message:'Completed ordinary reply'});await evaluate('new Promise(r=>setTimeout(r,30))')
  await resize(1920,1280)
}

async function assertComposerInputs() {
  const settle = () => evaluate('new Promise(r=>setTimeout(r,30))')
  // A frame can take longer than a timer tick. Wait for the ResizeObserver
  // to publish the new input height before checking message clearance.
  const settleOverlay = () => until(`(() => {
    const history = document.querySelector('.agent-conversation').parentElement
    const height = document.querySelector('.agent-input-overlay').getBoundingClientRect().height
    return Math.abs(parseFloat(history.style.getPropertyValue('--agent-input-height')) - height) < 1
  })()`, 'The conversation did not receive the new composer height')
  for (const theme of ['instrument','pixel','border-beam','liquid-glass']) {
    await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
    for (const [width,height] of [[1920,1280],[960,640],[480,854],[320,480]]) {
      await resize(width,height)
      publishStatus({state:'idle',cancelInput:true});await settle()
      await evaluate(`document.querySelector('.agent-keys').click();document.querySelector('textarea').value='';document.querySelector('textarea').dispatchEvent(new Event('input'))`)
      assert.equal(await evaluate(`document.querySelector('.agent-send').disabled`),true,'blank input cannot send')
      const emptyInput=await evaluate(`(()=>{const n=document.querySelector('textarea'),s=getComputedStyle(n),p=getComputedStyle(n,'::placeholder'),r=n.getBoundingClientRect(),send=document.querySelector('.agent-send').getBoundingClientRect();return{body:parseFloat(s.fontSize),hint:parseFloat(p.fontSize),height:r.height,buttonHeight:send.height,lineCenter:r.top+parseFloat(s.paddingTop)+parseFloat(s.lineHeight)/2,buttonCenter:send.top+send.height/2}})()`)
      assert.equal(emptyInput.hint,emptyInput.body,'the hint and entered text share one input baseline')
      assert.ok(Math.abs(emptyInput.height-emptyInput.buttonHeight)<1&&Math.abs(emptyInput.lineCenter-emptyInput.buttonCenter)<1,'the empty input line is centered with its controls: '+JSON.stringify({theme,width,...emptyInput}))
      if([1920,320].includes(width)) {
        const hint=await evaluate(`(()=>{const n=document.querySelector('textarea');n.blur();const r=n.getBoundingClientRect(),s=getComputedStyle(n,'::placeholder');return{x:Math.ceil(r.left+3),y:Math.floor(r.top),width:Math.floor(r.width-6),height:Math.floor(r.height),color:s.color.match(/[0-9.]+/g).slice(0,3).map(Number)}})()`)
        const bitmap=(await capturePaintedPage(win,{x:hint.x,y:hint.y,width:hint.width,height:hint.height})).toBitmap()
        let first=hint.height,last=-1
        for(let y=0;y<hint.height;y++)for(let x=0;x<hint.width;x++){
          const offset=(y*hint.width+x)*4,color=[bitmap[offset+2],bitmap[offset+1],bitmap[offset]]
          if(color.reduce((sum,value,i)=>sum+Math.abs(value-hint.color[i]),0)<90){first=Math.min(first,y);last=Math.max(last,y)}
        }
        const center=hint.y+(first+last+1)/2
        assert.ok(last>=first&&Math.abs(center-emptyInput.buttonCenter)<=2,'the visible placeholder is optically centered with the controls: '+JSON.stringify({theme,width,center,buttonCenter:emptyInput.buttonCenter,first,last}))
      }
      await evaluate(`document.querySelector('textarea').value='Message…';document.querySelector('textarea').dispatchEvent(new Event('input'))`)
      assert.equal(await evaluate(`document.querySelector('textarea').getBoundingClientRect().height`),emptyInput.height,'typing the first line does not move the input frame')
      await evaluate(`document.querySelector('textarea').value='Draft 中文\\nSecond line';document.querySelector('textarea').dispatchEvent(new Event('input'))`)
      assert.equal(await evaluate(`document.querySelector('.agent-send').disabled`),false)
      const before = micToggles
      await evaluate(`document.querySelector('.agent-mic').click()`);await settle()
      assert.equal(micToggles,before+1)
      publishStatus({state:'recording',level:0.65,cancelInput:true});await settle()
      const recording=await evaluate(`(()=>{const q=s=>document.querySelector(s),b=q('.agent-send').getBoundingClientRect();return{mode:q('.agent-composer').dataset.mode,hidden:q('textarea').hidden,keys:q('.agent-keys').hidden,cancel:q('.agent-cancel').hidden,send:q('.agent-send').getAttribute('aria-label'),caption:q('.agent-state').textContent,meter:q('.agent-input-level').getAttribute('aria-valuenow'),x:b.x,y:b.y,width:b.width,height:b.height,count:q('.agent-conversation').children.length}})()`)
      assert.equal(recording.mode,'keyboard');assert.equal(recording.hidden,true);assert.equal(recording.keys,true);assert.equal(recording.cancel,false)
      assert.equal(recording.send,'Send voice request');assert.equal(recording.caption,'Listening...');assert.equal(recording.meter,'65')
      assert.ok(recording.width>=44&&recording.height>=44)
      const cancelled=micCancels
      assert.equal(await evaluate(`document.activeElement===document.querySelector('.agent-cancel')`),true,'a recording started here moves focus to Cancel')
      win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await settle()
      assert.equal(micCancels,cancelled+1)
      assert.equal(await evaluate(`document.querySelector('textarea').value`),'Draft 中文\nSecond line')
      assert.equal(await evaluate(`document.activeElement===document.querySelector('textarea')`),true)
      assert.equal(await evaluate(`document.querySelector('.agent-conversation').children.length`),recording.count)
      const sent=sentText.length
      await evaluate(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}))`);await settle()
      assert.equal(sentText.length,sent,'IME candidate selection never submits')
      await evaluate(`document.querySelector('textarea').focus()`)
      win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});await settle()
      assert.equal(sentText.length,sent+1)
      const ownerTurnId = randomUUID()
      publishStatus({state:'thinking',transcript:'Draft 中文\nSecond line',ownerTurnId,stopInput:true});await settle()
      await evaluate(`document.querySelector('textarea').value='Next draft';document.querySelector('textarea').dispatchEvent(new Event('input'))`)
      assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Thinking...')
      assert.equal(await evaluate(`document.querySelector('.agent-state').children.length`),0)
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('.agent-message-assistant')).filter(n=>!n.querySelector('.agent-message-body').textContent&&n.getBoundingClientRect().height>0).length`),0,'Thinking has no empty reply bubble')
      assert.equal(await evaluate(`document.querySelector('.agent-composer').textContent.includes('Thinking')`),false)
      assert.equal(await evaluate(`document.querySelector('.agent-send').disabled`),true)
      const stop = await evaluate(`(() => {
        const button = document.querySelector('.agent-stop'), icon = button.querySelector('svg')
        const { x, y, width, height } = button.getBoundingClientRect()
        return { x, y, width, height, label: button.getAttribute('aria-label'), pixel: !icon.hasAttribute('stroke'),
          visible: [...button.parentElement.querySelectorAll('.agent-send')].filter(node => node.getClientRects().length).length }
      })()`)
      assert.equal(stop.label, 'Stop response')
      assert.equal(stop.pixel, theme === 'pixel')
      assert.equal(stop.visible, 1)
      for (const key of ['x', 'y', 'width', 'height']) assert.equal(stop[key], recording[key], JSON.stringify({ theme, width, key, stop, recording }))
      const count = stopRequests.length
      if (width === 320) {
        await evaluate(`document.querySelector('.agent-stop').focus()`)
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
        // Chromium activates a native button on the Enter character event.
        win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
      } else await evaluate(`document.querySelector('.agent-stop').click()`)
      await settle()
      assert.deepEqual(stopRequests.slice(count), [ownerTurnId], JSON.stringify({ theme, width, height }))
      assert.equal(await evaluate(`document.querySelector('.agent-stop').disabled`), true)
      assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`), 'Thinking...')
      publishStatus({state:'idle',ownerTurnId,transcript:'Draft 中文\nSecond line',message:'Stopped'});await settle()
      assert.equal(await evaluate(`document.querySelector('.agent-stop')`), null)
      assert.equal(await evaluate(`document.querySelector('textarea').value`),'Next draft')
      assert.equal(await evaluate(`document.querySelector('.agent-send').disabled`),false)
      const final=await evaluate(`(()=>{const q=s=>document.querySelector(s),s=q('.agent-send').getBoundingClientRect(),c=q('.agent-composer').getBoundingClientRect(),p=q('.agent-panel').getBoundingClientRect();return{x:s.x,y:s.y,width:s.width,height:s.height,overflow:q('.agent-conversation').scrollWidth-q('.agent-conversation').clientWidth,fits:c.right<=p.right&&c.bottom<=p.bottom}})()`)
      assert.equal(final.x,recording.x);assert.equal(final.y,recording.y);assert.equal(final.width,recording.width);assert.ok(final.fits&&final.overflow<=1)
      await evaluate(`document.querySelector('.agent-conversation').scrollTop=document.querySelector('.agent-conversation').scrollHeight`)
      await evaluate(`document.querySelector('textarea').value='Long line 中文\\n'.repeat(12);document.querySelector('textarea').dispatchEvent(new Event('input'))`)
      await settleOverlay()
      const long=await evaluate(`(()=>{const n=document.querySelector('textarea'),s=getComputedStyle(n);return{height:n.clientHeight,max:parseFloat(s.lineHeight)*4+parseFloat(s.paddingTop)+parseFloat(s.paddingBottom),scroll:n.scrollHeight>n.clientHeight,overflow:s.overflowY}})()`)
      assert.ok(long.height<=long.max+1&&long.scroll,JSON.stringify({theme,width,...long}));assert.equal(long.overflow,'auto')
      const overlay=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),r=c.getBoundingClientRect(),f=document.querySelector('.agent-input-overlay').getBoundingClientRect(),last=c.lastElementChild.getBoundingClientRect();c.scrollTop=Math.max(0,c.scrollTop-160);window.overlayReadingAnchor=[...c.querySelectorAll('.agent-message')].find(n=>n.getBoundingClientRect().bottom>r.top);window.overlayReadingTop=overlayReadingAnchor.getBoundingClientRect().top;return{clearance:f.top-last.bottom,bottom:r.bottom,input:f.bottom}})()`)
      assert.ok(overlay.clearance>=11&&overlay.bottom>=overlay.input,'a taller input keeps the final message above its overlay: '+JSON.stringify({theme,width,...overlay}))
      await evaluate(`document.querySelector('textarea').value='Short draft';document.querySelector('textarea').dispatchEvent(new Event('input'))`)
      await settleOverlay()
      assert.ok(await evaluate(`Math.abs(overlayReadingAnchor.getBoundingClientRect().top-overlayReadingTop)<1`),'resizing the floating input preserves the visible message')
    }
  }
  // A stale idle reconnect cannot release an uncertain request or replay it.
  await resize(1280,800)
  publishStatus({state:'idle',cancelInput:true});await settle()
  await evaluate(`document.querySelector('.agent-keys').click();document.querySelector('textarea').value='Unconfirmed unique request';document.querySelector('textarea').dispatchEvent(new Event('input'))`)
  textAccepted=false;textDelivery='unknown'
  await evaluate(`document.querySelector('.agent-composer').requestSubmit()`);await settle()
  textAccepted=true;textDelivery='refused'
  const attempts=sentText.length
  publishStatus({state:'unavailable'});await settle()
  await evaluate(`window.recoveryControl=document.querySelector('.agent-input-notice button');recoveryControl.focus()`);publishStatus({state:'unavailable'});await settle()
  assert.equal(await evaluate(`document.activeElement===recoveryControl&&recoveryControl.isConnected`),true,'repeated snapshots preserve recovery focus')
  publishStatus({state:'idle'});await settle()
  assert.equal(await evaluate(`document.querySelector('textarea').value`),'Unconfirmed unique request')
  assert.equal(await evaluate(`document.querySelector('.agent-send').disabled`),true)
  await evaluate(`document.querySelector('.agent-composer').requestSubmit()`);await settle()
  assert.equal(sentText.length,attempts,'reconnect never replays the request')
  publishStatus({state:'thinking',transcript:'Unconfirmed unique request'});publishStatus({state:'idle',transcript:'Unconfirmed unique request',message:'Confirmed result'});await settle()
  assert.equal(await evaluate(`document.querySelector('.agent-send').disabled`),false)
  const beforeLimit=sentText.length
  await evaluate(`document.querySelector('textarea').value='中'.repeat(1001);document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit()`);await settle()
  assert.equal(sentText.length,beforeLimit,'oversized CJK input fails locally without entering uncertain delivery')
  assert.match(await evaluate(`document.querySelector('.agent-input-notice').textContent`),/Shorten/)
  await evaluate(`document.querySelector('textarea').value='Two lines';document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('textarea').focus()`)
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter',modifiers:['shift']});win.webContents.sendInputEvent({type:'char',keyCode:'\r',modifiers:['shift']});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter',modifiers:['shift']});await settle()
  assert.equal(sentText.length,beforeLimit)
  assert.ok((await evaluate(`document.querySelector('textarea').value`)).includes('\n'),'native Shift+Enter inserts a newline')
  publishStatus({state:'recording',cancelInput:true});await settle();cancelAccepted=false
  await evaluate(`document.querySelector('.agent-cancel').click()`);await settle()
  assert.equal(await evaluate(`document.querySelector('.agent-cancel').disabled`),false,'an explicitly refused cancellation leaves Cancel available')
  assert.equal(await evaluate(`document.querySelector('.agent-send').disabled`),false,'an explicitly refused cancellation leaves Send available')
  cancelAccepted=true;await evaluate(`document.querySelector('.agent-cancel').click()`);await settle()
  console.log('COMPOSER_INPUT_PASS: four themes x four sizes, keyboard/IME, real Enter/Escape dispatch, fixed Send, cancellation, drafts and multiline bounds')
}

async function captureComposerInputs() {
  const directory=process.argv.find(arg=>arg.startsWith('--capture-dir='))?.slice('--capture-dir='.length)
  assert.ok(directory,'capture requires an explicit output directory')
  fs.mkdirSync(directory,{recursive:true})
  const records=[]
  for(const theme of ['instrument','pixel','border-beam','liquid-glass']) for(const [width,height] of [[1280,800],[480,854]]) {
    await resize(width,height)
    await evaluate(`(async()=>{await odkRendererRuntime.setEnabled('odk.page.personal-agent',false);await odkRendererRuntime.setEnabled('odk.page.personal-agent',true);await odkTheme.set('${theme}');await document.fonts.ready})()`)
    await evaluate('new Promise(r=>setTimeout(r,40))')
    const prompt='今天有哪些任务需要我继续处理？'
    const reply='界面优化还可以继续。我可以先整理输入交互，再检查窄屏布局。'
    const frame={state:'idle',transcript:prompt,message:reply,cancelInput:true}
    publishStatus(frame)
    const shot=async key=>{
      await evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))')
      const bounds=await evaluate(`(()=>{const n=document.querySelector('#personal-agent'),r=n.getBoundingClientRect();return{x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width),height:Math.floor(r.height)}})()`)
      const name=theme+'-'+width+'-'+key
      fs.writeFileSync(path.join(directory,name+'.png'),(await capturePaintedPage(win)).toPNG())
      fs.writeFileSync(path.join(directory,name+'-panel.png'),(await capturePaintedPage(win,bounds)).toPNG())
      records.push({theme,width,height,state:key,bounds,synthetic:true})
    }
    await shot('voice-idle')
    publishStatus({state:'recording',level:0.72,cancelInput:true});await shot('listening')
    publishStatus(frame);await evaluate(`new Promise(r=>setTimeout(r,30))`)
    await evaluate(`document.querySelector('.agent-keys').click()`);await shot('keyboard-empty')
    await evaluate(`document.querySelector('textarea').value='帮我把语音和键盘输入统一起来。';document.querySelector('textarea').dispatchEvent(new Event('input'))`);await shot('keyboard-draft')
    publishStatus({state:'thinking',transcript:'帮我把语音和键盘输入统一起来。',message:''})
    await evaluate(`document.querySelector('textarea').value='下一步，检查窄屏下的输入体验。';document.querySelector('textarea').dispatchEvent(new Event('input'))`);await shot('keyboard-thinking')
    publishStatus({state:'idle',transcript:'帮我把语音和键盘输入统一起来。',message:'我会保留 Thinking...，统一发送入口，并为录音提供明确的取消操作。'});await shot('keyboard-ready')
    publishStatus({state:'unavailable'});await shot('keyboard-offline')
  }
  fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify({base:execFileSync('git',['rev-parse','HEAD'],{cwd:path.resolve(__dirname,'../../..'),encoding:'utf8'}).trim(),synthetic:true,realMicrophone:false,realModel:false,deviceAcceptance:false,records},null,2))
  console.log('COMPOSER_CAPTURE_PASS '+directory)
}

app.whenReady().then(async () => {
  let selectedPreload = path.join(__dirname, '../src/preload.js')
  if (process.argv.includes('--session-reply-legacy-host')) {
    const original = fs.readFileSync(selectedPreload,'utf8')
    assert.ok(original.includes('  supportsReplyTo: true,'))
    selectedPreload = path.join(profile,'legacy-single-argument-preload.cjs')
    fs.writeFileSync(selectedPreload,original.replace('  supportsReplyTo: true,\n','').replace("sendText: (text, replyTo) => replyTo === undefined ? ipcRenderer.invoke('odk-personal-agent-text', text) : ipcRenderer.invoke('odk-personal-agent-text', text, replyTo)","sendText: text => ipcRenderer.invoke('odk-personal-agent-text', text)"),{mode:0o600,flag:'wx'})
  }
  if (process.argv.includes('--composer-text-only')) {
    const original=fs.readFileSync(selectedPreload,'utf8');selectedPreload=path.join(profile,'text-only-preload.cjs')
    fs.writeFileSync(selectedPreload,original.replace("contextBridge.exposeInMainWorld('odkPersonalAgent', {","contextBridge.exposeInMainWorld('odkPersonalAgent', { supportsVoiceInput: false,"))
  }
  win = new BrowserWindow({ width: 1920, height: 1280, show: false, frame: false, useContentSize: true,
    webPreferences: { preload: selectedPreload, sandbox: true, contextIsolation: true,
      nodeIntegration: false, offscreen: true, backgroundThrottling: false } })
  await win.loadFile(path.join(__dirname, '../src/renderer/index.html'))
  if (nativeGpu) await nativeGpu(win)
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Page.enable')
  win.webContents.setZoomFactor(1)
  // Hidden windows can start at 1x1 before their first layout on Linux.
  await resize(1920, 1280)
  await evaluate('document.fonts.ready')
  assert.equal(await evaluate(`!!document.querySelector('#personal-agent textarea')`), true, 'resident Agent has a composer')
  assert.equal(await evaluate(`document.querySelector('[data-page-id="today"]').parentElement.id`), 'home-summary', 'briefing retains its plugin host')
  assert.equal(await evaluate(`document.querySelector('#home-summary').nextElementSibling.id`), 'pages-viewport', 'Overview is outside the paging viewport')
  assert.equal(await evaluate(`document.querySelector('#dots').closest('#status-bar')`), null, 'dots stay below Widgets')
  assert.equal(await evaluate(`document.querySelectorAll('[data-widget="odk.tile.clock"], [data-widget="odk.tile.almanac"]').length`), 0, 'separate time and date Widgets are removed')
  if (process.argv.includes('--composer-capture-only')) { await captureComposerInputs();finish(0);return }
  if (process.argv.includes('--composer-text-only')) {
    for (const state of ['idle','thinking','recording','unavailable']) {
      publishStatus({state});await evaluate('new Promise(r=>setTimeout(r,30))')
      assert.equal(await evaluate(`document.querySelector('.agent-composer').dataset.mode`),'keyboard')
      assert.equal(await evaluate(`document.querySelector('.agent-mic').disabled`),true)
      assert.equal(await evaluate(`document.querySelector('textarea').hidden`),false)
      assert.equal(await evaluate(`document.querySelector('.agent-cancel').hidden`),true)
    }
    console.log('TEXT_ONLY_COMPOSER_PASS');finish(0);return
  }
  if (process.argv.includes('--composer-input-only')) { await assertComposerInputs(); finish(0); return }
  if(process.argv.includes('--pi-config-only')) {
    await evaluate(`document.querySelector('.agent-keys').click()`)
    for(const mode of ['login','model','thinking']) {
      await evaluate(`(()=>{const input=document.querySelector('.agent-composer textarea');input.value='/${mode}';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.agent-composer').requestSubmit()})()`)
      await evaluate('new Promise(r=>setTimeout(r,80))')
      assert.equal(await evaluate(`document.querySelector('.agent-pi-form').hidden`),false)
      assert.equal(await evaluate(`document.querySelector('.agent-pi-choice').getAttribute('aria-label')`),mode==='login'?'Provider':mode==='model'?'Model':'Thinking level')
      if(mode==='login') {
        await evaluate(`document.querySelector('.agent-pi-form').requestSubmit()`);await evaluate('new Promise(r=>setTimeout(r,80))')
        assert.equal(await evaluate(`document.querySelector('.agent-pi-value').type`),'password')
        await evaluate(`document.querySelector('.agent-pi-value').value='synthetic-secret';document.querySelector('.agent-pi-form').requestSubmit()`);await evaluate('new Promise(r=>setTimeout(r,80))')
        assert.match(await evaluate(`document.querySelector('.agent-pi-status').textContent`),/Signed in/)
        assert.equal(await evaluate(`document.querySelector('.agent-pi-value').value`),'')
        assert(!await evaluate(`document.querySelector('.agent-conversation').textContent.includes('synthetic-secret')`))
      } else {await evaluate(`document.querySelector('.agent-pi-form').requestSubmit()`);await evaluate('new Promise(r=>setTimeout(r,80))')}
      await evaluate(`document.querySelector('.agent-pi-choice').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`)
      assert.equal(await evaluate(`document.querySelector('.agent-pi-form').hidden`),true)
      assert.equal(await evaluate(`document.activeElement===document.querySelector('.agent-composer textarea')`),true)
    }
    assert(piCalls.includes('login') && piCalls.includes('answer') && piCalls.includes('model') && piCalls.includes('thinking'))
    for(const theme of ['instrument','pixel','border-beam','liquid-glass']) {
      await evaluate(`document.documentElement.dataset.theme='${theme}'`)
      for(const [w,h] of [[1920,1280],[480,854],[320,480]]) {
        await resize(w,h);await evaluate('document.fonts.ready')
        await evaluate(`(()=>{const input=document.querySelector('.agent-composer textarea');input.value='/model';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.agent-composer').requestSubmit()})()`)
        await evaluate('new Promise(r=>setTimeout(r,80))')
        const bounds=await evaluate(`(()=>{const r=document.querySelector('.agent-pi-form').getBoundingClientRect(),s=document.querySelector('.agent-pi-choice').getBoundingClientRect();return {width:r.width,left:r.left,right:r.right,choice:s.height,viewport:innerWidth}})()`)
        assert(bounds.left>=0 && bounds.right<=bounds.viewport+1 && bounds.width>0,JSON.stringify(bounds));assert(bounds.choice>=44)
        await evaluate(`document.querySelector('.agent-pi-close').click()`)
      }
    }
    await resize(480,854)
    await evaluate(`(()=>{const input=document.querySelector('.agent-composer textarea');input.value='/model';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.agent-composer').requestSubmit()})()`)
    await evaluate('new Promise(r=>setTimeout(r,100))')
    fs.writeFileSync(path.join(os.tmpdir(),'odk-pi-config.png'),await capturePaintedFrame())
    console.log('PI_CONFIG_UI_PASS');finish(0);return
  }
  if (process.argv.includes('--no-popups-only')) {
    await evaluate("document.querySelector('.agent-keys').click()")
    for (const draft of ['/', '/mo', '/zz', 'Draft: check the desk state']) {
      await evaluate(`(()=>{const input=document.querySelector('.agent-composer textarea');input.value=${JSON.stringify(draft)};input.dispatchEvent(new Event('input',{bubbles:true}));input.focus()})()`)
      assert.equal(await evaluate("!!document.querySelector('.agent-command-popup, .agent-panel select, .agent-panel details, #personal-agent-status')"), false)
      assert.equal(await evaluate("document.querySelector('.agent-pi-form').hidden"), true)
      const key=await evaluate("(()=>{const input=document.querySelector('textarea'),event=new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true});input.dispatchEvent(event);return event.defaultPrevented})()")
      assert.equal(key,false,'partial slash commands retain normal field navigation')
    }
    assert.deepEqual(sentText,[])
    console.log('NO_POPUPS_UI_PASS');finish(0);return
  }
  if (process.argv.includes('--short-history-only')) {
    await resize(1920,5000)
    const replies=Array.from({length:26},(_,i)=>({id:`${String(i).padStart(8,'0')}-1111-4111-8111-111111111111`,at:i+1,threadId:'a'.repeat(64),sessionId:'short-session',text:`Request ${i}`,answer:`Answer ${i}`,status:'answered',replyTo:{messageId:'b'.repeat(64),sourceKey:'source',sourceRevision:'c'.repeat(64)}}))
    publishStatus({state:'idle',remote:{state:'live',messages:[],replies:[...replies].reverse(),total:0}})
    await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message').length`),24)
    assert.equal(await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');return c.scrollHeight===c.clientHeight})()`),true,'latest batch fits without any scroll range')
    await evaluate(`document.querySelector('.agent-conversation').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}))`)
    await evaluate('new Promise(r=>setTimeout(r,50))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message').length`),48,'top wheel gesture loads history even without actual scrolling')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
    await evaluate(`document.querySelector('.agent-conversation').focus({preventScroll:true})`)
    for(const type of ['keyDown','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Home',code:'Home',windowsVirtualKeyCode:36})
    await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message').length`),52,'Home loads the remaining retained batch')
    assert.equal(sentText.length,0)
    console.log('PASS short history wheel and keyboard loading without a history button');finish(0);return
  }
  if (process.argv.includes('--lazy-history-retention-only')) {
    const id = i => `${String(i).padStart(8,'0')}-1111-4111-8111-111111111111`
    const src={key:'source',revision:'a'.repeat(64),machine:'synthetic',sessionId:'session',project:'/synthetic',control:'report_only',availability:'live',threadId:'a'.repeat(64)}
    const messages=Array.from({length:8},(_,i)=>({id:String(i).padStart(64,'a'),at:i*10,text:`Synthetic remote ${i}`,presentation:'assistant_update',sources:[src],verification:'reported_unverified',synthesisVerification:'passed'}))
    const replies=Array.from({length:32},(_,i)=>({id:id(i+1),at:i*10+1,threadId:src.threadId,sessionId:src.sessionId,text:`Synthetic reply ${i}`,answer:`Synthetic answer ${i}`,status:'answered',replyTo:{messageId:messages[0].id,sourceKey:src.key,sourceRevision:src.revision}}))
    const turns=Array.from({length:8},(_,i)=>({id:id(i+101),at:i*10+2,transcript:`Synthetic owner ${i}`,message:`Synthetic response ${i}`,state:'idle'}))
    publishStatus({state:'idle',remote:{state:'live',messages:[...messages].reverse(),replies:[...replies].reverse(),total:8},conversation:{revision:1,turns}})
    await evaluate('new Promise(r=>setTimeout(r,30))')
    const before=await evaluate(`({reply:!!document.querySelector('[data-reply-id="${replies[0].id}"]'),owner:!!document.querySelector('[data-owner-turn-id="${turns[0].id}"]')})`)
    publishStatus({state:'idle',remote:{state:'live',messages:[...messages].reverse(),replies:[{...replies[31],id:id(33),at:400},...replies.slice(1).reverse()],total:8},conversation:{revision:2,turns:[...turns.slice(1),{...turns[7],id:id(109),at:401}]}})
    await evaluate('new Promise(r=>setTimeout(r,30))')
    await evaluate(`(()=>{let count=0;const c=document.querySelector('.agent-conversation');while(count++<16){c.scrollTop=81;c.dispatchEvent(new Event('scroll'));c.scrollTop=0;c.dispatchEvent(new Event('scroll'))}})()`)
    const after=await evaluate(`({reply:!!document.querySelector('[data-reply-id="${replies[0].id}"]'),owner:!!document.querySelector('[data-owner-turn-id="${turns[0].id}"]')})`)
    assert.deepEqual(before,{reply:false,owner:false},'initially deferred old items have no DOM')
    assert.deepEqual(after,{reply:true,owner:true},'later snapshots cannot discard already received deferred history')
    const updatedReply={...replies[0],answer:'A later terminal answer for the same reply identity'}
    const sharedTurn={...turns[0],id:updatedReply.id,at:updatedReply.at,threadId:src.threadId,transcript:updatedReply.text,message:updatedReply.answer}
    publishStatus({state:'idle',remote:{state:'live',messages:[...messages].reverse(),replies:[updatedReply],total:8},conversation:{revision:3,turns:[sharedTurn]}})
    await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user[data-owner-turn-id="${updatedReply.id}"][data-reply-id="${updatedReply.id}"]').length`),1,'same owner and reply identity shares one article')
    assert.equal(await evaluate(`document.querySelector('.agent-message-assistant[data-owner-turn-id="${updatedReply.id}"] .agent-message-body').textContent`),updatedReply.answer,'a same-identity terminal answer updates its existing article')
    for(let batch=0;batch<5;batch++) {
      const nextReplies=Array.from({length:32},(_,i)=>({...replies[0],id:id(5001+batch*32+i),at:1000+batch*1000+i,text:`Reply-only ${batch}:${i}`}))
      publishStatus({state:'idle',remote:{state:'live',messages:[...messages].reverse(),replies:nextReplies.reverse(),total:8},conversation:{revision:4+batch,turns:[sharedTurn]}})
      await evaluate('new Promise(r=>setTimeout(r,5))')
    }
    assert.equal(await evaluate(`!!document.querySelector('.agent-message-user[data-owner-turn-id="${updatedReply.id}"]')&&!document.querySelector('[data-reply-id="${updatedReply.id}"]')`),true,'reply eviction releases its reply identity while the owner still retains the shared article')
    for(let batch=0;batch<18;batch++) {
      const base=5000+batch*1000
      const nextReplies=Array.from({length:32},(_,i)=>({...replies[0],id:id(1001+batch*32+i),at:base+i*10,text:`Bounded reply ${batch}:${i}`,answer:`Bounded reply answer ${batch}:${i}`}))
      const nextTurns=Array.from({length:8},(_,i)=>({...turns[0],id:id(3001+batch*8+i),at:base+i*35+1,transcript:`Bounded owner ${batch}:${i}`,message:`Bounded owner answer ${batch}:${i}`}))
      publishStatus({state:'idle',remote:{state:'live',messages:[...messages].reverse(),replies:nextReplies.reverse(),total:8},conversation:{revision:9+batch,turns:nextTurns}})
      await evaluate('new Promise(r=>setTimeout(r,5))')
    }
    await evaluate(`(()=>{let count=0;const c=document.querySelector('.agent-conversation');while(count++<64){c.scrollTop=81;c.dispatchEvent(new Event('scroll'));c.scrollTop=0;c.dispatchEvent(new Event('scroll'))}})()`)
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user[data-reply-id]').length`),128,'reply data and DOM keep the existing 128-entry bound')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user[data-owner-turn-id]').length`),128,'owner data and DOM keep the existing 128-entry bound')
    assert.equal(await evaluate(`!!document.querySelector('[data-reply-id="${replies[0].id}"], [data-owner-turn-id="${turns[0].id}"]')`),false,'entries beyond the original bounds expire')
    for(let i=0;i<2;i++) {
      const live={state:'thinking',ownerTurnId:id(60001+i),transcript:`Live owner ${i}`,message:`Live response ${i}`,conversation:{revision:30+i,turns:[]},remote:{state:'live',messages:[],replies:[],total:0}}
      publishStatus(live);await evaluate('new Promise(r=>setTimeout(r,20))')
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('.agent-message-user')).filter(row=>/^(Bounded owner|Live owner)/.test(row.querySelector('.agent-message-body').textContent)).length`),128,'a new live turn evicts the oldest mounted owner pair within the original bound')
      publishStatus(live);await evaluate('new Promise(r=>setTimeout(r,20))')
      assert.equal(await evaluate(`(()=>{const rows=[...document.querySelectorAll('.agent-message-user')].filter(row=>/^(Bounded owner|Live owner)/.test(row.querySelector('.agent-message-body').textContent));return rows.length===128&&new Set(rows.map(row=>row.querySelector('.agent-message-body').textContent)).size===128})()`),true,'later pushes cannot recreate an evicted owner pair or orphan its existing DOM')
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('.agent-message-body')).filter(body=>body.textContent===${JSON.stringify(live.transcript)}||body.textContent===${JSON.stringify(live.message)}).length`),2,'the current live user and assistant remain mounted exactly once')
    }
    assert.equal(sentText.length,0)
    console.log('PASS deferred owner/reply history survives later snapshots within original 128-entry bounds')
    return finish(0)
  }
  if (process.argv.includes('--lazy-history-only')) {
    const id = i => `${String(i).padStart(8,'0')}-1111-4111-8111-111111111111`
    const source = i => ({key:`source-${i}`,revision:String(i).padStart(64,'a'),machine:'synthetic',sessionId:`session-${i%2}`,project:'/synthetic',control:'report_only',availability:'live',threadId:(i%2?'b':'a').repeat(64)})
    const messages = Array.from({length:8},(_,i)=>({id:String(i).padStart(64,'c'),at:(i*3+2)*10+1,text:`Remote ${i} 完成结果。`.repeat(12),presentation:'assistant_update',sources:[source(i)],verification:'reported_unverified',synthesisVerification:'passed'}))
    messages[0].at=10000
    const replies = Array.from({length:32},(_,i)=>({id:id(i+1),at:i*10,threadId:(i%2?'b':'a').repeat(64),sessionId:`session-${i%2}`,text:`Owner reply ${i}`,answer:`Answer ${i} 中文结果。`.repeat(12),status:'answered',replyTo:{messageId:messages[i%8].id,sourceKey:source(i%8).key,sourceRevision:source(i%8).revision}}))
    const turns = Array.from({length:8},(_,i)=>({id:id(i+101),at:(i*3+1)*10+2,threadId:(i%2?'b':'a').repeat(64),transcript:`Question ${i}`,message:`History ${i} 中文结果。`.repeat(12),state:'idle'}))
    const frame={state:'idle',remote:{state:'live',messages:[...messages].reverse(),replies:[...replies].reverse(),total:8},conversation:{revision:1,turns}}
    await evaluate(`window.createdMessages=0;window.lazyNodes=new WeakSet();window.lazyObserver=new MutationObserver(records=>{for(const r of records)for(const n of r.addedNodes)if(n.nodeType===1)for(const message of [...(n.matches('.agent-message')?[n]:[]),...n.querySelectorAll('.agent-message')])if(!window.lazyNodes.has(message)){window.lazyNodes.add(message);window.createdMessages++}});window.lazyObserver.observe(document.querySelector('.agent-conversation'),{childList:true,subtree:true})`)
    publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,40))')
    assert.ok(await evaluate(`document.querySelectorAll('.agent-message').length<=24&&window.createdMessages<=24`),'only twelve logical items create DOM, without mounting then hiding older messages')
    assert.equal(await evaluate(`!!document.querySelector('[data-reply-id="${replies[0].id}"]')`),false,'oldest reply has no DOM before loading')
    assert.equal(await evaluate(`document.querySelector('.agent-history-earlier')`),null)
    assert.equal(await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');return c.scrollHeight-c.clientHeight-c.scrollTop<2})()`),true,'opening follows latest without accidentally loading older items')
    messages[0].sources[0].threadId='f'.repeat(64)
    publishStatus(frame);await evaluate('new Promise(r=>setTimeout(r,20))')
    await evaluate(`document.querySelector('[data-remote-id="${messages[0].id}"] .agent-session-open').click()`)
    assert.equal(await evaluate(`!!document.querySelector('[data-reply-id="${replies[0].id}"]:not([hidden])')`),true,'a deferred reply follows its exact origin into a changed canonical thread')
    await evaluate(`document.querySelector('.agent-thread-back').click()`)
    publishStatus({...frame,state:'thinking'});await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');c.scrollTop=90;c.dispatchEvent(new Event('scroll'));window.beforeCaptionRestore=document.querySelectorAll('.agent-message').length})()`)
    publishStatus(frame);await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message').length`), await evaluate('window.beforeCaptionRestore'), 'programmatic caption anchor restoration never loads an earlier batch')
    await evaluate(`(()=>{document.querySelector('textarea').value='Draft 中文';window.retainedLazyNodes=[...document.querySelectorAll('.agent-message')];const c=document.querySelector('.agent-conversation');c.scrollTop=120;window.lazyAnchor=[...c.querySelectorAll('.agent-message')].find(n=>n.getBoundingClientRect().bottom>c.getBoundingClientRect().top);window.lazyTop=window.lazyAnchor.getBoundingClientRect().top;c.focus({preventScroll:true})})()`)
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
    await evaluate(`window.beforeHomeLoad=document.querySelectorAll('.agent-message').length`)
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Home'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Home'})
    await evaluate('new Promise(r=>setTimeout(r,20))')
    const anchored = await evaluate(`({connected:window.retainedLazyNodes.every(n=>n.isConnected),offset:window.lazyAnchor.getBoundingClientRect().top-window.lazyTop,draft:document.querySelector('textarea').value})`)
    assert.ok(anchored.connected && Math.abs(anchored.offset)<1 && anchored.draft==='Draft 中文', 'earlier insertion preserves viewport anchor, existing nodes and draft: '+JSON.stringify(anchored))
    assert.ok(await evaluate(`document.querySelectorAll('.agent-message').length>window.beforeHomeLoad`),'Home loads an earlier batch through the focused conversation')
    await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');c.scrollTop=0;c.dispatchEvent(new Event('scroll'))})()`)
    await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.ok(await evaluate(`document.querySelectorAll('.agent-message').length>36`),'upward scrolling loads another batch')
    await evaluate(`document.querySelector('[data-remote-id="${messages[7].id}"] .agent-session-reply').click();document.querySelector('.agent-reply-cancel').click();window.beforeCancelLoad=document.querySelectorAll('.agent-message').length;const c=document.querySelector('.agent-conversation');c.scrollTop=81;c.dispatchEvent(new Event('scroll'));c.scrollTop=0;c.dispatchEvent(new Event('scroll'))`)
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message').length>window.beforeCancelLoad`),true,'cancel reply immediately restores all-thread history loading without a new push')
    await evaluate(`for(let i=0;i<16;i++){const c=document.querySelector('.agent-conversation');c.scrollTop=81;c.dispatchEvent(new Event('scroll'));c.scrollTop=0;c.dispatchEvent(new Event('scroll'))}`)
    assert.equal(await evaluate(`!!document.querySelector('[data-reply-id="${replies[0].id}"]')`),true)
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message').length`),88,'all three kinds eventually mount exactly once')
    assert.equal(await evaluate(`(()=>{const times=[...document.querySelectorAll('.agent-conversation > .agent-message')].map(n=>{if(n.dataset.remoteId)return ${JSON.stringify(messages)}.find(m=>m.id===n.dataset.remoteId).at;if(n.dataset.replyId)return ${JSON.stringify(replies)}.find(r=>r.id===n.dataset.replyId).at;const answer=/^Answer (\\d+)/.exec(n.querySelector('.agent-message-body').textContent);if(answer)return Number(answer[1])*10+0.5;return ${JSON.stringify(turns)}.find(t=>t.id===n.dataset.ownerTurnId)?.at});return times.every((at,i)=>i===0||at>=times[i-1])})()`),true,'remote updates, owner turns and replies share chronological order')
    const expected=messages[7]
    await evaluate(`document.querySelector('[data-remote-id="${expected.id}"] .agent-session-reply').click()`)
    assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),false)
    assert.equal(await evaluate(`document.querySelector('textarea').value`),'Draft 中文')
    assert.equal(await evaluate(`([...document.querySelectorAll('.agent-message')].filter(n=>!n.hidden)).every(n=>JSON.parse(n.dataset.threadIds||'[]').includes('${'b'.repeat(64)}'))`),true,'reply selection keeps the exact source thread')
    assert.equal(sentText.length,0,'history and thread interactions never dispatch a request')
    await evaluate(`document.querySelector('.agent-reply-cancel').click();document.querySelector('.agent-latest').click()`)
    assert.equal(await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');return c.scrollHeight-c.clientHeight-c.scrollTop<2})()`),true)
    assert.equal(await evaluate(`document.querySelector('.agent-composer').closest('.agent-conversation')===null`),true)
    await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');c.scrollTop=120;window.liveAnchor=[...c.querySelectorAll('.agent-message')].find(n=>n.getBoundingClientRect().bottom>c.getBoundingClientRect().top);window.liveTop=window.liveAnchor.getBoundingClientRect().top})()`)
    const live={...frame,state:'thinking',ownerTurnId:id(201),transcript:'A current user request',message:'Actual live draft 中文'}
    publishStatus(live);await evaluate('new Promise(r=>setTimeout(r,30))')
    const incoming = await evaluate(`({offset:window.liveAnchor.getBoundingClientRect().top-window.liveTop,latest:!document.querySelector('.agent-latest').hidden,draft:document.querySelector('textarea').value})`)
    assert.ok(Math.abs(incoming.offset)<1 && incoming.latest && incoming.draft==='Draft 中文', 'incoming output preserves a reader position and draft: '+JSON.stringify(incoming))
    await evaluate(`document.querySelector('.agent-latest').click()`)
    publishStatus({...live,state:'idle',message:'Actual completed output 中文'.repeat(12)});await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.equal(await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');return c.scrollHeight-c.clientHeight-c.scrollTop<2})()`),true,'new output follows when already at latest')
    for (const theme of ['instrument','pixel','border-beam']) for (const [width,height] of [[1920,1280],[480,854]]) {
      await evaluate(`window.odkTheme.set('${theme}');document.fonts.ready`);await resize(width,height)
      await evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))')
      assert.equal(await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),p=document.querySelector('.agent-panel').getBoundingClientRect(),f=document.querySelector('.agent-composer').getBoundingClientRect();return c.scrollWidth<=c.clientWidth+1&&f.bottom<=p.bottom+1&&f.right<=p.right+1&&getComputedStyle(c).overflowY==='auto'})()`),true,'long CJK history keeps one scroller and a fixed composer')
      try { fs.writeFileSync(path.join(os.tmpdir(),`odk-lazy-history-${theme}-${width}.png`),(await capturePaintedPage(win)).toPNG()) } catch(error) { throw Error(`Lazy capture ${theme} ${width}: ${error.message}`) }
    }
    const legacy={id:'e'.repeat(64),text:'Newly received legacy update without a timestamp',presentation:'assistant_update',sources:[source(80)],verification:'reported_unverified',synthesisVerification:'passed'}
    const dated=Array.from({length:12},(_,i)=>({...legacy,id:String(200+i).padStart(64,'d'),at:Date.now()-1000+i,text:`Dated update ${i}`}))
    const mixed={...frame,remote:{state:'live',messages:[legacy,...dated.reverse()],replies:[],total:13}}
    publishStatus(mixed);await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${legacy.id}"]').length`),1,'a newly received legacy update without at is not buried as epoch zero')
    publishStatus(mixed);await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelectorAll('[data-remote-id="${legacy.id}"]').length`),1,'repeated legacy snapshots retain one stable remote identity')
    await evaluate(`window.lazyObserver.disconnect()`)
    console.log('PASS lazy history bounded DOM, earlier batches, anchor, thread/reply and draft')
    return finish(0)
  }
  if (process.argv.includes('--central-history-only')) {
    const first='11111111-1111-4111-8111-111111111111',second='22222222-2222-4222-8222-222222222222',third='33333333-3333-4333-8333-333333333333'
    const turns=[{id:first,at:1000,transcript:'Synthetic earlier question',message:'Synthetic example: \u8fd9\u91cc\u663e\u793a\u4e2d\u592e\u4fdd\u5b58\u7684\u5bf9\u8bdd\u5185\u5bb9\u3002\u957f\u4e2d\u6587\u4f1a\u81ea\u52a8\u6362\u884c\uff0c\u4e0d\u4f1a\u6324\u51fa\u8f93\u5165\u6846\u3002'.repeat(3),state:'idle'},{id:second,at:2000,transcript:'Synthetic interrupted question',message:'Synthetic partial answer',state:'unconfirmed'}]
    const replyPresentation = { text: 'Earlier result', ui: { type: 'Suggestion', props: {}, children: [
      { type: 'Heading', props: { value: 'Checked facts' }, children: [] },
      { type: 'Metric', props: { label: 'Completed checks', value: '3' }, children: [] },
      { type: 'Readings', props: {}, children: [
        { type: 'Reading', props: { label: '气温', value: '18.4°C' }, children: [] },
        { type: 'Reading', props: { label: 'Humidity', value: '61.2%' }, children: [] },
      ] },
      { type: 'Readings', props: {}, children: [
        { type: 'Reading', props: { label: 'Pressure', value: '1002.6 hPa' }, children: [] },
      ] },
      { type: 'Text', props: { value: 'Fixture detail stays in this bubble.', tone: 'warn' }, children: [] },
    ] } }
    turns[0].transcript = '请核对这些示例读数，并保留完整的记录标识。\n' + 'UnbrokenIdentifier'.repeat(8)
    turns[0].message += ' Checked facts. Completed checks: 3. 气温 18.4°C. Humidity 61.2%. Pressure 1002.6 hPa. Fixture detail stays in this bubble.'
    turns[0].replyPresentation = replyPresentation
    turns[1].message = '# Earlier attempt\n\n## Partial output\n\nSynthetic answer with `code`.'
    const history={revision:1,turns,omittedCount:2}
    const readPresentation = `(() => {
      const bubble = document.querySelector('.agent-message-assistant[data-owner-turn-id="${first}"] .agent-message-bubble')
      const detail = bubble.querySelector('.agent-remote-detail')
      return { text: detail?.textContent, lead: bubble.textContent.includes('Earlier result'), controls: detail?.querySelectorAll('select, button, details').length }
    })()`
    const messageBodies = [
      '.agent-message-user .agent-message-body',
      `.agent-message-assistant[data-owner-turn-id="${first}"] .agent-message-body`,
      `.agent-message-assistant[data-owner-turn-id="${second}"] .agent-message-body`,
    ]
    const readTypography = selectors => `${JSON.stringify(selectors)}.map(selector => {
      const root = document.querySelector(selector)
      const textParents = [root, ...root.querySelectorAll('*')].filter(node =>
        [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim()))
      return [...new Set(textParents.filter(node => !node.matches('.personal-agent-preview-label') && !node.closest('button')).map(node => getComputedStyle(node).fontSize))]
    })`
    const expectedPresentation = { text: 'Checked factsCompleted checks3气温18.4°CHumidity61.2%Pressure1002.6 hPaFixture detail stays in this bubble.', lead: true, controls: 0 }
    const readTurnGaps = `(() => {
      const box = (role, id) => document.querySelector('.agent-message-' + role + '[data-owner-turn-id="' + id + '"]').getBoundingClientRect()
      return {
        joined: box('assistant', '${first}').top - box('user', '${first}').bottom,
        separate: box('user', '${second}').top - box('assistant', '${first}').bottom,
      }
    })()`
    publishStatus({state:'idle',conversation:history});await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`),2,'central history restores ordinary owner turns')
    assert.deepEqual(await evaluate(readPresentation), expectedPresentation, 'history renders a flat OpenUI detail in the original bubble')
    assert.deepEqual(await evaluate(readTurnGaps), { joined: 12, separate: 24 }, 'a question stays closer to its own answer than to the next turn')
    const messageSizes = selectors => selectors.map(() => ['24px'])
    const actualSizes = await evaluate(readTypography(messageBodies))
    const offScale = await evaluate(`Array.from(document.querySelectorAll('.agent-message-body, .agent-message-body *')).filter(n=>[...n.childNodes].some(c=>c.nodeType===3&&c.textContent.trim())&&getComputedStyle(n).fontSize!=='24px').map(n=>({tag:n.tagName,classes:n.className,size:getComputedStyle(n).fontSize,parent:n.parentElement.className,text:n.textContent.slice(0,60)}))`)
    assert.deepEqual(actualSizes, messageSizes(messageBodies), 'message prose, code and OpenUI values use 24px: '+JSON.stringify(offScale))
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.agent-message-body .personal-agent-preview-label')).map(n=>getComputedStyle(n).fontSize)`), ['20px','20px','20px','20px'], 'OpenUI reading labels retain their secondary scale')
    assert.match(await evaluate(`document.querySelector('.agent-conversation').textContent`),/Response not confirmed/)
    await evaluate(`window.historyNodes=[...document.querySelectorAll('.agent-message')];document.querySelector('textarea').value='Unsent local draft';document.querySelector('textarea').dispatchEvent(new Event('input',{bubbles:true}))`)
    publishStatus({state:'idle',conversation:history});await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`window.historyNodes.every(n=>n.isConnected)&&document.querySelectorAll('.agent-message-user').length===2&&document.querySelector('textarea').value==='Unsent local draft'`),true,'replay preserves message nodes and draft')
    const live={state:'thinking',ownerTurnId:third,transcript:'Synthetic current question',message:'New live answer',conversation:history}
    publishStatus(live);await evaluate('new Promise(r=>setTimeout(r,20))')
    const liveBody = '.agent-message-assistant .agent-message-body[aria-busy="true"]'
    assert.deepEqual(await evaluate(readTypography([liveBody])), [['24px']], 'streaming text uses the conversation reading size')
    assert.equal(await evaluate(`(() => {
      const answer = document.querySelector('${liveBody}').closest('article')
      return answer.getBoundingClientRect().top - answer.previousElementSibling.getBoundingClientRect().bottom
    })()`), 12, 'a streaming answer stays with its own question')
    const stale={...history,revision:2,turns:[...turns,{id:third,at:3000,transcript:live.transcript,message:'Old historical draft',state:'thinking'}]}
    publishStatus({...live,conversation:stale});await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelector('.agent-conversation').textContent.includes('Old historical draft')`),false,'history never replaces newer live text')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`),3)
    const finishedHistory={...stale,revision:3,turns:[...turns,{...stale.turns[2],state:'idle',message:'Canonical saved final answer'}]}
    publishStatus({...live,conversation:finishedHistory});await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelector('.agent-conversation').textContent.includes('Canonical saved final answer')`),true,'a saved terminal turn is not overwritten by a repeated cached thinking status')
    const threadId='a'.repeat(64),replyTo={messageId:'b'.repeat(64),sourceKey:'c'.repeat(64),sourceRevision:'d'.repeat(64)}
    const reply={id:third,text:live.transcript,threadId,replyTo,status:'unknown',at:3000,answer:'Synthetic central receipt answer'}
    const final={...live,state:'idle',replyTo,threadId,message:reply.answer,remote:{state:'live',messages:[],replies:[reply]},conversation:{...stale,revision:4,turns:[...turns,{...stale.turns[2],state:'idle',message:reply.answer,replyTo,threadId}]}}
    publishStatus(final);publishStatus(final);await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`),3,'durable replies share the central owner identity')
    assert.equal(await evaluate(`document.querySelectorAll('[data-reply-id="${third}"]').length`),1)
    assert.match(await evaluate(`document.querySelector('[data-reply-id="${third}"]').textContent`),/Delivery unconfirmed/)
    assert.equal(await evaluate(`document.querySelector('textarea').value`),'Unsent local draft')
    const interrupted='44444444-4444-4444-8444-444444444444'
    publishStatus({state:'thinking',ownerTurnId:interrupted,transcript:'Synthetic interrupted live turn',message:'Synthetic unfinished draft',conversation:final.conversation});await evaluate('new Promise(r=>setTimeout(r,20))')
    publishStatus({state:'unavailable',ownerTurnId:interrupted,conversation:final.conversation});await evaluate('new Promise(r=>setTimeout(r,20))')
    const restarted={revision:5,turns:[...final.conversation.turns,{id:interrupted,at:4000,transcript:'Synthetic interrupted live turn',message:'Synthetic unfinished draft',state:'unconfirmed'}],omittedCount:2}
    publishStatus({state:'idle',conversation:restarted});await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelector('[data-owner-turn-id="${interrupted}"] .agent-history-state')?.textContent||[...document.querySelectorAll('[data-owner-turn-id="${interrupted}"]')].at(-1)?.querySelector('.agent-history-state')?.textContent`),'Response not confirmed. Check before retrying.','a restarted central turn overrides an old live lease with explicit uncertainty')
    assert.equal(await evaluate(`[...document.querySelectorAll('[data-owner-turn-id="${interrupted}"]')].at(-1).querySelector('.agent-message-body').getAttribute('aria-busy')`),'false')
    initial={state:'idle',jev:{status:'verified'},judgment:{status:'ready',provider:'model'},textInput:true,replyInput:true,briefing:{state:'empty',items:[],generatedAt:1000,omittedSources:0},remote:final.remote,conversation:restarted}
    const reopened=new Promise(resolve=>win.webContents.once('did-finish-load',resolve));win.webContents.reload();await reopened
    await resize(1920,1280);await evaluate('document.fonts.ready.then(()=>new Promise(r=>setTimeout(r,30)))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`),4,'a reopened display restores the same four canonical turns')
    assert.equal(await evaluate(`document.querySelectorAll('[data-reply-id="${third}"]').length`),1,'reopened history and durable reply share one row')
    assert.match(await evaluate(`document.querySelector('.agent-conversation').textContent`),/Response not confirmed/)
    assert.deepEqual(await evaluate(readPresentation), expectedPresentation, 'the OpenUI presentation survives reopening')
    publishStatus({state:'idle',ownerTurnId:first,transcript:turns[0].transcript,message:turns[0].message,conversation:restarted})
    await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.deepEqual(await evaluate(readPresentation), expectedPresentation, 'a matching status without optional detail preserves the saved OpenUI')
    if(process.argv.includes('--adaptive-copy')) {
      const proposal = {
        id: '55555555-5555-4555-8555-555555555555', status: 'pending', offered: true, presented: true,
        advice: 'Review the remaining check.', nextStep: 'Review details', confirmation: 'Remember the follow-up',
        action: { tool: 'memory_update', params: { category: 'note', value: 'reviewed' } }, ui: replyPresentation.ui,
      }
      publishStatus({ state: 'idle', conversation: restarted, proposals: [proposal] })
      await evaluate('new Promise(r=>setTimeout(r,30))')
      assert.equal(await evaluate(`document.querySelector('.agent-recommendation .personal-agent-proposal-primary')?.textContent`), 'Review details')
      const measuredBodies = [...messageBodies, '.agent-recommendation .agent-message-body']
      const sizes=[]
      for(const theme of ['instrument','pixel','border-beam','liquid-glass']) {
        await evaluate(`window.odkTheme.set('${theme}')`)
        for(const [width,height] of [[320,480],[480,854],[1280,776],[1920,1280]]) {
          await resize(width,height);await evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))')
          const geometry=await evaluate(`(()=>{const panel=document.querySelector('#personal-agent'),input=document.querySelector('textarea'),log=document.querySelector('.agent-conversation'),composer=document.querySelector('.agent-composer').getBoundingClientRect();return {pane:panel.clientWidth,input:parseFloat(getComputedStyle(input).fontSize),composerBottom:composer.bottom,overflow:log.scrollWidth-log.clientWidth,pageOverflow:document.documentElement.scrollWidth-innerWidth,targets:[...document.querySelectorAll('.agent-composer button')].filter(b=>b.getClientRects().length).every(b=>b.getBoundingClientRect().height>=44&&b.getBoundingClientRect().width>=44)}})()`)
          const copy = await evaluate(readTypography(measuredBodies))
          const spacing = await evaluate(`(() => {
            const style = selector => getComputedStyle(document.querySelector(selector))
            const insets = selector => {
              const { paddingBlockStart, paddingInlineStart, paddingBlockEnd, paddingInlineEnd } = style(selector)
              return [paddingBlockStart, paddingInlineStart, paddingBlockEnd, paddingInlineEnd]
            }
            return {
              messages: style('.agent-conversation').rowGap,
              owner: insets('.agent-message-user'),
              answer: insets('.agent-message-assistant .agent-message-bubble'),
              proseInset: style('.agent-message-assistant .agent-message-body').paddingInlineStart,
              openUI: style('.agent-remote-detail > .personal-agent-preview-card').rowGap,
              composer: style('.agent-composer').columnGap,
            }
          })()`)
          const side = geometry.pane <= 480 ? '12px' : '18px'
          const insets = ['12px', side, '12px', side]
          assert.deepEqual(spacing, { messages: '24px', owner: insets, answer: Array(4).fill('12px'), proseInset: '6px', openUI: '12px', composer: '6px' }, theme + ' ' + width + ': conversation spacing follows the 24px scale')
          assert.deepEqual(await evaluate(readTurnGaps), { joined: 12, separate: 24 }, theme + ' ' + width + ': replay keeps the turn rhythm')
          const readouts = await evaluate(`(() => {
            const card = document.querySelector('.agent-remote-detail > .personal-agent-preview-card')
            const groups = card.querySelectorAll('.openui-readings')
            const rows = [...card.querySelectorAll('.openui-readings > .openui-reading')]
            const aligned = [...groups].every(group => {
              const values = [...group.querySelectorAll('.personal-agent-preview-value')].map(node => node.getBoundingClientRect().left)
              return values.every(value => Math.abs(value - values[0]) <= 1)
            }) && rows.every(row => {
              const label = row.querySelector('.personal-agent-preview-label').getBoundingClientRect()
              return Math.abs(label.left - row.getBoundingClientRect().left) <= 1 && getComputedStyle(row).borderInlineStartWidth === '0px'
            })
            const note = getComputedStyle(card.querySelector('.openui-text[data-tone="warn"]'))
            return { aligned, count: rows.length, groupEdge: getComputedStyle(groups[1]).borderBlockStartWidth,
              warningEdge: note.borderInlineStartWidth, calmText: note.color !== note.borderInlineStartColor }
          })()`)
          assert.deepEqual(readouts, { aligned: true, count: 3, groupEdge: '1px', warningEdge: '2px', calmText: true }, theme + ' ' + width + ': grouped readings and warning have a clear hierarchy')
          assert.deepEqual(copy, messageSizes(measuredBodies), theme + ' ' + width + ': messages use one reading size')
          const actionSizes = await evaluate(`Array.from(document.querySelectorAll('.agent-recommendation .personal-agent-proposal-actions button')).map(button => getComputedStyle(button).fontSize)`)
          assert.ok(actionSizes.length && actionSizes.every(size => size === '20px'), theme + ' ' + width + ': actions keep the control size')
          assert.equal(geometry.input, 24, theme + ' ' + width + ': draft text matches sent text')
          assert.ok(geometry.composerBottom<=height&&geometry.overflow<=1&&geometry.pageOverflow<=1&&geometry.targets,JSON.stringify({theme,width,...geometry}))
          if(width===1280)assert.ok(geometry.pane<width/2,'the Agent pane fits within half the display')
          sizes.push({theme,width,height,copy,spacing,...geometry})
          fs.writeFileSync(path.join(os.tmpdir(),`odk-central-history-${theme}-${width}.png`),(await capturePaintedPage(win)).toPNG())
        }
      }
      console.log('CENTRAL_TYPE_MATRIX',JSON.stringify(sizes))
    }
    for(const width of [1920,320]) {
      await resize(width,width===320?480:1280);await evaluate('document.fonts.ready')
      assert.equal(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1&&document.querySelector('.agent-composer').getBoundingClientRect().bottom<=innerHeight`),true)
      fs.writeFileSync(path.join(os.tmpdir(),'odk-central-history-'+width+'.png'),(await capturePaintedPage(win)).toPNG())
    }
    publishStatus({state:'idle',ownerTurnId:first,transcript:turns[0].transcript,message:'Synthetic full live answer after replay. '+turns[0].message,conversation:restarted});await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelector('.agent-conversation').textContent.includes('Synthetic full live answer after replay')`),true,'actual same-identity terminal output may replace a cold history view')
    console.log('PASS central history and OpenUI replay, live precedence, draft retention and exact durable identity')
    finish(0);return
  }
  if (process.argv.includes('--unbound-reply-remount-only') || process.argv.includes('--unbound-reply-remount-legacy-only')) {
    const ownerTurnId='33333333-3333-4333-8333-333333333333',threadId='e5'.repeat(32),text='Synthetic in-flight owner turn',answer='Synthetic restored answer'
    const source={key:'a1'.repeat(32),revision:'b2'.repeat(32),threadId,machine:'Synthetic Mac',sessionId:'synthetic-remount-session',project:'/synthetic',control:'configured',availability:'live'}
    const origin={id:'d4'.repeat(32),at:1000,text:'Synthetic completion',presentation:'assistant_update',sources:[source]}
    const legacy=process.argv.includes('--unbound-reply-remount-legacy-only')
    if (legacy) { delete origin.at;delete origin.presentation }
    const queued={id:ownerTurnId,threadId,sessionId:source.sessionId,text,replyTo:{messageId:origin.id,sourceKey:source.key,sourceRevision:source.revision},status:'queued',at:2000}
    const first={state:'thinking',ownerTurnId,transcript:text,message:'',remote:{state:'live',messages:[origin],replies:[queued]}}
    publishStatus(first);await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`),1,'a fresh mount with a combined owner/reply snapshot creates one owner bubble')
    if (legacy) assert.equal(await evaluate(`Boolean(document.querySelector('[data-remote-id="${origin.id}"]').compareDocumentPosition(document.querySelector('[data-reply-id="${ownerTurnId}"]'))&Node.DOCUMENT_POSITION_FOLLOWING)`),true,'legacy origin history precedes its replayed owner reply')
    const final={...first,state:'idle',replyTo:queued.replyTo,threadId,message:answer,remote:{...first.remote,replies:[{...queued,status:'unknown',answer}]}}
    publishStatus(final);publishStatus(final);await evaluate('new Promise(r=>setTimeout(r,20))')
    const restored=await evaluate(`(()=>{const all=[...document.querySelectorAll('.agent-message')];return {owners:all.filter(n=>n.classList.contains('agent-message-user')).length,answers:all.filter(n=>n.querySelector('.agent-message-body')?.textContent===${JSON.stringify(answer)}).length,answerThread:all.find(n=>n.querySelector('.agent-message-body')?.textContent===${JSON.stringify(answer)})?.dataset.threadId}})()`)
    assert.deepEqual(restored,{owners:1,answers:1,answerThread:threadId})
    console.log('PASS fresh-mount combined owner and durable reply snapshot without duplicates')
    finish(0);return
  }
  if (process.argv.includes('--unbound-reply-bridge-only')) {
    const source={key:'a1'.repeat(32),revision:'b2'.repeat(32),threadId:'c3'.repeat(32),machine:'Synthetic Mac',sessionId:'synthetic-unbound-session',project:'/synthetic',control:'configured',availability:'live'}
    const origin={id:'d4'.repeat(32),at:1000,text:'Synthetic completed task',presentation:'assistant_update',sources:[source]}
    const text='Synthetic AI-selected owner request',answer='Synthetic assistant answer'
    const remote={state:'live',messages:[origin],replies:[]}
    const initial={state:'thinking',ownerTurnId:'11111111-1111-4111-8111-111111111111',transcript:text,message:'',remote}
    publishStatus(initial);await evaluate('new Promise(r=>setTimeout(r,20))')
    await evaluate(`window.unboundOwner=[...document.querySelectorAll('.agent-message-user')].at(-1);window.unboundAnswer=[...document.querySelectorAll('.agent-message-assistant')].at(-1)`)
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-remote-id="${origin.id}"]').compareDocumentPosition(unboundOwner)&Node.DOCUMENT_POSITION_FOLLOWING)`),true,'unrelated historical updates stay before the new ordinary owner turn')
    const queued={id:'11111111-1111-4111-8111-111111111111',threadId:source.threadId,sessionId:source.sessionId,text,replyTo:{messageId:origin.id,sourceKey:source.key,sourceRevision:source.revision},status:'queued',at:2000}
    publishStatus({...initial,remote:{...remote,replies:[queued]}});await evaluate('new Promise(r=>setTimeout(r,20))')
    publishStatus({...initial,state:'idle',replyTo:queued.replyTo,threadId:source.threadId,message:answer,remote:{...remote,replies:[{...queued,status:'unknown',answer}]}});await evaluate('new Promise(r=>setTimeout(r,20))')
    const rows=await evaluate(`(()=>{const messages=[...document.querySelectorAll('.agent-message')];return {owners:messages.filter(n=>n.classList.contains('agent-message-user')&&n.querySelector('.agent-message-body')?.textContent===${JSON.stringify(text)}).length,answerThread:messages.find(n=>n.querySelector('.agent-message-body')?.textContent===${JSON.stringify(answer)})?.dataset.threadId}})()`)
    console.log('UNBOUND_BRIDGE_OBSERVED',JSON.stringify(rows))
    assert.equal(rows.owners,1,'AI-selected durable reply must not duplicate the original owner bubble')
    assert.equal(rows.answerThread,source.threadId,'AI-selected answer belongs to the durable session thread')
    assert.equal(await evaluate(`document.querySelector('[data-reply-id="${queued.id}"]')===unboundOwner && [...document.querySelectorAll('.agent-message-assistant')].find(n=>n.querySelector('.agent-message-body')?.textContent===${JSON.stringify(answer)})===unboundAnswer`),true,'binding reuses both original nodes')
    assert.match(await evaluate(`document.querySelector('[data-reply-id="${queued.id}"] .agent-reply-status').textContent`),/Delivery is unconfirmed/,'an answer does not upgrade unknown transport delivery')
    const secondId='22222222-2222-4222-8222-222222222222',second={...queued,id:secondId,at:3000,status:'answered',answer:'Synthetic second answer'}
    publishStatus({...initial,ownerTurnId:secondId,remote:{...remote,replies:[{...queued,status:'unknown',answer}]}});await evaluate('new Promise(r=>setTimeout(r,20))')
    const final={...initial,state:'idle',ownerTurnId:secondId,replyTo:second.replyTo,threadId:source.threadId,message:second.answer,remote:{...remote,replies:[second,{...queued,status:'unknown',answer}]}}
    publishStatus(final);publishStatus(final);await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`),2,'same text in distinct owner executions is never deduplicated')
    publishStatus({state:'thinking',transcript:text,remote:final.remote});await evaluate('new Promise(r=>setTimeout(r,20))')
    assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`),3,'legacy input without execution identity never adopts historical text')
    console.log('PASS exact owner execution adoption, repeated frames and independent same-text turns')
    finish(0);return
  }
  if (process.argv.includes('--scroll-controls-only')) {
    const evidence=process.env.ODK_AGENT_SCROLL_EVIDENCE
    async function assertComposerOverlay(theme,width) {
      const layout=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),r=c.getBoundingClientRect(),f=document.querySelector('.agent-composer').getBoundingClientRect(),p=document.querySelector('.agent-panel').getBoundingClientRect();return{bottom:r.bottom,composerTop:f.top,composerBottom:f.bottom,panelBottom:p.bottom,hit:!!document.elementFromPoint(f.x+f.width/2,f.y+f.height/2)?.closest('.agent-composer')}})()`)
      assert.ok(Math.abs(layout.bottom-layout.panelBottom)<=1&&layout.bottom>=layout.composerBottom&&layout.bottom-layout.composerTop>=44,'the conversation extends beneath the input capsule to the pane edge: '+JSON.stringify({theme,width,...layout}))
      assert.equal(layout.hit,true,'the floating composer owns input above conversation content')
      const crop=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),b=[...c.querySelectorAll('.agent-message-bubble')].at(-2),f=document.querySelector('.agent-composer').getBoundingClientRect();c.scrollTop+=b.getBoundingClientRect().top-f.top+48;return{x:Math.ceil(b.getBoundingClientRect().left+8),y:Math.floor(f.top)-18,width:6,height:4}})()`)
      await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
      const frame=await capturePaintedPage(win),normal=frame.crop(crop).toBitmap()
      if(evidence)fs.writeFileSync(path.join(evidence,`composer-gradient-${theme}-${width}.png`),frame.toPNG(),{mode:0o600})
      let backgroundFrame
      if(width===1280) {
        const inputCrop=await evaluate(`(()=>{const r=document.querySelector('.agent-composer').getBoundingClientRect();return{x:Math.ceil(r.left+80),y:Math.floor(r.top+r.height/2),width:6,height:6}})()`)
        const covered=frame.crop(inputCrop).toBitmap()
        let withoutMessage
        try {
          await evaluate(`document.querySelector('.agent-conversation').style.visibility='hidden';new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
          backgroundFrame=await capturePaintedPage(win)
          withoutMessage=backgroundFrame.crop(inputCrop).toBitmap()
        } finally { await evaluate(`document.querySelector('.agent-conversation').style.removeProperty('visibility')`) }
        assert.deepEqual(covered,withoutMessage,'message ink cannot show through the floating input capsule')
      }
      let plain,plainFrame
      try {
        await evaluate(`document.querySelector('.agent-conversation').style.maskImage='none';new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
        plainFrame=await capturePaintedPage(win)
        plain=plainFrame.crop(crop).toBitmap()
      } finally {
        await evaluate(`document.querySelector('.agent-conversation').style.removeProperty('mask-image')`)
      }
      assert.deepEqual(normal,plain,'readings above the lower gradient keep full contrast')
      if([1280,480].includes(width)) {
        if(!backgroundFrame)try {
          await evaluate(`document.querySelector('.agent-conversation').style.visibility='hidden';new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
          backgroundFrame=await capturePaintedPage(win)
        } finally { await evaluate(`document.querySelector('.agent-conversation').style.removeProperty('visibility')`) }
        const regions=await evaluate(`(()=>{const r=document.querySelector('.agent-conversation').getBoundingClientRect(),f=document.querySelector('.agent-composer').getBoundingClientRect();return{upper:{x:${crop.x},y:Math.ceil(f.bottom)+2,width:6,height:2},lower:{x:${crop.x},y:Math.floor(r.bottom)-4,width:6,height:2}}})()`)
        const ratio=rect=>{
          const faded=frame.crop(rect).toBitmap(),full=plainFrame.crop(rect).toBitmap(),background=backgroundFrame.crop(rect).toBitmap()
          let visible=0,total=0
          for(let i=0;i<full.length;i+=4)for(let channel=0;channel<3;channel++){
            visible+=Math.abs(faded[i+channel]-background[i+channel]);total+=Math.abs(full[i+channel]-background[i+channel])
          }
          assert.ok(total>100,'a real scrolling message must occupy the sampled lower edge')
          return visible/total
        }
        const upper=ratio(regions.upper),lower=ratio(regions.lower)
        assert.ok(lower>0.2&&lower<0.55&&upper>lower+0.025&&upper<0.8,'the lower edge fades progressively while retaining visible content: '+JSON.stringify({theme,width,upper,lower}))
        console.log('CONVERSATION_BOTTOM_FADE '+JSON.stringify({theme,width,upper,lower}))
      }
      const end=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');c.scrollTop=c.scrollHeight;const last=c.lastElementChild.getBoundingClientRect(),footer=document.querySelector('.agent-input-overlay').getBoundingClientRect();return{clearance:footer.top-last.bottom}})()`)
      assert.ok(end.clearance>=11,'the latest complete message and its actions stay above the input overlay: '+JSON.stringify({theme,width,...end}))
      console.log('COMPOSER_OVERLAY '+JSON.stringify({theme,width,...layout,latestClearance:end.clearance}))
    }
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
    for(const theme of ['instrument','pixel','border-beam','liquid-glass'])for(const [width,height]of [[1920,1280],[1280,800],[480,854],[320,480]]) {
      await resize(width,height);await evaluate(`odkTheme.set('${theme}');document.fonts.ready`)
      const examples=[['训练进展怎么样？','合成示例：中文识别训练有新进展：验证集 CER 降到 37.35%，最佳和最后检查点已保存到 Drive。控制器仍依赖 Mac 在线，请暂时保留原终端；独立测试还没做。'],['v8 模型有什么变更？','合成示例：v8 模型完成：前留白缩到 10 mm，前两角改为 R12，可编辑模型包已生成。原键盘和触控板位置未改；实体下盖与触控板仍需试装。']]
      for(let i=0;i<8;i++)publishStatus({state:'idle',ownerTurnId:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`,transcript:examples[i%2][0],message:examples[i%2][1]})
      await evaluate('new Promise(r=>setTimeout(r,30))')
      // Observe the actual settled overlay before starting the upward scroll.
      await evaluate(`(async()=>{const c=document.querySelector('.agent-conversation'),b=document.querySelector('.agent-latest'),end=performance.now()+3000;do{c.scrollTop=c.scrollHeight;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));if(c.scrollHeight-c.clientHeight-c.scrollTop<=1&&b.hidden)return}while(performance.now()<end);throw Error('Native latest scroll did not settle')})()`)
      const before=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),b=document.querySelector('.agent-latest'),f=document.querySelector('.agent-composer');return {height:c.clientHeight,composer:f.getBoundingClientRect().top,width:c.clientWidth,top:c.firstElementChild.getBoundingClientRect().top,extent:c.scrollHeight-c.clientHeight,latestHidden:b.hidden}})()`)
      assert.equal(before.latestHidden,true)
      assert.ok(before.extent>40,'the scroll fixture must exceed the near-latest threshold: '+JSON.stringify({theme,width,extent:before.extent}))
      await evaluate(`(async()=>{const c=document.querySelector('.agent-conversation'),b=document.querySelector('.agent-latest'),end=performance.now()+2000;c.scrollTop=0;while(c.scrollTop!==0||b.hidden){if(performance.now()>end)throw Error('Native earlier scroll did not settle: '+JSON.stringify({scrollTop:c.scrollTop,scrollHeight:c.scrollHeight,clientHeight:c.clientHeight,distance:c.scrollHeight-c.clientHeight-c.scrollTop,overlayHidden:b.hidden}));await new Promise(r=>setTimeout(r,20))}})()`)
      const active=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),b=document.querySelector('.agent-latest'),f=document.querySelector('.agent-composer'),r=b.getBoundingClientRect(),s=getComputedStyle(c),cr=c.getBoundingClientRect();return {height:c.clientHeight,composer:f.getBoundingClientRect().top,width:c.clientWidth,visible:!b.hidden,position:getComputedStyle(b).position,layer:Number(getComputedStyle(b).zIndex),hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b||b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),inside:r.top>=cr.top&&f.getBoundingClientRect().top-r.bottom>=0&&f.getBoundingClientRect().top-r.bottom<=16&&r.left>=cr.left&&r.right<=cr.right,bottomGap:f.getBoundingClientRect().top-r.bottom,ordered:!!(c.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING),touch:r.height,scrolling:c.dataset.scrolling,color:s.scrollbarColor,overflow:c.scrollHeight>c.clientHeight,scrollTop:c.scrollTop,distance:c.scrollHeight-c.clientHeight-c.scrollTop}})()`)
      if(evidence&&[1920,1280].includes(width))fs.writeFileSync(path.join(evidence,`latest-position-${theme}-${width}.png`),(await capturePaintedPage(win)).toPNG(),{mode:0o600})
      assert.equal(active.position,'absolute','Jump to latest floats above the scroll view')
      assert.ok(active.layer>0,'the latest control stays above conversation content')
      assert.ok(active.visible&&active.hit&&active.inside&&active.touch>=44&&active.overflow,JSON.stringify({theme,width,...active}))
      assert.equal(active.height,before.height,'the latest control does not consume conversation space');assert.equal(active.composer,before.composer);assert.equal(active.width,before.width)
      assert.equal(active.ordered,true,'Jump to latest follows the conversation in keyboard order')
      assert.equal(active.scrolling,'true');assert.ok(!active.color.startsWith('rgba(0, 0, 0, 0)'),active.color)
      await evaluate('new Promise(r=>setTimeout(r,200))')
      const gutter=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),r=c.getBoundingClientRect();return{x:Math.floor(r.right-6),y:Math.ceil(r.top),width:6,height:Math.floor(r.height)-1}})()`)
      const activeThumb=(await capturePaintedPage(win, gutter)).toBitmap()
      if(evidence&&[1920,320].includes(width))fs.writeFileSync(path.join(evidence,`scroll-overlay-${theme}-${width}-scrolling.png`),(await capturePaintedPage(win)).toPNG(),{mode:0o600})
      // A fade is a transition, not a jump cut. Sampling a mid-transition frame is timing
      // dependent, so assert the declared transition and the settled end state instead.
      const fadeSpec=await evaluate(`(()=>{const s=getComputedStyle(document.querySelector('.agent-conversation'));return{property:s.transitionProperty,duration:s.transitionDuration}})()`)
      assert.match(fadeSpec.property,/scrollbar-color/,'the scrollbar fades instead of disappearing immediately')
      assert.ok(parseFloat(fadeSpec.duration)>0,'the scrollbar fade has a non-zero duration')
      await evaluate(`(async()=>{const c=document.querySelector('.agent-conversation'),end=performance.now()+2000;while(c.dataset.scrolling==='true'){if(performance.now()>end)throw Error('Scrollbar idle did not settle');await new Promise(r=>setTimeout(r,20))}while(getComputedStyle(c).scrollbarColor!=='rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)'){if(performance.now()>end)throw Error('Scrollbar did not settle to transparent: '+getComputedStyle(c).scrollbarColor);await new Promise(r=>setTimeout(r,20))}})()`)
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.agent-conversation')).scrollbarColor`),'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)','idle scrollbar settles to transparent')
      const idleThumb=(await capturePaintedPage(win, gutter)).toBitmap()
      let changed=0;for(let p=0;p<activeThumb.length;p+=4)if(activeThumb[p]!==idleThumb[p]||activeThumb[p+1]!==idleThumb[p+1]||activeThumb[p+2]!==idleThumb[p+2])changed++
      assert.ok(changed>=8,'the actual painted native thumb changes between scrolling and idle: '+JSON.stringify({theme,width,changed}))
      if(evidence&&[1920,320].includes(width))fs.writeFileSync(path.join(evidence,`scroll-overlay-${theme}-${width}-idle.png`),(await capturePaintedPage(win)).toPNG(),{mode:0o600})
      const point=await evaluate(`(()=>{const r=document.querySelector('.agent-conversation').getBoundingClientRect();return{x:r.left+20,y:r.top+r.height/2}})()`)
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...point})
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.agent-conversation')).scrollbarColor`),'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)','hover does not keep the scrollbar visible')
      if(theme==='instrument'&&width===1920) {
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY:120})
        await evaluate(`(async()=>{const end=performance.now()+2000;while(document.querySelector('.agent-conversation').scrollTop===0){if(performance.now()>end)throw Error('Native wheel did not scroll');await new Promise(r=>setTimeout(r,20))}})()`)
        await evaluate(`document.querySelector('.agent-conversation').scrollTop=0;new Promise(r=>setTimeout(r,200))`)
        const thumb=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),r=c.getBoundingClientRect();return{x:Math.floor(r.right-3),y:Math.ceil(r.top+16)}})()`)
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...thumb})
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...thumb})
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:thumb.x,y:thumb.y+80})
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:thumb.x,y:thumb.y+80})
        await evaluate('new Promise(r=>setTimeout(r,40))')
        assert.ok(await evaluate(`document.querySelector('.agent-conversation').scrollTop>0`),'the visible native thumb remains draggable: '+JSON.stringify(thumb))
        await evaluate(`document.querySelector('.agent-conversation').scrollTop=0;new Promise(r=>setTimeout(r,30))`)
        await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2})
        const finger={x:point.x+30,y:point.y+60,id:1}
        await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[finger]})
        for(let step=1;step<=6;step++)await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...finger,y:finger.y-step*20}]})
        await win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
        await evaluate(`(async()=>{const end=performance.now()+2000;while(document.querySelector('.agent-conversation').scrollTop===0){if(performance.now()>end)throw Error('Native touch did not scroll');await new Promise(r=>setTimeout(r,20))}})()`)
        await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:false})
      }
      if(width===1280) {
        const target=await evaluate(`(()=>{const r=document.querySelector('.agent-latest').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...target})
        if(evidence)fs.writeFileSync(path.join(evidence,`latest-hover-${theme}-${width}.png`),(await capturePaintedPage(win)).toPNG(),{mode:0o600})
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...target})
        if(evidence)fs.writeFileSync(path.join(evidence,`latest-pressed-${theme}-${width}.png`),(await capturePaintedPage(win)).toPNG(),{mode:0o600})
        assert.ok(await evaluate(`document.querySelector('.agent-latest').matches(':active')`),'the floating control receives native press feedback')
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...target})
        assert.ok(await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');return c.scrollHeight-c.clientHeight-c.scrollTop<2&&document.querySelector('.agent-latest').hidden})()`),'a native pointer click reaches the latest message')
        await evaluate(`document.querySelector('.agent-conversation').scrollTop=0;new Promise(r=>setTimeout(r,30))`)
      }
      await evaluate(`document.querySelector('.agent-latest').focus()`)
      for(const type of ['keyDown','char','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='char'?{text:'\r'}:{})})
      assert.equal(await evaluate(`(()=>{const c=document.querySelector('.agent-conversation');return c.scrollHeight-c.clientHeight-c.scrollTop<2&&document.querySelector('.agent-latest').hidden})()`),true)
      assert.equal(await evaluate(`document.activeElement===document.querySelector('.agent-conversation')`),true,'keyboard activation restores focus to the log')
      const focus=await evaluate(`(()=>{const c=document.querySelector('.agent-conversation'),s=getComputedStyle(c),probe=document.createElement('span');probe.style.color='var(--odk-stroke-focus)';c.append(probe);const color=getComputedStyle(probe).color;probe.remove();return {style:s.outlineStyle,width:parseFloat(s.outlineWidth),offset:parseFloat(s.outlineOffset),color:s.outlineColor,expected:color}})()`)
      assert.ok(focus.style==='solid'&&focus.width>=2&&focus.offset<=-2&&focus.color===focus.expected,'conversation focus follows the theme without clipping: '+JSON.stringify({theme,viewportWidth:width,...focus}))
      await assertComposerOverlay(theme,width)
    }
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.agent-conversation')).transitionDuration`),'0s')
    await evaluate(`document.querySelector('.agent-conversation').scrollTop=0;new Promise(r=>setTimeout(r,800))`)
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.agent-conversation')).scrollbarColor`),'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]})
    assert.equal(await evaluate(`matchMedia('(forced-colors: active)').matches`),true)
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.agent-conversation')).maskImage`),'none','forced colors retain an unmasked conversation')
    console.log('Scrollbar forced-colors:',await evaluate(`getComputedStyle(document.querySelector('.agent-conversation')).scrollbarColor`))
    console.log('PASS bottom floating latest control above messages, stable conversation, scroll-only scrollbar, keyboard and reduced motion across four themes and sizes');finish(0);return
  }
  if (process.argv.includes('--simple-conversation-only')) {
    await assertSimpleConversation();console.log('PASS calm conversation, explicit source reply, retained receipts and compact themes');finish(0);return
  }
  if (process.argv.includes('--session-reply-legacy-host')) {
    const source={key:'b'.repeat(64),revision:'c'.repeat(64),threadId:'d'.repeat(64),machine:'Synthetic Mac',sessionId:'synthetic-session',project:'/synthetic',control:'report_only',availability:'live'}
    publishStatus({state:'idle',remote:{state:'live',messages:[{id:'a'.repeat(64),text:'Synthetic completion',presentation:'assistant_update',sources:[source]}],replies:[]}})
    await evaluate('new Promise(r=>setTimeout(r,30))')
    assert.equal(await evaluate(`document.querySelector('.agent-session-reply').disabled`),true,'an old single-argument bridge cannot reply')
    assert.equal(await evaluate(`document.querySelector('.agent-session-reply').disabled`),true,'the shared task-row Reply refuses an old bridge')
    await evaluate(`document.querySelector('.agent-session-reply').dispatchEvent(new MouseEvent('click'))`)
    await evaluate(`document.querySelector('.agent-session-reply').dispatchEvent(new MouseEvent('click'));document.querySelector('textarea').value='Ordinary legacy request';document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit();new Promise(r=>setTimeout(r,30))`)
    assert.equal(await evaluate(`document.querySelector('.agent-reply-context').hidden`),true)
    assert.deepEqual(sentText,['Ordinary legacy request']);assert.deepEqual(sentReplyTo,[undefined])
    console.log('PASS legacy single-argument host never silently drops a reply reference');finish(0);return
  }
  if (process.argv.includes('--session-reply-coverage-only')) {
    await assertThreadCoverageRestore();console.log('PASS thread exit restores current coverage');finish(0);return
  }
  if (process.argv.includes('--session-reply-state-only')) {
    await assertSessionReplies({geometry:false});await assertDuplicateRemoteIds();await assertThreadProjectionUpdate();await assertThreadCoverageRestore();console.log('PASS reply state, identities, projections and coverage');finish(0);return
  }
  if (process.argv.includes('--session-reply-projection-only')) {
    await assertThreadProjectionUpdate();console.log('PASS canonical thread projection updates in place');finish(0);return
  }
  if (process.argv.includes('--thread-references-only')) {
    await assertThreadReferences();console.log('PASS stable session title, exact reply references and compact layouts');finish(0);return
  }
  if (process.argv.includes('--session-reply-duplicate-only')) {
    await assertDuplicateRemoteIds();console.log('PASS legacy duplicate message identities and ambiguous references');finish(0);return
  }
  if (process.argv.includes('--session-reply-only')) {
    await assertSessionReplies();await assertDuplicateRemoteIds();await assertThreadProjectionUpdate();console.log('PASS explicit session replies, durable thread, retained draft and compact themes');finish(0);return
  }
  if (process.argv.includes('--onee-preview-only')) {
    await evaluate(`odkTheme.set('instrument');document.fonts.ready`)
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'odk-onee-animation-'))
    const rect=await evaluate(`(()=>{const r=document.querySelector('.agent-head').getBoundingClientRect();return {x:Math.floor(r.x+r.width/2-160),y:Math.floor(r.y-8),width:320,height:240}})()`)
    let frame=0
    const stages=[{state:'idle'},{state:'starting'},{state:'recording'},{state:'transcribing'},{state:'thinking'},{state:'idle',agents:{state:'live',tasks:[{taskId:'synthetic',identity:{name:'Synthetic checker',avatar:'code'},state:'running'}]}},{state:'thinking',message:'Synthetic reply preview'},{state:'idle',message:'Synthetic completed reply'},{state:'error'},{state:'unavailable'},{state:'idle'}]
    for(const stage of stages) {
      publishStatus(stage)
      for(let sample=0;sample<8;sample++) {
        // These fixed timeline holds are for the animation recording, not readiness assertions.
        await new Promise(resolve=>setTimeout(resolve,125))
        fs.writeFileSync(path.join(directory,String(frame++).padStart(4,'0')+'.png'),(await capturePaintedPage(win,rect)).toPNG())
      }
    }
    console.log('ONEE_ANIMATION_FRAMES '+JSON.stringify({directory,frames:frame,fps:8,synthetic:true}))
    finish(0);return
  }
  if (process.argv.includes('--onee-flow-only')) {
    await until(`typeof odkOneeSdk?.create==='function'&&!!document.querySelector('.agent-avatar .bs-avatar svg')`, 'local Onee engine loads under CSP')
    const fallback = fs.readFileSync(path.join(__dirname, '../src/renderer/avatars/onee.svg'), 'utf8')
    const neutral = await evaluate(`(()=>{
      const host = document.createElement('span')
      const avatar = odkOneeSdk.create(host, { defaultExpression: 'neutral' })
      const paths = [...host.querySelectorAll('path[fill]')].map(path => [path.getAttribute('d'), path.getAttribute('fill')])
      avatar.destroy()
      return paths
    })()`)
    assert.deepEqual(neutral, [...fallback.matchAll(/<path d="([^"]+)" fill="([^"]+)"/g)].map(([,d,fill])=>[d,fill]), 'Onee keeps the saved neutral outline, asymmetric eyes and colors')
    await evaluate(`window.oneeSvg=document.querySelector('.agent-avatar svg');window.oneePolicyErrors=[];document.addEventListener('securitypolicyviolation',event=>oneePolicyErrors.push(event.violatedDirective));window.oneePaths=()=>[...document.querySelectorAll('.agent-avatar svg path')].map(n=>n.getAttribute('d')).join('|');void 0`)
    for(const [state,phase]of [['starting','preparing'],['recording','listening'],['transcribing','transcribing'],['thinking','thinking']]) {
      const before=await evaluate('oneePaths()')
      publishStatus({state})
      await until(`document.querySelector('.agent-avatar').dataset.phase==='${phase}'`, 'Onee '+phase)
      await until(`oneePaths()!==${JSON.stringify(before)}`, 'Onee geometry animates '+phase)
      assert.equal(await evaluate(`document.querySelector('.agent-avatar svg')===oneeSvg`),true,'service frames preserve the live Onee scene')
      if(state==='thinking')assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Thinking...','thinking has its own caption and pose')
      if(state==='thinking')assert.equal(await evaluate(`document.querySelector('.agent-mic-label').textContent`),'Tap to talk','voice field does not repeat Thinking...')
    }
    publishStatus({state:'thinking',message:'Synthetic streaming reply'})
    await until(`document.querySelector('.agent-avatar').dataset.phase==='replying'`, 'Onee follows streamed output')
    assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Thinking...','streaming caption and avatar follow the same phase')
    assert.equal(await evaluate(`document.querySelector('.agent-mic-label').textContent`),'Tap to talk','voice field does not repeat reply progress')
    const reactionStart = Date.now()
    publishStatus({state:'idle',message:'Synthetic completed reply'})
    await until(`document.querySelector('.agent-avatar').dataset.phase==='complete'`, 'completion reaction starts')
    await until(`document.querySelector('.agent-avatar').dataset.phase==='idle'`, 'completion reaction returns to idle')
    const reaction = require('../src/renderer/avatars/onee.avatar.json').animations['response-complete']
    assert.ok(Date.now() - reactionStart >= reaction.steps.reduce((ms, step) => ms + step.transitionMs + step.holdMs, 0), 'completion plays every step')
    publishStatus({state:'idle',agents:{state:'live',tasks:[{taskId:'synthetic',identity:{name:'Synthetic checker',avatar:'code'},state:'running'}]}})
    await until(`document.querySelector('.agent-avatar').dataset.phase==='working'`, 'running child keeps the working pose')
    assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`),'Thinking...','running child caption matches the working avatar')
    publishStatus({state:'idle'})
    await until(`document.querySelector('.agent-avatar').dataset.phase==='idle'`, 'idle returns when the child finishes')
    assert.equal(await evaluate(`document.querySelector('.agent-state').hidden`),true,'idle stays quiet when no child is running')
    for(const state of ['error','unavailable']) {publishStatus({state});await until(`document.querySelector('.agent-avatar').dataset.phase==='${state}'`,'Onee '+state)}
    await evaluate(`Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))`)
    assert.equal(await evaluate(`document.querySelector('.agent-avatar').dataset.playback`),'paused')
    const paused=await evaluate('oneePaths()');await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');assert.equal(await evaluate('oneePaths()'),paused,'background frame stays paused')
    await evaluate(`delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))`)
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    await until(`document.querySelector('.agent-avatar').dataset.playback==='reduced'`, 'reduced motion reacts to preference changes')
    publishStatus({state:'recording'});await until(`document.querySelector('.agent-avatar').dataset.phase==='listening'`, 'static listening pose')
    const reduced=await evaluate('oneePaths()');await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');assert.equal(await evaluate('oneePaths()'),reduced,'reduced pose does not animate')
    publishStatus({state:'idle'});await until(`document.querySelector('.agent-avatar').dataset.phase==='idle'`,'static idle pose')
    const idlePose=await evaluate('oneePaths()')
    publishStatus({state:'thinking'});await until(`document.querySelector('.agent-avatar').dataset.phase==='thinking'`,'static dedicated thinking pose')
    assert.notEqual(await evaluate('oneePaths()'),idlePose,'thinking has its own visible pose rather than the idle avatar')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]})
    await until(`document.querySelector('.agent-avatar').dataset.playback==='playing'`, 'motion resumes with preference')
    publishStatus({state:'idle'});await until(`document.querySelector('.agent-avatar').dataset.phase==='idle'`, 'idle before rejected microphone')
    micAccepted=false;await evaluate(`document.querySelector('.agent-composer .agent-mic').click()`);await until(`document.querySelector('.agent-avatar').dataset.phase==='error'`, 'microphone rejection ends preparing animation');micAccepted=true
    publishStatus({state:'idle',message:''});await until(`document.querySelector('.agent-avatar').dataset.phase==='idle'`, 'idle before ordinary text')
    textAccepted=false;await evaluate(`document.querySelector('.agent-keys').click();document.querySelector('.agent-composer textarea').value='Synthetic refused request';document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit()`)
    await until(`document.querySelector('.agent-avatar').dataset.phase==='error'`, 'ordinary rejected receipt ends sending animation')
    assert.equal(await evaluate(`document.querySelector('.agent-composer textarea').value`),'Synthetic refused request','rejected send preserves draft');textAccepted=true
    assert.deepEqual(await evaluate('oneePolicyErrors'),[],'animation does not weaken or violate CSP')
    publishStatus({state:'thinking'});await evaluate(`document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))`);fs.writeFileSync(path.join(os.tmpdir(),'odk-agent-capsule-thinking.png'),await capturePaintedFrame());
    publishStatus({state:'idle'});await evaluate('document.fonts.ready');fs.writeFileSync(path.join(os.tmpdir(),'odk-onee-flow.png'),await capturePaintedFrame())
    console.log('ONEE_FLOW_PASS: actual SVG motion, all request phases, completion, error, hidden pause, reduced motion and unchanged CSP')
    finish(0);return
  }
  if(process.argv.includes('--capsule-only')) { await assertCapsuleStack();finish(0);return }
  if (process.argv.includes('--agent-reference-only')) {
    await assertCapsuleStack()
    assert.equal(await evaluate(`document.querySelector('.agent-input-avatar')`),null,'the composer does not duplicate the animated avatar')
    assert.equal(await evaluate(`document.querySelector('.agent-identity .agent-capsule').contains(document.querySelector('.agent-state'))`),true,'name and status share one capsule')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    publishStatus({state:'idle'})
    const failures=[]
    for(const theme of ['instrument','pixel','border-beam','liquid-glass']){
      for(const [width,height] of [[1280,800],[1920,1280],[960,640],[480,854],[320,480]]){
        await resize(width,height)
        await evaluate(`(async()=>{await odkTheme.set('${theme}');window.dispatchEvent(new Event('resize'));await document.fonts.ready;await new Promise(r=>setTimeout(r,100))})()`)
        const layout=await evaluate(`(()=>{
          const list=document.querySelector('.agent-conversation'),conversation=list.getBoundingClientRect();
          const inputRow=document.querySelector('.agent-input-row').getBoundingClientRect(),noToggle=!document.querySelector('.agent-command-toggle'),avatar=document.querySelector('.agent-avatar').getBoundingClientRect(),identity=document.querySelector('.agent-identity'),pill=identity.querySelector('.agent-capsule').getBoundingClientRect(),panel=document.querySelector('.agent-panel').getBoundingClientRect(),composer=document.querySelector('.agent-composer').getBoundingClientRect();
          const head=document.querySelector('.agent-head'),headStyle=getComputedStyle(head),headBounds=head.getBoundingClientRect();
          const onee=document.querySelector('.agent-avatar .bs-avatar svg'),pillStyle=getComputedStyle(identity.querySelector('.agent-capsule'));
          const bounds=onee.getBBox(),matrix=onee.getScreenCTM(),artTop=new DOMPoint(bounds.x,bounds.y).matrixTransform(matrix).y,artBottom=new DOMPoint(bounds.x,bounds.y+bounds.height).matrixTransform(matrix).y;
          const hasOutline = pillStyle.borderTopWidth === '1px' && !['transparent', 'rgba(0, 0, 0, 0)'].includes(pillStyle.borderTopColor)
          const transparent = style=>style.backgroundColor==='rgba(0, 0, 0, 0)'&&style.backgroundImage==='none'&&style.backdropFilter==='none'
          const transparentHeader = transparent(headStyle) && transparent(getComputedStyle(onee.closest('.agent-avatar')))
          const piStatus = document.getElementById('sb-pi-status')
          for (const transition of piStatus.getAnimations()) transition.finish()
          const piStyle = getComputedStyle(piStatus)
          const probe=document.createElement('span');probe.style.color='var(--odk-elevated)';document.body.append(probe)
          const elevated=getComputedStyle(probe).color;probe.remove()
          const themedFill = pillStyle.backgroundColor === elevated &&
            ['backgroundImage', 'backdropFilter'].every(property => pillStyle[property] === piStyle[property])
          return {visibleTop:Math.abs(artTop-headBounds.top)<=6,artSize:Math.abs(onee.getBoundingClientRect().height-avatar.width)<1,unclipped:getComputedStyle(document.querySelector('.agent-avatar')).overflow==='visible',visibleOverlap:artBottom>pill.top&&artBottom-pill.top<avatar.height*0.25,onee:!!onee&&onee.getAttribute('viewBox')==='-150 -150 300 300'&&onee.querySelectorAll('path[d]').length>=4,sharedCapsule:hasOutline&&identity.querySelector('.agent-capsule').contains(document.querySelector('.agent-state')), centered:Math.abs(avatar.x+avatar.width/2-(panel.x+panel.width/2))<1,topAligned:Math.abs(avatar.top-headBounds.top)<1,overlap:avatar.bottom-pill.top>=avatar.height*0.12&&avatar.bottom-pill.top<=avatar.height*0.2,transparentHeader,themedFill,scrollsUnderHeader:conversation.top<=headBounds.top&&conversation.bottom>headBounds.bottom,clearStart:conversation.top+parseFloat(getComputedStyle(list).paddingBlockStart)>=headBounds.bottom,editor:!identity.hidden&&pill.height>=44,composer:composer.bottom<=panel.bottom&&composer.right<=panel.right&&inputRow.width>=panel.width-45&&composer.width>=panel.width-45&&noToggle,conversation:conversation.height>=40&&conversation.bottom>=composer.bottom&&conversation.bottom<=panel.bottom+1,noStateFooter:document.querySelector('.agent-state').closest('.agent-head')!==null};
        })()`)
        const readingSpace=await evaluate(`(()=>{const head=document.querySelector('.agent-head'),avatar=document.querySelector('.agent-avatar .bs-avatar svg'),pane=document.getElementById('personal-agent').getBoundingClientRect(),bounds=avatar.getBBox(),matrix=avatar.getScreenCTM(),top=new DOMPoint(bounds.x,bounds.y).matrixTransform(matrix).y;return {header:head.getBoundingClientRect().height,avatarTop:top-pane.top}})()`)
        assert.ok(readingSpace.header<=(width<640?92:120),theme+' '+width+': the idle identity leaves space for messages '+JSON.stringify(readingSpace))
        assert.ok(readingSpace.avatarTop>=0&&readingSpace.avatarTop<=6,theme+' '+width+': visible avatar stays close to the State Bar without clipping '+JSON.stringify(readingSpace))
        for(const [name,ok] of Object.entries(layout))if(!ok)failures.push(theme+' '+width+': '+name)
      }
    }
    assert.deepEqual(failures,[],'Reference Agent layout')
    await resize(1280,800)
    await evaluate(`(async()=>{await odkTheme.set('instrument');window.dispatchEvent(new Event('resize'));await new Promise(r=>setTimeout(r,80))})()`)
    for(let i=0;i<16;i++)publishStatus({state:'idle',notifications:[{id:'reference-'+i,message:'A real notification fixture '+i+'. '+ 'Content remains readable. '.repeat(6)}]})
    await evaluate('new Promise(r=>setTimeout(r,60))')
    const scroll=await evaluate(`(()=>{const list=document.querySelector('.agent-conversation'),composer=document.querySelector('.agent-composer');window.referenceComposerY=composer.getBoundingClientRect().y;list.scrollTop=0;list.dispatchEvent(new Event('scroll'));return {overflow:list.scrollHeight>list.clientHeight,latest:!document.querySelector('.agent-latest').hidden,fixed:Math.abs(composer.getBoundingClientRect().y-referenceComposerY)<1}})()`)
    assert.ok(scroll.overflow&&scroll.latest&&scroll.fixed,JSON.stringify(scroll))
    const settleConversationMask=async (unmasked=false)=>{
      // A native paint ACK can belong to the frame before this style update.
      // Let the requested mask reach rendering before capturing compositor pixels.
      const mask=await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(getComputedStyle(document.querySelector('.agent-conversation')).maskImage))))`)
      if(unmasked)assert.equal(mask,'none','the plain comparison frame has no mask')
      else {
        assert.match(mask,/linear-gradient.*rgb\(0, 0, 0\)/,'the conversation keeps a progressive top fade')
      }
    }
    function changedPixels(before, after) {
      assert.equal(before.length, after.length)
      let changed=0
      for(let i=0;i<before.length;i+=4)if(before[i]!==after[i]||before[i+1]!==after[i+1]||before[i+2]!==after[i+2])changed++
      return changed
    }
    const firstEdge=await evaluate(`(()=>{
      const bubble=document.querySelector('.agent-conversation .agent-message-bubble'),box=bubble.getBoundingClientRect();
      // Sample the leading edge away from the floating latest control.
      return {x:Math.floor(box.left+parseFloat(getComputedStyle(bubble).borderTopLeftRadius)+8),y:Math.ceil(box.top)+2,width:80,height:6};
    })()`)
    await settleConversationMask()
    const softenedEdge=(await capturePaintedPage(win,firstEdge)).toBitmap()
    await evaluate(`document.querySelector('.agent-conversation').style.maskImage='none'`)
    await settleConversationMask(true)
    const fullEdge=(await capturePaintedPage(win,firstEdge)).toBitmap()
    await evaluate(`document.querySelector('.agent-conversation').style.removeProperty('mask-image')`)
    await settleConversationMask()
    assert.ok(changedPixels(softenedEdge,fullEdge)>=16,'the first bubble starts inside the fade before the text')
    for(const theme of ['instrument','pixel','border-beam','liquid-glass']){
      await evaluate(`(async()=>{await odkTheme.set('${theme}');await document.fonts.ready;await new Promise(r=>setTimeout(r,40));const list=document.querySelector('.agent-conversation'),first=list.querySelector('.agent-message');list.scrollTop+=first.getBoundingClientRect().top-list.getBoundingClientRect().top+20})()`)
      await settleConversationMask()
      const regions=await evaluate(`(()=>{
        const list=document.querySelector('.agent-conversation'),head=document.querySelector('.agent-head')
        const pill=document.querySelector('.agent-capsule').getBoundingClientRect()
        const x=Math.floor(pill.left+pill.width/2),y=Math.floor(pill.bottom-8)
        const sideX=Math.floor((list.getBoundingClientRect().left+pill.left)/2)
        const hit=document.elementFromPoint(x,y)
        return {messageBehindHeader:!!hit?.closest('.agent-message'),x,y,sideX,scrollTop:list.scrollTop,header:head.getBoundingClientRect().top}
      })()`)
      assert.ok(regions.messageBehindHeader,theme+': the outlined capsule passes input to the message below it '+JSON.stringify(regions))
      const sideCrop={x:regions.sideX-10,y:regions.y-2,width:20,height:5}
      const fadeCrop=await evaluate(`(()=>{const r=document.querySelector('.agent-conversation').getBoundingClientRect();return{x:Math.ceil(r.left+4),y:Math.ceil(r.top),width:Math.min(180,Math.floor(r.width-8)),height:12}})()`)
      const withMessage=(await capturePaintedPage(win,sideCrop)).toBitmap()
      let withoutMessage,withoutTopMessage
      try {
        await evaluate(`document.querySelector('.agent-conversation').style.visibility='hidden'`)
        await settleConversationMask()
        withoutMessage=(await capturePaintedPage(win,sideCrop)).toBitmap()
        withoutTopMessage=(await capturePaintedPage(win,fadeCrop)).toBitmap()
      } finally {
        await evaluate(`document.querySelector('.agent-conversation').style.removeProperty('visibility')`)
        await settleConversationMask()
      }
      assert.ok(changedPixels(withMessage,withoutMessage)>=16,theme+': the native image shows the message beside the capsule')
      const faded=(await capturePaintedPage(win,fadeCrop)).toBitmap()
      let plain, plainSide
      try {
        await evaluate(`document.querySelector('.agent-conversation').style.maskImage='none'`)
        await settleConversationMask(true)
        plain=(await capturePaintedPage(win,fadeCrop)).toBitmap()
        plainSide=(await capturePaintedPage(win,sideCrop)).toBitmap()
      } finally {
        await evaluate(`document.querySelector('.agent-conversation').style.removeProperty('mask-image')`)
        await settleConversationMask()
      }
      const changed=changedPixels(faded,plain)
      assert.ok(changed>=16,theme+': the native image shows the top fade: '+changed)
      let topSignal=0,fullTopSignal=0
      for(let i=0;i<faded.length;i+=4)for(let channel=0;channel<3;channel++){
        topSignal+=Math.abs(faded[i+channel]-withoutTopMessage[i+channel])
        fullTopSignal+=Math.abs(plain[i+channel]-withoutTopMessage[i+channel])
      }
      assert.ok(fullTopSignal>0&&topSignal/fullTopSignal>=0.15&&topSignal/fullTopSignal<0.9,
        theme+': scrolling content is visible at the top instead of black '+JSON.stringify({ratio:topSignal/fullTopSignal}))
      console.log('HEADER_CONTENT_VISIBLE '+JSON.stringify({theme,topVisibility:topSignal/fullTopSignal}))
      const captureDir=process.argv.find(arg=>arg.startsWith('--capture-dir='))?.slice('--capture-dir='.length)
      if(captureDir){
        fs.mkdirSync(captureDir,{recursive:true})
        const bounds=await evaluate(`(()=>{const r=document.getElementById('personal-agent').getBoundingClientRect();return{x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width),height:Math.min(360,Math.floor(r.height))}})()`)
        fs.writeFileSync(path.join(captureDir,'header-'+theme+'.png'),(await capturePaintedPage(win,bounds)).toPNG())
      }
      assert.ok(changedPixels(withMessage,plainSide)>=16,theme+': the native image shows the message fading beside the capsule')
      let visibleSignal=0,fullSignal=0
      for(let i=0;i<withMessage.length;i+=4)for(let channel=0;channel<3;channel++){
        visibleSignal+=Math.abs(withMessage[i+channel]-withoutMessage[i+channel])
        fullSignal+=Math.abs(plainSide[i+channel]-withoutMessage[i+channel])
      }
      assert.ok(fullSignal>0&&visibleSignal/fullSignal>=0.45,theme+': messages beside the capsule retain visible contrast '+JSON.stringify({ratio:visibleSignal/fullSignal}))
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',x:regions.x,y:regions.y,deltaX:0,deltaY:80})
      const position = await evaluate(`(async()=>{
        const list = document.querySelector('.agent-conversation')
        const deadline = performance.now() + 2000
        while (list.scrollTop <= ${regions.scrollTop} && performance.now() < deadline) {
          await new Promise(resolve => requestAnimationFrame(resolve))
        }
        return {scrollTop:list.scrollTop, header:document.querySelector('.agent-head').getBoundingClientRect().top}
      })()`)
      assert.ok(position.scrollTop > regions.scrollTop && Math.abs(position.header - regions.header) < 1,
        theme+': native wheel scrolls through the stationary header '+JSON.stringify({before:regions,after:position}))
    }
    fs.writeFileSync(path.join(os.tmpdir(),'odk-agent-filled-capsule.png'),(await capturePaintedPage(win)).toPNG())
    await assertThreadNavigationInput()
    await evaluate(`document.querySelector('.agent-latest').click()`)
    assert.equal(await evaluate(`(()=>{const n=document.querySelector('.agent-conversation');return n.scrollHeight-n.clientHeight-n.scrollTop<2})()`),true)
    for(const theme of ['instrument','pixel','border-beam','liquid-glass']){
      await resize(320,480)
      await evaluate(`odkTheme.set('${theme}')`)
      await evaluate(personalAgentIdentityScript('中文'.repeat(20)))
      const label=await evaluate(`(()=>{const n=document.querySelector('.agent-capsule'),r=n.getBoundingClientRect(),p=document.querySelector('.agent-panel').getBoundingClientRect();n.click();n.focus();return {name:document.querySelector('.agent-name').textContent,focused:document.activeElement===n,editor:!!document.querySelector('.agent-identity-form'),inside:r.left>=p.left&&r.right<=p.right}})()`)
      assert.deepEqual(label,{name:'中文'.repeat(20),focused:false,editor:false,inside:true},theme+': saved names remain contained without editing controls')
    }
    await resize(1280,800)
    await evaluate(personalAgentIdentityScript('Personal Agent'))
    const errorDetail='Updates unavailable: private proposal state could not be saved. No proposal action will run.'
    publishStatus({state:'idle',proposalError:errorDetail})
    await evaluate('new Promise(r=>setTimeout(r,40))')
    const statusLayout=await evaluate(`(()=>{const summary=document.querySelector('.agent-identity .agent-capsule');return {height:summary.getBoundingClientRect().height,label:summary.getAttribute('aria-label'),name:document.querySelector('.agent-name').textContent,status:document.querySelector('.agent-state').textContent,detail:document.querySelector('.agent-status-detail')?.textContent}})()`)
    assert.ok(statusLayout.height>=44&&statusLayout.height<=84,JSON.stringify(statusLayout))
    assert.ok(statusLayout.label.includes(statusLayout.name)&&statusLayout.label.includes(statusLayout.status),JSON.stringify(statusLayout))
    assert.equal(statusLayout.detail,undefined,'full service details do not restore an editor')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]})
    assert.equal(await evaluate(`matchMedia('(forced-colors: active)').matches`),true)
    assert.equal((await capturePaintedPage(win)).isEmpty(),false,'native capture observes the forced-color document')
    assert.equal(await evaluate(`document.querySelector('[id^="odk-native-capture-"]')===null`),true,'native capture leaves no marker')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]})
    console.log('AGENT_REFERENCE_PASS')
    finish(0)
    return
  }
  if (process.argv.includes('--overview-synthesis-only')) {
    await assertAllSourceOverview()
    await assertOverviewMarkdown()
    console.log('PASS all-source generation, Widget/App palette parity, mutable accent tokens, neutral retained values and safe Markdown across four themes and three sizes')
    finish(0);return
  }
  if (process.argv.includes('--overview-refresh-only')) {
    await assertOverviewRefreshIndicator({ownerConversation:true})
    console.log('PASS Overview red dot, refresh spinner and conversation isolation')
    finish(0);return
  }
  if (process.argv.includes('--optional-judgment-only')) {
    await assertOptionalJudgmentStatus();console.log('PASS optional Jev and actual ordinary judgment readiness');finish(0);return
  }
  if (process.argv.includes('--jev-startup-only')) {
    await assertJevStartupStatus()
    console.log('PASS Jev startup checking, results, repeat frames and compact themes')
    finish(0);return
  }
  if (process.argv.includes('--personal-agent-messages-only')) {
    publishStatus({ state: 'thinking', transcript: 'Question 中文', message: 'Partial response' })
    await evaluate(`new Promise(r => setTimeout(r, 30))`)
    publishStatus({ state: 'idle', transcript: 'Question 中文', message: 'Final response' })
    await evaluate(`new Promise(r => setTimeout(r, 30))`)
    await assertNotificationMessagesAreIndependent()
    await assertRemoteConversationHistory()
    console.log('PASS Personal Agent groups questions with their replies and separates notifications')
    finish(0)
    return
  }
  await assertAllSourceOverview()
  await assertOverviewMarkdown()
  await assertOverviewRefreshIndicator()
  const compactSegments = [{ text: 'You have ' }, { text: '3 active sessions', icon: 'sessions' },
    { text: ' and ' }, { text: '2 plants at 63% moisture', icon: 'plants' },
    { text: ' today. Taipei is ' }, { text: '26°C and overcast', icon: 'weather' }, { text: '.' }]
  const compact = { state: 'live', generatedAt: Date.now(), omittedSources: 0, items: [{
    text: compactSegments.map(s => s.text).join(''), segments: compactSegments,
    sources: [{ id: 'desk', label: 'Desk readings', state: 'live', updatedAt: Date.now() }],
  }] }
  await send(compact)
  assert.equal(await evaluate(`document.querySelectorAll('.dash-fact svg').length`), 3)
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.dash-icon svg')).color === getComputedStyle(document.querySelector('.dash-fact')).color`), false, 'only icons carry source color')
  assert.ok(await evaluate(`document.querySelector('.dash-unit')?.getBoundingClientRect().width < parseFloat(getComputedStyle(document.querySelector('.dash-fact')).fontSize)`), 'Celsius unit uses compact typography')
  await send({ ...compact, items: [{ text: 'Weather 25°C.', segments: [{ text: 'Weather 25°C.', icon: 'weather' }], sources: compact.items[0].sources }] })
  assert.equal(await evaluate(`document.querySelector('.dash-token').textContent`), 'Weather', 'complete weather label stays attached')
  assert.equal(await evaluate(`document.querySelector('.dash-temperature')?.textContent`), '25°C', 'temperature and unit stay together')
  await evaluate(`window.odkTheme.set('pixel')`)
  assert.ok(await evaluate(`document.querySelector('.dash-unit-degree') && getComputedStyle(document.querySelector('.dash-unit')).fontFamily.includes('Zpix')`), 'Pixel Celsius uses pixel font and square degree')
  await evaluate(`window.odkTheme.set('instrument')`)
  await send(compact)
  assert.equal(await evaluate(`document.querySelector('#dash-narrative').tagName`), 'DIV')
  assert.equal(await evaluate(`document.querySelector('.dash-foot, .dash-provenance, #dash-agent-status, #dash-source-list')`), null)
  assert.ok(await evaluate(`(() => { const n=document.querySelector('#dash-narrative'), d=document.querySelector('.dash'), c=getComputedStyle(d); return Math.abs(n.getBoundingClientRect().width-(d.clientWidth-parseFloat(c.paddingLeft)-parseFloat(c.paddingRight))) < 2 })()`), 'home uses full content width')

  for (const [change, direction] of [['+1.23%', 'up'], ['-1.23%', 'down'], ['0.00%', undefined]]) {
    const text = `Today change is ${change}.`
    const frame = { ...compact, items: [{ text, segments: [{ text, icon: 'portfolio' }], sources: [{ id: 'futu', label: 'Futu', state: 'live' }] }] }
    await send(frame)
    assert.equal(await evaluate(`document.querySelector('.dash-change')?.textContent`), change)
    assert.equal(await evaluate(`document.querySelector('.dash-change')?.dataset.direction`), direction)
    await send({ ...frame, state: 'loading' })
    assert.equal(await evaluate(`document.querySelector('.dash-change')?.dataset.direction`), undefined)
  }
  await send(compact)

  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    for (const [width, height] of [[1920, 1280], [1920, 1080], [1280, 800], [1280, 776], [960, 640], [480, 854], [320, 480]]) {
      await resize(width, height)
      await evaluate(`(async () => { await odkTheme.set('${theme}'); window.dispatchEvent(new Event('resize')); await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))) })()`)
      await send(compact)
      const geometry = await evaluate(`(() => {
        const bar = document.querySelector('#status-bar'), pi = document.querySelector('#sb-pi-status')
        const metrics = odkLayout.compute(innerWidth, innerHeight)
        const cell = document.querySelector('[data-widget="odk.tile.weather"]').getBoundingClientRect()
        const pane = document.querySelector('#pages-viewport')
        return { statusHeight: bar.clientHeight, expectedHeight: metrics.statusH,
          icon: parseFloat(getComputedStyle(document.querySelector('#sb-net svg')).width), expectedIcon: metrics.barIcon,
          capsule: parseFloat(getComputedStyle(pi).borderTopWidth),
          time: parseFloat(getComputedStyle(document.querySelector('.sb-time')).fontSize),
          summaryBorder: parseFloat(getComputedStyle(document.querySelector('#home-summary')).borderTopWidth),
          squares: [...document.querySelectorAll('.widget')].filter(tile => odkGridPlacement.spanCells(tile.style.gridColumn) === 1 && odkGridPlacement.spanCells(tile.style.gridRow) === 1).map(tile => { const r = tile.getBoundingClientRect(); return Math.abs(r.width - r.height) }),
          cell: [cell.width, cell.height], columns: window.__odkGrid.cols, unit: window.__odkGrid.cellDim,
          paneWidth: pane.clientWidth, spans: ['odk.tile.pi-sessions','odk.tile.pomodoro'].map(id => document.querySelector('[data-widget="'+id+'"]').dataset.span),
          overflow: document.querySelector('.widget-grid').scrollWidth > pane.clientWidth }
      })()`)
      assert.equal(geometry.statusHeight, geometry.expectedHeight, theme + ' compact State Bar reserve')
      assert.equal(geometry.icon, geometry.expectedIcon, theme + ' original State Bar icons')
      assert.ok(geometry.capsule >= 1, 'Pi retains its outlined capsule')
      assert.ok(geometry.time >= 20, 'clock retains original display typography')
      assert.ok(Math.abs(geometry.cell[0] - geometry.cell[1]) < 1, '1x1 is square')
      assert.ok(geometry.squares.every(delta => delta < 1), 'every 1x1 Widget is square')
      assert.equal(geometry.summaryBorder, 0, 'Overview has no border in any theme')
      assert.equal(geometry.overflow, false, 'right grid has no horizontal overflow')
      assert.ok(geometry.columns <= 3, 'right grid never exceeds three columns')
      if (width >= 1280) {
        const fit = await evaluate(`(() => {
          const pane = document.querySelector('#pages-viewport').getBoundingClientRect()
          const tiles = [...document.querySelectorAll('[data-page-id="home"] .widget')].map(tile => tile.getBoundingClientRect())
          const gap = parseFloat(getComputedStyle(document.querySelector('[data-page-id="home"] .widget-grid')).gap)
          return { agentWidth: document.querySelector('#personal-agent').getBoundingClientRect().width,
            agentLeft: document.querySelector('#personal-agent').getBoundingClientRect().left,
            paneRight: pane.right, paneTop: pane.top,
            leftMargin: Math.min(...tiles.map(r => r.left)) - pane.left,
            rightMargin: pane.right - Math.max(...tiles.map(r => r.right)),
            overviewLeft: document.querySelector('#home-summary').getBoundingClientRect().left,
            overviewRight: document.querySelector('#home-summary').getBoundingClientRect().right,
            overviewBottom: document.querySelector('#home-summary').getBoundingClientRect().bottom,
            gridLeft: Math.min(...tiles.map(r => r.left)), gridRight: Math.max(...tiles.map(r => r.right)),
            bottomMargin: pane.bottom - Math.max(...tiles.map(r => r.bottom)),
            topMargin: Math.min(...tiles.map(r => r.top)) - pane.top, gap }
        })()`)
        assert.ok(fit.agentWidth >= width * 0.35 && fit.agentWidth < width * 0.6, 'Agent uses spare width beside the square canvas: ' + JSON.stringify(fit))
        assert.ok(fit.paneRight <= fit.agentLeft, 'desk sits to the left of the Agent')
        if (width === 1920) assert.ok(Math.abs(fit.leftMargin - 32) <= 1 && Math.abs(fit.rightMargin - 32) <= 1, 'square canvas has balanced 32 pixel side margins: ' + JSON.stringify(fit))
        if (width === 1920) assert.ok(fit.bottomMargin >= 16 && fit.bottomMargin < 19, 'reference canvas leaves one margin plus integer-cell rounding: ' + JSON.stringify(fit))
        assert.equal(fit.topMargin, 16, 'Widgets start one gap inside their viewport')
        assert.ok(fit.overviewBottom <= fit.paneTop, 'Overview is above the paging viewport')
        assert.equal(fit.gap, 16, 'Widget grid uses consistent expanded spacing')
        assert.ok(Math.abs(fit.overviewLeft - fit.gridLeft) <= 1 && Math.abs(fit.overviewRight - fit.gridRight) <= 1, 'Overview spans the same three columns as Widgets: ' + JSON.stringify(fit))
        if (width === 1920 && height === 1280) {
          assert.ok(await evaluate(`document.querySelector('#home-summary').scrollHeight <= document.querySelector('#home-summary').clientHeight + 1`), 'reference Overview shows its short briefing without scrolling')
        }
        const visibleHome = await evaluate(`(() => {
          const pane = document.querySelector('#pages-viewport').getBoundingClientRect()
          return Array.from(document.querySelectorAll('[data-page-id="home"] .widget')).filter(tile => {
            const r = tile.getBoundingClientRect()
            return r.left >= pane.left && r.right <= pane.right && r.top >= pane.top && r.bottom <= pane.bottom
          }).length
        })()`)
        const homeWidgetCount = await evaluate(`window.DESKTOP_LAYOUT.pages.find(page => page.id === 'home').widgets.length`)
        assert.equal(visibleHome, homeWidgetCount, `all ${homeWidgetCount} Home Widgets are fully visible on desktop panels`)
        assert.ok(await evaluate(`(() => { const page=document.querySelector('[data-page-id="home"]'); page.scrollTop=100; return page.scrollTop===0 && getComputedStyle(page).overflowY==='clip' })()`), 'Home cannot scroll vertically')
        assert.equal(geometry.columns, 3, 'wide desk uses three columns')
        assert.ok(geometry.unit >= 186, 'home uses readable square units')
        assert.equal(await evaluate(`window.__odkGrid.rows`), 2, 'Widget region has two rows')
        assert.equal(await evaluate(`document.querySelector('#pages-viewport').clientHeight`), 2 * geometry.unit + 48, 'paging viewport holds two Widget rows')
        assert.deepEqual(geometry.spans, ['kept', 'kept'], 'original instrument proportions survive')
        if (width === 1920) assert.ok(await evaluate(`Array.from(document.querySelectorAll('.widget')).every(tile => tile.getBoundingClientRect().bottom <= tile.closest('.page').getBoundingClientRect().bottom)`), 'reference panel shows complete Widget pages')
      }
      const readOverviewHeader = `(() => {
        const day = document.querySelector('.dash-wd').getBoundingClientRect()
        const date = document.querySelector('.dash-date').getBoundingClientRect()
        const baseline = selector => {
          const parent = document.querySelector(selector), marker = document.createElement('i')
          marker.style.cssText = 'display:inline-block;width:0;height:0'
          parent.append(marker)
          const y = marker.getBoundingClientRect().bottom
          marker.remove()
          return y
        }
        return { day: day.toJSON(), date: date.toJSON(), head: document.querySelector('.dash-head').getBoundingClientRect().toJSON(), grid: { cols: window.__odkGrid.cols, width: window.__odkGrid.gridW }, align: getComputedStyle(document.querySelector('.dash-head')).alignItems, sameRow: date.top < day.bottom,
          baseline: Math.abs(baseline('.dash-wd') - baseline('.dash-date')) }
      })()`
      const header = await evaluate(readOverviewHeader)
      assert.equal(header.align, 'baseline')
      assert.equal(header.sameRow, true, theme + ' ' + width + ' weekday and date share one row: ' + JSON.stringify(header))
      assert.ok(header.baseline < 1, theme + ' ' + width + ' weekday and date baselines align')
      if (width < 640) {
        const fullMonth = await evaluate(`(() => {
          const nodes=['.dash-wd','#dash-md','#dash-y'].map(selector=>document.querySelector(selector))
          const original=nodes.map(node=>node.textContent)
          try {
            ['Wed','September 30','2026'].forEach((text,index)=>{nodes[index].textContent=text})
            return ${readOverviewHeader}
          } finally { nodes.forEach((node,index)=>{node.textContent=original[index]}) }
        })()`)
        assert.equal(fullMonth.sameRow, true, theme + ' ' + width + ' full month shares the weekday row: ' + JSON.stringify(fullMonth))
        assert.ok(fullMonth.baseline < 1, theme + ' ' + width + ' full month retains the text baseline')
        assert.ok(fullMonth.day.left >= fullMonth.head.left && fullMonth.date.right <= fullMonth.head.right + 1, 'The complete full-month header fits its content row')
        const reachable = await evaluate(`(() => {
          const page=document.querySelector('[data-page-id="home"]'), original=page.scrollTop
          try {
            page.scrollTo({top:page.scrollHeight,behavior:'instant'})
            const last=[...page.querySelectorAll('.widget')].at(-1).getBoundingClientRect(), box=page.getBoundingClientRect()
            return page.scrollHeight<=page.clientHeight+1 || (page.scrollTop>0 && last.bottom<=box.bottom+1 && last.top>=box.top-1)
          } finally { page.scrollTo({top:original,behavior:'instant'}) }
        })()`)
        assert.equal(reachable,true,'The final compact Widget remains reachable through the page scroller')
      }
      const sentence = await evaluate(`(() => {
        const dash = document.querySelector('.dash')
        const paragraph = document.querySelector('#dash-narrative')
        return { text: paragraph.textContent, icons: paragraph.querySelectorAll('svg').length,
          fontSize: parseFloat(getComputedStyle(paragraph).fontSize),
          iconSizes: [...paragraph.querySelectorAll('.dash-icon svg')].map(n => n.getBoundingClientRect().width),
          iconAlign: [...paragraph.querySelectorAll('.dash-icon svg')].map(n => getComputedStyle(n).verticalAlign),
          overflow: dash.scrollWidth > dash.clientWidth + 1,
          fits: dash.scrollHeight <= dash.clientHeight + 1,
          attached: [...paragraph.querySelectorAll('.dash-token')].every(token => token.getClientRects().length === 1),
          warmColors: [...paragraph.querySelectorAll('.dash-icon[data-kind="weather"], .dash-icon[data-kind="sessions"]')].map(n => {
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1
            const ctx = canvas.getContext('2d'); ctx.fillStyle = getComputedStyle(n).color; ctx.fillRect(0, 0, 1, 1)
            const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data
            return red > blue + 10
          }),
          iconColors: [...paragraph.querySelectorAll('.dash-icon')].map(n => getComputedStyle(n).color),
          facts: [...paragraph.querySelectorAll('.dash-fact')].map(n => getComputedStyle(n).color),
          context: getComputedStyle(paragraph.querySelector('.dash-context')).color,
          pixel: [...paragraph.querySelectorAll('svg')].every(n => n.getAttribute('fill') === 'currentColor') }
      })()`)
      assert.equal(sentence.text, compact.items[0].text)
      assert.equal(sentence.icons, 3)
      assert.ok(sentence.iconSizes.length === 3 && sentence.iconSizes.every(size => size >= sentence.fontSize * 0.95 && size <= sentence.fontSize * 1.3),
        theme + ' ' + width + ' icons stay at one narrative em: ' + JSON.stringify(sentence.iconSizes) + ' / ' + sentence.fontSize)
      assert.ok(new Set(sentence.iconAlign).size === 1, theme + ' ' + width + ' icons share one optical alignment')
      assert.ok(sentence.warmColors.every(Boolean), 'weather and Pi use warm accents without blue')
      assert.equal(new Set(sentence.iconColors).size, 3, 'weather, sessions and plants have distinct restrained colors')
      assert.equal(sentence.attached, true, 'icons stay with their text')
      assert.equal(sentence.overflow, false)
      assert.ok(sentence.facts.every(color => color !== sentence.context))
      const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number).reduce((sum, channel) => sum + channel, 0) / 3
      assert.ok(luminance(sentence.context) < luminance(sentence.facts[0]),
        theme + ' ' + width + ' connectors stay below the primary fact tier: ' + JSON.stringify({ context: sentence.context, fact: sentence.facts[0] }))
      if (width >= 960) assert.equal(sentence.fits, true, theme + ' ' + width + ' compact sentence fits')
      assert.equal(sentence.pixel, theme === 'pixel')
      await send({ ...compact, state: 'loading' })
      assert.equal(await evaluate(`document.querySelectorAll('.dash-icon[data-state="live"]').length`), 0, 'retained values have no live color')
      assert.equal(await evaluate(`new Set([...document.querySelectorAll('.dash-icon')].map(n => getComputedStyle(n).color)).size`), 3, 'retained source icons retain their category colors')
      const statement = '<script>literal</script> 状态更新。' + 'Long source context with mixed 中文 readings. '.repeat(8)
      const frame = { state: 'live', generatedAt: Date.now(), omittedSources: 1, items: [{ text: statement,
        sources: [{ id: 'mail', label: 'Mail ' + '长标题'.repeat(30), state: 'stale', updatedAt: Date.now() - 60000 }] }] }
      await send(frame)
      const result = await evaluate(`(() => {
        const dash = document.querySelector('.dash');
        const text = document.querySelector('[data-briefing="agent-0"]');
        const status = document.querySelector('#dash-narrative');
        return { literal: text.textContent, script: !!text.querySelector('script'),
          overflow: dash.scrollWidth > dash.clientWidth + 1,
          controls: dash.querySelectorAll('details, summary, button, a, [tabindex]').length,
          footer: !!dash.querySelector('.dash-foot, #dash-agent-status, #dash-source-list'), live: status.getAttribute('aria-live'),
          storedFallback: dash.textContent.includes('You have') };
      })()`)
      assert.equal(result.literal, statement)
      assert.equal(result.script, false)
      assert.equal(result.overflow, false, `${theme} ${width}: no horizontal overflow`)
      assert.equal(result.controls, 0)
      assert.equal(result.footer, false)
      assert.equal(result.live, 'polite')
      assert.equal(result.storedFallback, false)
      for (const state of ['loading', 'empty', 'unavailable', 'error', 'stale']) {
        await send({ ...frame, state, items: ['loading', 'stale'].includes(state) ? frame.items : [] })
        assert.equal(await evaluate(`document.querySelector('#dash-narrative').dataset.state`), state)
        const narrative = await evaluate(`document.querySelector('#dash-narrative').textContent`)
        if (['error', 'unavailable'].includes(state)) {
          assert.equal(narrative, '')
          assert.match(await evaluate(`document.querySelector('.dash-presence').getAttribute('aria-label')`), /retry|reconnect/i)
        } else assert.ok(narrative.length > 0)
      }
      publishStatus({ state: 'error', message: '' })
      await evaluate(`new Promise(r => setTimeout(r, 30))`)
      assert.ok(await evaluate(`parseFloat(getComputedStyle(document.querySelector('.agent-input-notice')).fontSize) >= 14`), 'Agent recovery feedback clears the text floor')
      assert.equal(await evaluate(`document.querySelector('.agent-input-notice').getAttribute('role')`), 'status')
      assert.match(await evaluate(`document.querySelector('.agent-input-notice').textContent`), /Request failed.*Check status/)
      console.log(`PASS Agent home: ${theme} ${width}x${height} literal text, no metadata controls, availability, wrapping`)
    }
  }
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); new Promise(r => setTimeout(r, 80))`)
  assert.equal(await evaluate(`document.querySelectorAll('.dot')[1].classList.contains('active')`), true)
  await evaluate(`document.querySelectorAll('.dot')[0].click(); new Promise(r => setTimeout(r, 80))`)
  assert.equal(await evaluate(`document.querySelectorAll('.dot')[0].classList.contains('active')`), true)
  for (const theme of ['instrument', 'pixel', 'border-beam']) {
    await resize(1280, 800)
    await evaluate(`window.odkTheme.set('${theme}'); window.dispatchEvent(new Event('resize')); new Promise(r => setTimeout(r, 100))`)
    await send(compact)
    fs.writeFileSync(path.join(os.tmpdir(), 'odk-agent-home-' + theme + '.png'), (await capturePaintedPage(win)).toPNG())
  }
  await resize(1536, 1024)
  await evaluate(`window.dispatchEvent(new Event('resize')); new Promise(r => setTimeout(r, 100))`)
  await send(compact)
  await evaluate(`window.overviewBeforePaging = document.getElementById('home-summary'); void 0`)
  const overview = `(() => {
    const node = document.getElementById('home-summary')
    return { bounds: node.getBoundingClientRect().toJSON(), text: node.textContent,
      sameNode: node === window.overviewBeforePaging, border: parseFloat(getComputedStyle(node).borderTopWidth) }
  })()`
  const firstCard = await evaluate(overview)
  assert.ok(firstCard.bounds.height >= await evaluate('window.__odkGrid.cellDim'), 'Overview retains at least one grid row')
  assert.equal(firstCard.bounds.bottom, await evaluate(`document.getElementById('pages-viewport').getBoundingClientRect().top`), 'Overview fills spare height before the Widget viewport')
  assert.equal(firstCard.border, 0, 'Overview stays borderless')
  const swipe = await evaluate(`(() => { const r = document.querySelector('#home-summary').getBoundingClientRect(); return { x: Math.round(r.right - 30), y: Math.round(r.top + 24), end: Math.round(r.left + 30) } })()`)
  win.webContents.sendInputEvent({ type: 'mouseDown', x: swipe.x, y: swipe.y, button: 'left', clickCount: 1 })
  win.webContents.sendInputEvent({ type: 'mouseMove', x: swipe.end, y: swipe.y, button: 'left' })
  win.webContents.sendInputEvent({ type: 'mouseUp', x: swipe.end, y: swipe.y, button: 'left', clickCount: 1 })
  await evaluate(`new Promise(r => setTimeout(r, 280))`)
  assert.equal(await evaluate(`document.querySelectorAll('.dot')[1].classList.contains('active')`), true, 'swiping Overview pages the Widgets beneath it')
  assert.deepEqual(await evaluate(overview), firstCard, 'Overview stays fixed on Desk')
  for (const page of [2, 1, 0]) {
    await evaluate(`document.querySelectorAll('.dot')[${page}].click()`)
    assert.equal(await evaluate(`document.querySelectorAll('.dot')[${page}].classList.contains('active')`), true)
    assert.deepEqual(await evaluate(overview), firstCard, 'Overview keeps its bounds, content and mounted identity')
  }
  assert.equal(await evaluate(`document.querySelector('#home-summary details, #home-summary summary')`), null, 'paging never restores source controls')
  assert.equal(await evaluate(`document.querySelectorAll('#home-summary [data-plugin="odk.page.dashboard"]').length`), 1)
  const widgetSurface = await evaluate(`(() => {
    const tile = document.querySelector('.widget[data-interaction="display-only"]')
    const probe = document.createElement('span')
    probe.style.color = 'var(--odk-surface)'
    tile.append(probe)
    const result = { actual: getComputedStyle(tile).backgroundColor, expected: getComputedStyle(probe).color }
    probe.remove()
    return result
  })()`)
  assert.equal(widgetSurface.actual, widgetSurface.expected, 'Home instruments use the theme surface')
  await evaluate(personalAgentIdentityScript('Mori 中文'))
  publishStatus({ state: 'thinking', transcript: 'Question 中文', message: 'Partial' })
  await evaluate(`new Promise(r => setTimeout(r, 30))`)
  await evaluate(`window.agentStreamBubble = document.querySelector('.agent-message-bubble'); window.agentStreamBody = document.querySelector('.agent-message-assistant .agent-message-body')`)
  publishStatus({ state: 'thinking', transcript: 'Question 中文', message: 'Partial response' })
  publishStatus({ state: 'unavailable', message: '' })
  publishStatus({ state: 'thinking', transcript: 'Question 中文', message: 'Reconnected response' })
  await evaluate(`new Promise(r => setTimeout(r, 30))`)
  assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`), 1, 'reconnect keeps the streaming turn')
  publishStatus({ state: 'idle', transcript: 'Question 中文', message: 'Final response' })
  await evaluate(`new Promise(r => setTimeout(r, 30))`)
  assert.equal(await evaluate(`document.querySelectorAll('.agent-message-user').length`), 1)
  assert.equal(await evaluate(`document.querySelectorAll('.agent-message-assistant').length`), 1)
  assert.equal(await evaluate(`document.querySelector('.agent-message-assistant .agent-message-body').textContent.includes('Final response')`), true)
  assert.equal(await evaluate(`document.querySelector('.agent-message-bubble') === window.agentStreamBubble && document.querySelector('.agent-message-assistant .agent-message-body') === window.agentStreamBody && getComputedStyle(window.agentStreamBubble).backgroundColor !== 'rgba(0, 0, 0, 0)'`), true, 'streaming and reconnect retain the same message background and body')
  await assertJevStartupStatus()
  await assertNotificationMessagesAreIndependent()
  await assertRemoteConversationHistory()
  await evaluate(`delete window.agentStreamBubble; delete window.agentStreamBody`)
  assert.equal(await evaluate(`document.querySelector('.agent-name').textContent === 'Mori 中文' && document.querySelector('.agent-message-assistant').getAttribute('aria-label') === 'Mori 中文' && document.querySelector('.agent-composer textarea').getAttribute('aria-label').includes('Mori 中文')`), true)
  assert.equal(await evaluate(`document.querySelectorAll('.agent-message-name, .agent-caption, .agent-message time, .agent-message-avatar').length`), 0, 'name is shown once and messages have no timestamps or avatars')
  assert.equal(await evaluate(`document.querySelectorAll('.agent-avatar').length===1 && !!document.querySelector('.agent-avatar .bs-avatar svg') && !document.querySelector('.agent-input-avatar')`), true,'one live avatar stays in the header')
  assert.equal(await evaluate(`!document.querySelector('#personal-agent-status') && !document.querySelector('#home-desk').inert`), true)
  await evaluate(`document.querySelector('.agent-keys').click();document.querySelector('.agent-composer textarea').value = 'Typed question'; document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit(); new Promise(r => setTimeout(r, 30))`)
  assert.deepEqual(sentText, ['Typed question'])
  assert.equal(await evaluate(`document.querySelector('.agent-composer textarea').value`), '')
  publishStatus({state:'thinking',transcript:'Typed question'});publishStatus({state:'idle',transcript:'Typed question',message:'Complete'});await evaluate('new Promise(r=>setTimeout(r,30))')
  completeBeforeReceipt = true
  await evaluate(`document.querySelector('.agent-composer textarea').value = 'Fast turn'; document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit(); new Promise(r => setTimeout(r, 80))`)
  assert.equal(await evaluate(`document.querySelector('.agent-state').textContent`), '', 'receipt cannot overwrite a completed status')
  completeBeforeReceipt = false
  textAccepted = false
  await evaluate(`document.querySelector('.agent-composer textarea').value = 'Keep draft'; document.querySelector('textarea').dispatchEvent(new Event('input'));document.querySelector('.agent-composer').requestSubmit(); new Promise(r => setTimeout(r, 30))`)
  assert.equal(await evaluate(`document.querySelector('.agent-composer textarea').value`), 'Keep draft')
  assert.match(await evaluate(`document.querySelector('.agent-state').textContent`), /^$/)
  assert.match(await evaluate(`document.querySelector('.agent-input-notice').textContent`),/not sent/)
  publishStatus({state:'thinking',transcript:'Keep draft'});publishStatus({state:'idle',transcript:'Keep draft',message:'Settled'});await evaluate('new Promise(r=>setTimeout(r,30))')
  publishStatus({ state: 'recording', message: '' })
  await evaluate(`new Promise(r => setTimeout(r, 30));`)
  await evaluate(`document.querySelector('.agent-send').click(); new Promise(r => setTimeout(r, 30))`)
  assert.equal(micToggles, 1, 'the voice field stops the active recording')
  publishStatus({ state: 'idle', transcript: 'Question 中文', message: 'Final response' })
  await evaluate(`new Promise(r => setTimeout(r, 30));`)
  assert.equal(await evaluate(`document.querySelector('.agent-composer').dataset.mode`), 'keyboard', 'the composer keeps the original keyboard mode')
  assert.equal(await evaluate(`document.querySelector('.agent-composer textarea').hidden`), false, 'the completed voice request restores the original keyboard')
  assert.equal(await evaluate(`document.querySelector('.agent-keys').hidden`), true)
  await evaluate(`document.querySelector('.agent-mic').click();new Promise(r=>setTimeout(r,30))`)
  assert.equal(micToggles,2,'the keyboard microphone starts a fresh voice request')
  assert.equal(await evaluate(`document.querySelector('.agent-composer').dataset.mode`),'keyboard','voice recording preserves the selected input mode')
  publishStatus({state:'recording',level:0.5,cancelInput:true});await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelector('textarea').hidden`),true,'only actual recording replaces the keyboard')
  await evaluate(`document.querySelector('.agent-send').click();new Promise(r=>setTimeout(r,30))`)
  assert.equal(micToggles,3,'the fixed Send submits that recording')
  publishStatus({state:'idle'});await evaluate('new Promise(r=>setTimeout(r,30))')
  assert.equal(await evaluate(`document.querySelector('textarea').hidden`),false,'completion returns to the original keyboard')
  const identity = await evaluate(`document.querySelector('.agent-name').textContent`)
  for (const theme of ['instrument', 'pixel', 'border-beam']) {
    await resize(320, 480)
    await evaluate(`odkTheme.set('${theme}'); window.dispatchEvent(new Event('resize'))`)
    await evaluate(personalAgentIdentityScript('中文'.repeat(20)))
    const nameLayout = await evaluate(`(() => { const panel = document.querySelector('.agent-panel').getBoundingClientRect(), composer = document.querySelector('.agent-composer').getBoundingClientRect(); return { fits: composer.bottom <= panel.bottom && composer.right <= panel.right, conversation: document.querySelector('.agent-conversation').clientHeight } })()`)
    assert.ok(nameLayout.fits && nameLayout.conversation >= 40, JSON.stringify({ theme, nameLayout }))
    assert.equal(await evaluate(`(() => { window.dispatchEvent(new CustomEvent('odk-gamepad-state', { detail: { connected: true, readable: true, id: 'Fixture pad' } })); const bar = document.querySelector('#status-bar').getBoundingClientRect(), pad = document.querySelector('#sb-pad').getBoundingClientRect(), pi = document.querySelector('#sb-pi-status').getBoundingClientRect(); return pad.width > 0 && pad.bottom <= bar.bottom && pad.right <= bar.right && (pi.right <= pad.left || pad.right <= pi.left) })()`), true, 'compact gamepad and Pi status remain inside separate bounds')
    await evaluate(`window.dispatchEvent(new CustomEvent('odk-gamepad-state', { detail: { connected: false } }))`)
  }
  await resize(1536, 1024)
  await evaluate(personalAgentIdentityScript(identity))
  await evaluate(`window.dispatchEvent(new Event('resize'))`)
  await evaluate(`document.querySelectorAll('.dot')[1].click()` )
  await evaluate(`document.querySelector('.agent-composer textarea').focus(); document.querySelector('.agent-composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`)
  assert.equal(await evaluate(`document.querySelectorAll('.dot')[1].classList.contains('active')`), true)
  for (const theme of ['instrument', 'pixel', 'border-beam']) {
    await evaluate(`window.odkTheme.set('${theme}'); document.querySelectorAll('.dot')[0].click(); new Promise(r => setTimeout(r, 100))`)
    assert.equal(await evaluate(`document.querySelector('.agent-name').textContent`), identity)
    fs.writeFileSync(path.join(os.tmpdir(), 'odk-home-stress-' + theme + '.png'), (await capturePaintedPage(win)).toPNG())
  }
  await resize(1920, 1280)
  for (const theme of ['instrument', 'pixel', 'border-beam']) {
    await evaluate(`window.odkTheme.set('${theme}'); window.dispatchEvent(new Event('resize')); void document.body.offsetHeight; document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`)
    await send(compact)
    fs.writeFileSync(path.join(os.tmpdir(), 'odk-home-failure-grid-' + theme + '.png'), (await capturePaintedPage(win)).toPNG())
  }
  await assertSessionReplies()
  await assertDuplicateRemoteIds()
  await assertThreadProjectionUpdate()
  await assertThreadReferences()
  await assertThreadCoverageRestore()
  console.log('PASS resident Agent identity, typed input, streaming, retained draft, fixed Overview and independent Agent')
  console.log('PASS keyboard and pointer paging remain usable; fixture capture saved')
  finish(0)
}).catch(error => { console.error(error); finish(1) })
