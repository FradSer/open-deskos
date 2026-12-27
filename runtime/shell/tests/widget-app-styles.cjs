const { projectFutuPresentation } = require('../src/plugins/readings/futu')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow, ipcMain } = require('electron')
if (process.platform === 'linux') app.disableHardwareAcceleration()
ipcMain.handle('odk-personal-agent-consumer-ready', () => ({ accepted: false }))
const { installPiPageCompatibilityFixture } = require('./helpers/pi-page-compatibility.cjs')
ipcMain.handle('odk-remote-link-state', () => ({ state: 'disconnected', sequence: 0 }))
ipcMain.handle('odk-renderer-development-plugins', () => [])
ipcMain.handle('odk-personal-agent-status', () => ({ state: 'unavailable' }))
const { createAppManagerEndpoint } = require('../src/app-manager-endpoint')
const { resolvePages } = require('./helpers/pages')

const root = path.resolve(__dirname, '..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-widget-styles-'))
app.setPath('userData', profile)
app.on('will-quit', () => {
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch { /* Windows can retain the profile lock during shutdown. */ }
})
const longPath = `/workspace/${'long-workspace-segment/'.repeat(8)}project`
let quota = { state: 'unconfigured' }
// Layout ids resolve to page positions once the renderer is loaded.
let PAGES = { dot: () => { throw new Error('pages not resolved') }, surface: () => { throw new Error('pages not resolved') } }
let completeQuotaRefresh = null
let scanFails = false
let sessions = {
  source: { kind: 'local', label: 'Local' },
  summary: { running: 2, settled: 0, total: 2, workspacesCount: 2 },
  sessions: [{
    status: 'running', pid: 4102, uuid: 'session-identifier-'.repeat(6),
    workspaceName: 'Desk runtime', cwd: longPath, startedAt: Date.now() - 60000,
    latestGoal: 'Keep complete process details readable at every supported window size.',
    command: `pi --session ${longPath}/session.jsonl`,
    modifiedFiles: [`${longPath}/renderer/surface.js`],
    activity: 'bash: pnpm test',
  }, {
    status: 'running', pid: 4207, uuid: 'second-session-identifier-'.repeat(4),
    workspaceName: 'Second desk', cwd: '/workspace/second', startedAt: Date.now() - 120000,
    latestGoal: '<skill name="marketing" location="/test/SKILL.md">\nInstructions\n</skill>\n\nLaunch the beta campaign.',
    command: 'pi --resume',
    modifiedFiles: [],
    activity: 'thinking: reviewing the switcher',
  }],
}
const sessionEventKinds = ['user', 'thinking', 'tool', 'result', 'assistant']
let sessionEvents = {
  ok: true,
  truncated: true,
  events: Array.from({ length: 40 }, (_, index) => ({
    kind: sessionEventKinds[index % sessionEventKinds.length],
    text: `session event line ${index + 1} of a bounded operating stream`,
  })),
}
const endpoint = createAppManagerEndpoint()
ipcMain.handle('odk-opencode-go-status', () => completeQuotaRefresh
  ? new Promise(resolve => { completeQuotaRefresh = () => resolve(quota) })
  : quota)
ipcMain.handle('odk-hydra-status', () => ({ configured: false, connected: false, env: null, nodes: [] }))
ipcMain.handle('odk-pi-sessions', () => {
  if (scanFails) throw new Error('Scanner test failure')
  return sessions
})
ipcMain.handle('odk-pi-session-events', () => {
  if (scanFails) throw new Error('Scanner test failure')
  return sessionEvents
})
ipcMain.handle('odk-app-manager-list', () => endpoint.list())
ipcMain.handle('odk-app-manager-intent', (_event, intent) => endpoint.dispatch(intent))
ipcMain.handle('odk-app-manager-state', (_event, id) => endpoint.get(id))
let publishedRemoteState = null
ipcMain.handle('odk-remote-publish-page-state', (_event, state) => { publishedRemoteState = state; return true })
ipcMain.handle('odk-weread-highlight', () => ({ status: 'unconfigured', highlight: null }))
ipcMain.handle('odk-futu-holdings', () => projectFutuPresentation({ state: 'live', service: 'futu-poller', snapshot: { totals: { marketVal: 313835.5, plVal: 5946.95, plRatio: 0.0193 }, positions: [ { code: 'US.TEM', marketVal: 7311, dayRatio: 0.031 }, { code: 'US.SDGR', marketVal: 5373, dayRatio: -0.012 }, { code: 'US.TSLA', marketVal: 7067, dayRatio: 0.0074 } ] }, updatedAt: Date.now() }))
ipcMain.handle('odk-weather-status', () => ({ status: 'live', place: 'Shenzhen', current: { temperature: 25, unit: '°C', condition: 'Partly cloudy', sky: 'cloud', code: 2 }, daily: { high: 27, low: 21 }, updatedAt: Date.now(), hint: null, error: null }))
ipcMain.handle('odk-user-apps-list', () => ({ ok: true, apps: [] }))

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let failures = 0
function check(name, value, detail) {
  console.log(`${value ? 'PASS' : 'FAIL'} ${name}`)
  if (!value) {
    failures += 1
    if (detail) console.log(JSON.stringify(detail))
  }
}

async function resize(win, width, height) {
  win.setContentSize(width, height)
  await win.webContents.executeJavaScript(`window.dispatchEvent(new Event('resize'))`)
  for (let i = 0; i < 100; i += 1) {
    // Both axes must settle: waiting on width alone measures a stale row height,
    // which reports spurious text overflow against not-yet-resized tiles.
    if (await win.webContents.executeJavaScript(`window.__odkGrid?.width === ${width} && window.__odkGrid?.height === ${height}`)) break
    await delay(20)
  }
  await delay(300)
}

async function page(win, index) {
  await win.webContents.executeJavaScript(`document.querySelectorAll('.dot')[${index}].click()`)
  await delay(300)
}

// AI usage is a Widget App, not a desktop page: the Widget opens the App and
// the App owns the quota surface, so the checks drive the App view.
async function openQuota(win) {
  await win.webContents.executeJavaScript(`(async()=>{
    if(odkAppPlatform.active()?.appId!=='quota')await odkAppPlatform.openApp({appId:'quota'})
    const deadline=performance.now()+4000
    while(!document.querySelector('#app-runtime .quota-card')){
      if(performance.now()>deadline)throw Error('Quota App did not render');await new Promise(resolve=>setTimeout(resolve,10))}
  })()`)
  await delay(150)
}

async function closeQuota(win) {
  await win.webContents.executeJavaScript(`(async()=>{ if(odkAppPlatform.active()?.appId==='quota') await odkAppPlatform.closeApp() })()`)
  await delay(100)
}

async function quotaAppPage(win, label) {
  await openQuota(win)
  const result = await win.webContents.executeJavaScript(`(() => {
    const surface = document.querySelector('#app-runtime .quota-app-host')
    const failures = []
    for (const el of surface.querySelectorAll('*')) {
      if (el.closest('[hidden]') || el.classList.contains('sr-only') || !el.getClientRects().length || el instanceof SVGElement) continue
      if (el.scrollWidth > el.clientWidth + 2) failures.push(el.className || el.tagName)
    }
    const controls = [...surface.querySelectorAll('button, input, summary')].filter(el => el.getClientRects().length)
    return { failures, targets: controls.every(el => el.getBoundingClientRect().height >= 44) }
  })()`)
  check(`${label}: Quota App wraps all content: ${result.failures.join(', ')}`, result.failures.length === 0)
  check(`${label}: Quota App uses touch-sized controls`, result.targets)
  await closeQuota(win)
}

async function widgets(win, label) {
  await page(win, PAGES.dot('home'))
  const result = await win.webContents.executeJavaScript(`(() => {
    const failures = []
    const tiles = [...document.querySelectorAll('.widget')]
    for (const tile of tiles) {
      const rect = tile.getBoundingClientRect()
      if (tile.closest('.page')?.dataset.pageId === 'home' && Math.abs(rect.width - rect.height) > 2 && innerWidth < 1000) failures.push(tile.dataset.app + ': not square')
      for (const el of tile.querySelectorAll('span, strong')) {
        if (!el.textContent.trim() || !el.getClientRects().length) continue
        const r = el.getBoundingClientRect()
        if (r.left < rect.left - 1 || r.right > rect.right + 1 || r.top < rect.top - 1 || r.bottom > rect.bottom + 1 || (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)) failures.push(tile.dataset.app + ': ' + el.className)
        if (parseFloat(getComputedStyle(el).fontSize) < 12) failures.push(tile.dataset.app + ': small text ' + el.className)
      }
    }
    const page = tiles[0].closest('.page')
    if (innerWidth < 640) document.getElementById('home-desk').scrollTop = document.getElementById('home-desk').scrollHeight
    const indicators = [...document.querySelectorAll('.dot')].filter(dot => dot.getClientRects().length).every(dot => {
      const r = dot.getBoundingClientRect()
      return [r.top + r.height / 2, r.top + 4].every(y => document.elementFromPoint(r.left + r.width / 2, y) === dot)
    })
    // Every grid page contributes tiles; the shell renders them all, so the
    // declared set is the union across grid pages, not just the first one.
    const expected = window.DESKTOP_LAYOUT.pages.filter(page => page.kind === 'grid').flatMap(page => page.widgets.map(widget => widget.id)).sort()
    const actual = tiles.map(tile => tile.dataset.widget).sort()
    return { failures, indicators, identitiesMatch: JSON.stringify(actual) === JSON.stringify(expected), scrollable: page.scrollHeight <= page.clientHeight + 1 || getComputedStyle(page).overflowY === 'auto' }
  })()`)
  check(`${label}: declared Widgets remain readable: ${result.failures.join(', ')}`, result.identitiesMatch && result.failures.length === 0)
  check(`${label}: grid overflow remains reachable`, result.scrollable)
  check(`${label}: Page control markers have reachable pointer targets`, result.indicators)
}

async function widgetDesignRoles(win) {
  const names = { 'pi-sessions': 'Agent Sessions', futu: 'Holdings', year: 'Year progress', weather: 'Shenzhen', quota: 'AI usage', hydra: 'Hydra', weread: 'Reading' }
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    await win.webContents.executeJavaScript(`odkTheme.set('${theme}').then(() => document.fonts.ready)`)
    for (const [width, height] of [[1920, 1280], [1280, 800]]) {
      await resize(win, width, height)
      const readings = await win.webContents.executeJavaScript(`(() => {
        return [...document.querySelectorAll('.widget')].map(tile => {
          const heading = tile.querySelector('.widget-heading')
          const r = heading?.getBoundingClientRect(), frame = tile.getBoundingClientRect()
          const style = heading && getComputedStyle(heading)
          return { id: tile.dataset.widget.slice('odk.tile.'.length), sessionReading: !heading && !tile.querySelector('.widget-head') && tile.querySelector('.widget-launch')?.getAttribute('aria-label') === 'Open Agent Sessions' && ['.pi-widget-count', '.pi-widget-live-tag', '.pi-widget-summary'].every(selector => { const r = tile.querySelector(selector)?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 && r.left >= frame.left && r.right <= frame.right && r.top >= frame.top && r.bottom <= frame.bottom }), yearReading: !heading && ['.year-pct', '.year-context', '.meter'].every(selector => { const node = tile.querySelector(selector), r = node?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 && r.left >= frame.left && r.right <= frame.right && r.top >= frame.top && r.bottom <= frame.bottom }), dialReading: !heading && !tile.querySelector('.widget-head') && tile.querySelector('.widget-launch')?.getAttribute('aria-label') === 'Open Pomodoro' && ['.pomodoro-ring-wrap', '.ring-mmss', '.pomodoro-context'].every(selector => { const node = tile.querySelector(selector), r = node?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 && r.left >= frame.left && r.right <= frame.right && r.top >= frame.top && r.bottom <= frame.bottom }), legacyReading: !heading && !!tile.querySelector('.weread-text') && !!tile.querySelector('.weread-foot'), sharedReadingSurface: getComputedStyle(tile).backgroundColor === getComputedStyle(document.querySelector('.w-hydra')).backgroundColor, text: heading?.textContent.trim(), visible: !!r && r.width > 0 && r.height > 0 && style.opacity !== '0', font: parseFloat(style?.fontSize), contained: !!r && r.left >= frame.left && r.right <= frame.right && r.top >= frame.top && r.bottom <= frame.bottom }
        })
      })()`)
      for (const row of readings) {
        if (row.id === 'pi-sessions') check(`${theme} ${width}: Agent Sessions keeps its reading and accessible App entry without a heading`, row.sessionReading, row)
        else if (row.id === 'year') check(`${theme} ${width}: Year identifies itself through its percentage, context and meter without a heading`, row.yearReading, row)
        else if (row.id === 'pomodoro') check(`${theme} ${width}: Pomodoro carries its reading in the dial without a heading`, row.dialReading, row)
        else if (row.id === 'weread') check(`${theme} ${width}: Reading retains the original excerpt and book details`, row.legacyReading && row.sharedReadingSurface, row)
        else check(`${theme} ${width}: ${row.id} identifies its instrument with a readable heading`, row.text === names[row.id] && row.visible && row.contained && row.font >= 16, row)
      }
      const weather = await win.webContents.executeJavaScript(`(() => {
        const tile = document.querySelector('[data-widget="odk.tile.weather"]')
        const current = parseFloat(getComputedStyle(tile.querySelector('.w-weather-number')).fontSize)
        const range = [...tile.querySelectorAll('.w-weather-range-value')].map(node => parseFloat(getComputedStyle(node).fontSize))
        return { current, range, priority: range.every(size => size >= 14 && current >= size * 1.5) }
      })()`)
      check(`${theme} ${width}: current Weather temperature dominates daily range`, weather.priority, weather)
      if (theme === 'instrument') {
        const tone = await win.webContents.executeJavaScript(`(() => {
          const tiles = [...document.querySelectorAll('[data-page-id="home"] .widget')]
          const probe = document.createElement('span'); probe.style.color = 'var(--odk-surface)'; document.body.append(probe)
          const surface = getComputedStyle(probe).color; probe.remove()
          const values = tiles.flatMap(tile => [...tile.querySelectorAll('.pi-widget-count, .ring-mmss, .futu-ratio, .year-pct, .w-weather-value, .quota-tile-value')])
          const pi = document.querySelector('.w-pi-sessions'), frame = pi.getBoundingClientRect()
          const count = pi.querySelector('.pi-widget-count').getBoundingClientRect()
          const tag = pi.querySelector('.pi-widget-live-tag').getBoundingClientRect()
          const idle = pi.querySelector('.pi-widget-summary').getBoundingClientRect()
          const centered = rect => Math.abs((rect.left + rect.right - frame.left - frame.right) / 2) < 1
          const contained = rect => rect.width > 0 && rect.height > 0 && rect.left >= frame.left && rect.right <= frame.right && rect.top >= frame.top && rect.bottom <= frame.bottom
          return { aligned: [count, tag, idle].every(centered) && [count, tag, idle].every(contained) && !pi.querySelector('.widget-head') && tag.top >= count.bottom && idle.top >= tag.bottom, tonal: tiles.every(tile => getComputedStyle(tile).backgroundColor === surface), readingRoles: values.length === 6 && values.every(node => getComputedStyle(node).fontWeight === (node.classList.contains('w-weather-value') ? '700' : '400') && getComputedStyle(node).fontVariantNumeric.includes('tabular-nums')) }
        })()`)
        check(`${theme} ${width}: tonal surfaces and tabular reading roles`, tone.tonal && tone.readingRoles && tone.aligned, tone)
      }
    }
  }
  await resize(win, 1280, 800)
  await page(win, PAGES.dot('home'))
  const glassFrame = await win.webContents.executeJavaScript(`(async () => {
    const tile=document.querySelector('[data-widget="odk.tile.pi-sessions"]'),deadline=performance.now()+5000;
    while(!['sdk','fallback'].includes(document.documentElement.dataset.liquidGlass)) {
      if(performance.now()>deadline)throw Error('Glass frame did not settle');
      await new Promise(r=>setTimeout(r,20));
    }
    const sdk=document.documentElement.dataset.liquidGlass==='sdk',s=getComputedStyle(tile),launch=getComputedStyle(tile.querySelector('.widget-launch'));
    return {sdk,ready:!sdk||tile.classList.contains('lg-surface'),radius:s.borderTopLeftRadius,clip:s.clipPath,edge:s.borderTopColor,shadow:s.boxShadow,launchRadius:launch.borderTopLeftRadius};
  })()`)
  check('Liquid Glass separates SDK shape from keyboard target geometry', glassFrame.ready && parseFloat(glassFrame.launchRadius)>0 && (glassFrame.sdk ? glassFrame.radius==='0px' && glassFrame.clip!=='none' && glassFrame.edge==='rgba(0, 0, 0, 0)' && glassFrame.shadow==='none' : parseFloat(glassFrame.radius)>0 && glassFrame.edge!=='rgba(0, 0, 0, 0)'), glassFrame)
}

async function pomodoroCentering(win) {
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    for (const [width, height] of [[1920, 1280], [1920, 1080], [1280, 800], [960, 640], [480, 854], [320, 480]]) {
      await resize(win, width, height)
      await page(win, PAGES.dot('home'))
      await win.webContents.executeJavaScript(`window.odkTheme.set('${theme}'); void document.body.offsetHeight; document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`)
      const reading = await win.webContents.executeJavaScript(`(() => {
        const tile = document.querySelector('.w-pomodoro')
        const frame = tile.getBoundingClientRect()
        const body = tile.querySelector('.pomodoro-body').getBoundingClientRect()
        const lane = tile.querySelector('.pomodoro-lane').getBoundingClientRect()
        const state = tile.querySelector('.pomodoro-state')
        const stateBox = state.hidden ? null : state.getBoundingClientRect()
        const dial = tile.querySelector('.pomodoro-ring-wrap svg').getBoundingClientRect()
        const ring = tile.querySelector('.ring-track').getBoundingClientRect()
        const time = tile.querySelector('.ring-mmss').getBoundingClientRect()
        const label = tile.querySelector('.pomodoro-context').getBoundingClientRect()
        const center = r => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })
        const contained = (r, container) => r.width > 0 && r.height > 0 && r.left >= container.left - 1 && r.right <= container.right + 1 && r.top >= container.top - 1 && r.bottom <= container.bottom + 1
        const a = center(lane), b = center(dial), c = center(time), d = center(ring)
        // The countdown must stay inside the drawn ring, not only inside its box.
        const chord = 2 * Math.sqrt(Math.max(0, (ring.width / 2 - 4) ** 2 - (c.y - d.y) ** 2))
        return { centered: Math.abs(a.x-b.x) < 1 && Math.abs(a.y-b.y) < 1 && Math.abs(b.x-c.x) < 1 && Math.abs(b.y-c.y) < 1,
          labelInside: label.top >= time.bottom && label.bottom <= ring.bottom + 1 && label.left >= ring.left && label.right <= ring.right,
          timeInside: time.width <= chord && time.height <= chord,
          stateAbove: !stateBox || (contained(stateBox, frame) && stateBox.bottom <= dial.top + 1),
          headerAbsent: !tile.querySelector('.widget-head') && tile.querySelector('.widget-launch')?.getAttribute('aria-label') === 'Open Pomodoro',
          dialInside: contained(dial, lane) && contained(lane, body) && contained(body, frame),
          offsets: [a.x-b.x, a.y-b.y, b.x-c.x, b.y-c.y] }
      })()`)
      check(`Pomodoro dial carries its reading: ${theme} ${width}x${height}`, reading.centered && reading.labelInside && reading.timeInside && reading.stateAbove && reading.headerAbsent && reading.dialInside, reading)
      const headings = await win.webContents.executeJavaScript(`(() => {
        return ['odk.tile.quota'].map(id => {
          const tile=document.querySelector('[data-widget="'+id+'"]'),frame=tile.getBoundingClientRect(),style=getComputedStyle(tile);
          const head=tile.querySelector('.widget-head').getBoundingClientRect(),body=tile.querySelector('.widget-signal').getBoundingClientRect();
          const top=frame.top+parseFloat(style.borderTopWidth)+parseFloat(style.paddingTop),left=frame.left+parseFloat(style.borderLeftWidth)+parseFloat(style.paddingLeft);
          const nodes=[...tile.querySelector('.quota-tile-body').children].filter(node=>!node.hidden && node.getBoundingClientRect().height > 0);
          const bounds=nodes.map(node=>node.getBoundingClientRect()),start=Math.min(...bounds.map(r=>r.top)),end=Math.max(...bounds.map(r=>r.bottom));
          return {id,anchored:Math.abs(head.top-top)<1&&Math.abs(head.left-left)<1,above:head.bottom<=body.top+1,centered:Math.abs((start+end-body.top-body.bottom)/2)<1};
        });
      })()`);
      check(`Widget heading insets and separate readings: ${theme} ${width}x${height}`,headings.every(row=>row.anchored&&row.above&&row.centered),headings)
    }
  }
}

async function liquidGlassNarrowDeskScroll(win) {
  await resize(win, 320, 480)
  await page(win, PAGES.dot('home'))
  await win.webContents.executeJavaScript('window.odkTheme.ready')
  const originalTheme = await win.webContents.executeJavaScript('window.odkTheme.get()')
  try {
    await win.webContents.executeJavaScript("window.odkTheme.set('liquid-glass')")
    const stylesLoaded = await win.webContents.executeJavaScript(`new Promise(resolve => {
      const link = document.querySelector('link[data-plugin="odk.theme.liquid-glass"]')
      if (!link) return resolve(false)
      if (link.sheet) return resolve(true)
      link.addEventListener('load', () => resolve(Boolean(link.sheet)), { once: true })
      link.addEventListener('error', () => resolve(false), { once: true })
      setTimeout(() => resolve(Boolean(link.sheet)), 5000)
    })`)
    const desk = await win.webContents.executeJavaScript(`(() => {
      const desk = document.getElementById('home-desk')
      desk.classList.add('lg-scene')
      const maxScrollTop = desk.scrollHeight - desk.clientHeight
      desk.scrollTop = maxScrollTop
      return {
        theme: document.documentElement.dataset.theme,
        scene: desk.classList.contains('lg-scene'),
        overflowY: getComputedStyle(desk).overflowY,
        scrollHeight: desk.scrollHeight,
        clientHeight: desk.clientHeight,
        maxScrollTop,
        scrollTop: desk.scrollTop,
      }
    })()`)
    check('Liquid Glass scene keeps the 320x480 home desk scrollable',
      stylesLoaded && desk.theme === 'liquid-glass' && desk.scene && desk.overflowY === 'auto'
        && desk.maxScrollTop > 0 && desk.scrollTop >= desk.maxScrollTop - 1,
      { stylesLoaded, ...desk })
  } finally {
    await win.webContents.executeJavaScript(`window.odkTheme.set(${JSON.stringify(originalTheme)})`)
  }
}

async function settleFrameMaterial(win) {
  await win.webContents.executeJavaScript(`(async () => {
    const deadline = performance.now() + 9500
    let previous, stable = 0
    while (performance.now() < deadline) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const root = document.documentElement
      const mode = root.dataset.liquidGlass
      const app = document.getElementById('app-view')
      const ready = root.dataset.theme !== 'liquid-glass' || mode === 'fallback' ||
        (mode === 'sdk' && (app.hidden || app.classList.contains('lg-surface')))
      const key = [root.dataset.theme, mode, app.hidden, app.classList.contains('lg-surface')].join(':')
      stable = ready && key === previous ? stable + 1 : 0
      previous = key
      if (stable < 2) continue
      const transitions = [app, ...document.querySelectorAll('.widget')].flatMap(node =>
        node.getAnimations().filter(animation => animation instanceof CSSTransition))
      await Promise.all(transitions.map(animation => animation.finished.catch(() => {})))
      if (key === [root.dataset.theme, root.dataset.liquidGlass, app.hidden, app.classList.contains('lg-surface')].join(':')) return
      stable = 0
    }
    throw Error('Widget/App material did not settle: ' + previous)
  })()`)
}

async function surfaceAffordances(win) {
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    for (const [width, height] of [[1920, 1280], [960, 640], [320, 480]]) {
      await resize(win, width, height)
      await page(win, PAGES.dot('home'))
      await win.webContents.executeJavaScript(`odkTheme.set('${theme}'); document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`)
      await settleFrameMaterial(win)
      const widgets = await win.webContents.executeJavaScript(`(() => {
        const nodes = [...document.querySelectorAll('.widget[data-interaction="display-only"]')]
        const css = getComputedStyle(nodes[0])
        return { static: nodes.every(node => {
          const style = getComputedStyle(node)
          const sdk = document.documentElement.dataset.theme === 'liquid-glass' && document.documentElement.dataset.liquidGlass === 'sdk' && node.classList.contains('lg-surface')
          return style.borderTopStyle === 'solid' && style.borderTopWidth === '1px'
            && (sdk ? style.borderTopColor === 'rgba(0, 0, 0, 0)' && style.boxShadow === 'none' && style.clipPath !== 'none' : style.borderTopColor !== 'rgba(0, 0, 0, 0)') && getComputedStyle(node, '::after').content === 'none'
            && !node.matches('[tabindex],button') && !node.querySelector('button:not(.widget-launch),input,select,textarea,a[href]')
            && node.querySelector('.widget-launch')?.tagName === 'BUTTON'
        }), color: css.borderTopColor,
          sdk: document.documentElement.dataset.liquidGlass === 'sdk' && nodes[0].classList.contains('lg-surface'),
          edge: css.getPropertyValue('--odk-glass-edge').trim(),
          radius: css.clipPath !== 'none' ? parseFloat(css.getPropertyValue('--lg-radius')) : parseFloat(css.borderTopLeftRadius) }
      })()`)
      check(`Widget reading and App continuation frame: ${theme} ${width}x${height}`, widgets.static, widgets)
      await openQuota(win)
      await settleFrameMaterial(win)
      // The App view owns the shared frame for a Widget App, so the frame is
      // read from it while its own controls take focus.
      const rest = await win.webContents.executeJavaScript(`(() => {
        document.querySelector('#app-back').focus()
        const frame = document.getElementById('app-view'), css = getComputedStyle(frame), rect = frame.getBoundingClientRect()
        return { color: css.borderTopColor, material: document.documentElement.dataset.liquidGlass,
          sdk: document.documentElement.dataset.liquidGlass === 'sdk' && frame.classList.contains('lg-surface'),
          clip: css.clipPath, edge: css.getPropertyValue('--odk-glass-edge').trim(),
          radius: css.clipPath !== 'none' ? parseFloat(css.getPropertyValue('--lg-radius')) : parseFloat(css.borderTopLeftRadius),
          width: css.borderTopWidth, outline: css.outlineStyle, size: [rect.width, rect.height] }
      })()`)
      // A clipped Widget uses the CSS edge while the stationary App can keep
      // its SDK edge. Compare their shared material and effective geometry.
      const matchingEdge = rest.sdk === widgets.sdk ? rest.color === widgets.color
        : !widgets.sdk && rest.sdk && rest.color === 'rgba(0, 0, 0, 0)' && rest.clip !== 'none' && rest.edge === widgets.edge
      check(`App resting frame: ${theme} ${width}x${height}`, rest.width === '1px' && matchingEdge && rest.radius === widgets.radius && rest.outline === 'none', { ...rest, widget: widgets })
      const active = await win.webContents.executeJavaScript(`(() => {
        document.querySelector('#quota-refresh').focus()
        const frame = document.getElementById('app-view'), css = getComputedStyle(frame), rect = frame.getBoundingClientRect()
        return { color: css.borderTopColor, outline: css.outlineStyle, width: css.outlineWidth, offset: parseFloat(css.outlineOffset), size: [rect.width, rect.height] }
      })()`)
      check(`App frame stays consistent during control focus: ${theme} ${width}x${height}`, active.color === rest.color && active.outline === 'none' && JSON.stringify(active.size) === JSON.stringify(rest.size), active)
      if (width === 1920) {
        await win.webContents.executeJavaScript(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`)
        fs.writeFileSync(path.join(os.tmpdir(), `odk-app-frame-active-${theme}.png`), (await win.webContents.capturePage()).toPNG())
      }
      const restored = await win.webContents.executeJavaScript(`document.querySelector('#app-back').focus(); getComputedStyle(document.getElementById('app-view')).borderTopColor`)
      check(`App frame restores after focus leaves: ${theme} ${width}x${height}`, restored === rest.color)
      if (width === 1920) {
        const point = await win.webContents.executeJavaScript(`(() => { const r = document.querySelector('#app-view .quota-card').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 6) } })()`)
        if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3')
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point })
        const pressed = await win.webContents.executeJavaScript(`(() => { const frame = document.getElementById('app-view'), css = getComputedStyle(frame); return { inside: Boolean(document.elementFromPoint(${point.x}, ${point.y})?.closest('#app-view')), color: css.borderTopColor, outline: css.outlineStyle, hit: document.elementFromPoint(${point.x}, ${point.y})?.className } })()`)
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point })
        win.webContents.debugger.detach()
        check(`Pointer press preserves the Widget frame: ${theme}`, pressed.inside && pressed.color === rest.color && pressed.outline === 'none', pressed)
      }
      await closeQuota(win)
    }
    const foreground = await win.webContents.executeJavaScript(`(async () => {
      await odkAppPlatform.openApp({ appId: 'year' })
      const css = getComputedStyle(document.querySelector('#app-view'))
      return { width: css.borderTopWidth, outline: css.outlineStyle, outlineWidth: css.outlineWidth, offset: parseFloat(css.outlineOffset) }
    })()`)
    check(`Opened App retains the shared Widget frame: ${theme}`, foreground.width === '1px' && foreground.outline === 'none', foreground)
    await win.webContents.executeJavaScript(`odkAppPlatform.closeApp()`)
  }
}

async function appPage(win, index, label) {
  await page(win, index)
  const result = await win.webContents.executeJavaScript(`(() => {
    const surface = document.querySelector('.page[data-page="${index}"] > div')
    const failures = []
    for (const el of surface.querySelectorAll('*')) {
      if (el.closest('[hidden]') || el.classList.contains('sr-only') || el.classList.contains('app-search-label') || !el.getClientRects().length || el instanceof SVGElement) continue
      if (el.scrollWidth > el.clientWidth + 2) failures.push(el.className || el.tagName)
    }
    const controls = [...surface.querySelectorAll('button, input, summary')].filter(el => el.getClientRects().length)
    return {
      failures,
      targets: controls.every(el => el.getBoundingClientRect().height >= 44),
      selectable: getComputedStyle(surface).userSelect === 'text',
      // The retired page chrome stays retired, and the Session Filter that
      // remains lives only inside the Session Overview.
      retiredControls: surface.querySelectorAll('.pi-filter-group, .pi-overview-open, .pi-session-step, .pi-overview-close, .pi-status-badge, .pi-ws-title, .pi-detail-position, #pi-overview-summary, .pi-overview-grid, .pi-overview-name').length === 0,
      filterPlacement: (() => {
        const tabs = [...surface.querySelectorAll('.pi-filter-btn')]
        if (tabs.length === 0) return true
        const group = surface.querySelector('#pi-overview-filters')
        return tabs.length === 5 && Boolean(group) &&
          tabs.every(tab => group.contains(tab)) &&
          tabs.every(tab => !tab.closest('#pi-detail')) &&
          Boolean(surface.querySelector('#pi-overview-list'))
      })(),
    }
  })()`)
  check(`${label}: App ${index} wraps all content: ${result.failures.join(', ')}`, result.failures.length === 0)
  check(`${label}: App ${index} uses touch-sized controls`, result.targets)
  check(`${label}: App ${index} text is selectable`, result.selectable)
  check(`${label}: App ${index} carries no retired session controls`, result.retiredControls)
  check(`${label}: App ${index} keeps the Session Filter inside the Session Overview`, result.filterPlacement)
  const reachable = await win.webContents.executeJavaScript(`(() => {
    const surface = document.querySelector('.page[data-page="${index}"] > div')
    const controls = [...surface.querySelectorAll('button, input, summary')].filter(el => !el.closest('[hidden]'))
    const bounds = surface.getBoundingClientRect()
    return controls.every(control => {
      control.focus()
      const r = control.getBoundingClientRect()
      // A live-list row can be taller than the scroll viewport: reaching its
      // start is the reachable state then, not fitting it whole.
      if (r.height > bounds.height) return r.top >= bounds.top - 1 && r.top < bounds.bottom - 1
      return r.top >= bounds.top - 1 && r.bottom <= bounds.bottom + 1
    })
  })()`)

}

async function contrastAndMotion(win) {
  await page(win, PAGES.dot('pi-sessions'))
  // The transcript is the page's reading surface, so show a live session.
  await win.webContents.executeJavaScript(`(() => {
    const surface = document.querySelector('${PAGES.surface('pi-sessions')} .pi-app-wrapper')
    if (!surface.querySelector('#pi-overview').hidden) surface.querySelector('.pi-overview-cell')?.click()
  })()`)
  await delay(150)
  const ratios = await win.webContents.executeJavaScript(`(() => {
    const luma = value => {
      const rgb = value.match(/[\\d.]+/g).slice(0, 3).map(Number).map(v => {
        v /= 255
        return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
      })
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]
    }
    return ['.pi-overview-path', '#pi-view-facts', '.pi-goal-text', '.pi-event-text'].map(selector => {
      const el = document.querySelector(selector)
      const fg = luma(getComputedStyle(el).color)
      let bg = el
      while (getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentElement
      const value = luma(getComputedStyle(bg).backgroundColor)
      return { selector, ratio: (Math.max(fg, value) + .05) / (Math.min(fg, value) + .05) }
    })
  })()`)
  for (const { selector, ratio } of ratios) check(`${selector}: contrast ${ratio.toFixed(2)}:1`, ratio >= 4.5)
  if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3')
  try {
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    const reduced = await win.webContents.executeJavaScript(`['.pi-overview-cell', '.button-pill'].every(s => !document.querySelector(s) || getComputedStyle(document.querySelector(s)).transitionDuration.split(', ').every(v => parseFloat(v) === 0))`)
    check('App controls respect reduced motion', reduced)
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
    // The chosen live row is the page's own control, so it owns the ring.
    await win.webContents.executeJavaScript(`(() => {
      const page = document.querySelector('${PAGES.surface('pi-sessions')}')
      const surface = page.querySelector('.pi-app-wrapper')
      if (surface.querySelector('#pi-overview').hidden) page.dispatchEvent(new CustomEvent('odk-remote-page-input', { detail: { input: 'primary' }, bubbles: true }))
    })()`)
    await delay(120)
    await win.webContents.debugger.sendCommand('DOM.enable')
    await win.webContents.debugger.sendCommand('CSS.enable')
    const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument')
    let nodeId = 0
    for (let attempt = 0; attempt < 40 && !nodeId; attempt += 1) {
      ;({ nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '.pi-overview-cell.is-selected' }))
      if (!nodeId) await delay(25)
    }
    let focus = false
    if (nodeId) {
      await win.webContents.debugger.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['focus-visible'] })
      focus = await win.webContents.executeJavaScript(`(() => {
        const row = document.querySelector('${PAGES.surface('pi-sessions')} .pi-overview-cell.is-selected')
        return row.matches(':focus-visible') && getComputedStyle(row).outlineStyle === 'solid' && parseFloat(getComputedStyle(row).outlineWidth) >= 2
      })()`)
    }
    check('the chosen live row has a complete keyboard focus ring', focus)
  } finally {
    await win.webContents.debugger.detach()
  }
}

async function pressKey(win, keyCode) {
  await win.webContents.executeJavaScript(`window.addEventListener('keydown', event => {
    setTimeout(() => { window.__interiorKey = { key: event.key, prevented: event.defaultPrevented } }, 0)
  }, { once: true, capture: true })`)
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode })
  await delay(200)
  return win.webContents.executeJavaScript(`(() => {
    const result = window.__interiorKey
    delete window.__interiorKey
    return result
  })()`)
}

async function scrollState(win, selector) {
  return win.webContents.executeJavaScript(`(() => ({
    top: document.querySelector('${selector}').scrollTop,
    page: document.querySelector('.dot.active').getAttribute('aria-label'),
    focus: document.activeElement.id || document.activeElement.dataset.filter || document.activeElement.getAttribute('aria-label'),
  }))()`)
}

async function keyboardScrolling(win) {
  await resize(win, 320, 480)
  await page(win, PAGES.dot('home'))
  const selector = PAGES.surface('home')
  await win.webContents.executeJavaScript(`document.querySelector('.dot.active').focus(); document.querySelector('${selector}').scrollTop = 0`)
  const initial = await scrollState(win, selector)
  for (const keyCode of ['Down', 'Up']) {
    const event = await pressKey(win, keyCode)
    const state = await scrollState(win, selector)
    const moved = keyCode === 'Down' ? state.top > initial.top : state.top === initial.top
    check(`keyboard ${keyCode} scrolls Home without changing pages`, event?.prevented === true && moved && state.page === initial.page)
  }
}

async function editableKeyboard(win) {
  await win.webContents.executeJavaScript(`window.odkAppPlatform.openApp({ appId: 'app-manager' })`)
  await delay(150)
  const selector = '#app-runtime .runtime-app'
  await win.webContents.executeJavaScript(`const input = document.querySelector('#app-runtime .app-search'); input.value = 'abcdef'; input.focus()`)
  const initial = await scrollState(win, selector)
  for (const keyCode of ['Up', 'Down', 'Left', 'Right']) {
    await win.webContents.executeJavaScript(`document.querySelector('#app-runtime .app-search').setSelectionRange(3, 3)`)
    const event = await pressKey(win, keyCode)
    const value = await win.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('#app-runtime .app-search')
      return { text: input.value, caret: input.selectionStart, focused: document.activeElement === input }
    })()`)
    const state = await scrollState(win, selector)
    const caret = keyCode === 'Left' ? value.caret === 2 : keyCode === 'Right' ? value.caret === 4 : true
    check(`an editable App control keeps ${keyCode} native without paging`, event?.prevented === false && value.focused && value.text === 'abcdef' && caret && state.page === initial.page)
  }
  await win.webContents.executeJavaScript(`window.odkAppPlatform.closeApp()`)
  await delay(120)

  // Detail focus owns horizontal session movement; page chrome still pages.
  const pager = `${PAGES.surface('pi-sessions')}`
  const detail = `${pager} #pi-detail`
  const savedSessions = sessions
  sessions = {
    source: { kind: 'local', label: 'Local' },
    summary: { running: 1, settled: 0, total: 1, workspacesCount: 1 },
    sessions: [{ status: 'running', pid: 4102, uuid: 'detail-focus', workspaceName: 'Desk runtime', cwd: '/workspace/desk', startedAt: Date.now() - 60000, latestGoal: 'Keep arrow input on this page.', modifiedFiles: [], activity: 'bash: test' }],
  }
  try {
    await page(win, PAGES.dot('pi-sessions'))
    await win.webContents.executeJavaScript(`document.querySelector('${pager} .pi-overview-cell').click()`)
    await delay(120)
    await win.webContents.executeJavaScript(`document.querySelector('${detail}').focus()`)
    const before = await scrollState(win, detail)
    const arrow = await pressKey(win, 'Right')
    const after = await scrollState(win, detail)
    check('a focused Session Detail keeps arrow input on its page', arrow?.prevented === true && after.page === before.page, { arrow, before, after })
    await win.webContents.executeJavaScript(`document.querySelector('.dot.active').focus()`)
    // Pi Sessions is the last desktop page, so the bounded way forward is back.
    const chromeArrow = await pressKey(win, 'Left')
    const paged = await scrollState(win, detail)
    check('page chrome still offers bounded arrow paging', chromeArrow?.prevented === true && paged.page !== before.page)
  } finally {
    sessions = savedSessions
  }
}

async function nativeAppScrolling(win) {
  await openQuota(win)
  // The App body is the scrolling region for a Widget App, so the reading
  // scrolls there while its own controls keep arrow input native.
  const scroller = '#app-view .app-body'
  await win.webContents.executeJavaScript(`document.querySelector('#quota-refresh').focus(); document.querySelector('${scroller}').scrollTop = 100`)
  const initial = await scrollState(win, scroller)
  let previous = initial
  for (const keyCode of ['Down', 'Up']) {
    const event = await pressKey(win, keyCode)
    const state = await scrollState(win, scroller)
    const moved = keyCode === 'Down' ? state.top > previous.top : state.top < previous.top
    check(`App ${keyCode} uses native scrolling without paging`, event?.prevented === false && moved && state.page === initial.page, { event, previous, state })
    previous = state
  }
  await closeQuota(win)
}

async function remoteInput(win, input) {
  win.webContents.send('odk-remote-input', { input })
  await delay(100)
}

async function remoteAction(win, action) {
  win.webContents.send('odk-remote-input', { input: 'action', action })
  await delay(100)
}

async function remoteScrollingIsolation(win) {
  const original = sessions
  const startedAt = Date.now() - 60000
  sessions = {
    source: { kind: 'local', label: 'Local' },
    summary: { running: 2, settled: 0, total: 2, workspacesCount: 2 },
    sessions: [
      { status: 'running', pid: 4102, uuid: 'scroll-probe-a', workspaceName: 'Probe desk', cwd: '/workspace/probe', startedAt, latestGoal: 'Scroll this detail.', modifiedFiles: [], activity: 'bash: probe' },
      { status: 'running', pid: 4207, uuid: 'scroll-probe-b', workspaceName: 'Second desk', cwd: '/workspace/second', startedAt: startedAt - 60000, latestGoal: 'Switch to this session.', modifiedFiles: [], activity: 'thinking' },
    ],
  }
  try {
    await scrollingIsolationChecks(win)
  } finally {
    sessions = original
    await page(win, PAGES.dot('pi-sessions'))
  }
}

async function scrollingIsolationChecks(win) {
  await page(win, PAGES.dot('home'))
  const homeSelector = PAGES.surface('home')
  await win.webContents.executeJavaScript(`document.querySelector('.dot.active').focus(); document.querySelector('${homeSelector}').scrollTop = 160`)
  const homeInitial = await scrollState(win, homeSelector)
  for (const input of ['up', 'down']) {
    await remoteInput(win, input)
    const state = await scrollState(win, homeSelector)
    check(`Remote ${input} leaves Home browsing state unchanged`, state.top === homeInitial.top && state.page === homeInitial.page && state.focus === homeInitial.focus)
  }

  const pager = `${PAGES.surface('pi-sessions')}`
  const surface = `${pager} .pi-app-wrapper`
  const detail = `${surface} #pi-detail`
  const view = () => win.webContents.executeJavaScript(`(() => {
    const page = document.querySelector('${pager}')
    return {
      listOpen: page.querySelector('#pi-overview').hidden === false,
      detailInert: page.querySelector('#pi-detail').inert,
      focusedCell: document.activeElement?.classList.contains('pi-overview-cell') === true,
      context: document.querySelector('#page-context').textContent,
      subtitle: page.querySelector('#pi-view-subtitle').textContent,
    }
  })()`)
  const showList = () => win.webContents.executeJavaScript(`(() => {
    const page = document.querySelector('${pager}')
    const surface = page.querySelector('.pi-app-wrapper')
    if (surface.querySelector('#pi-overview').hidden) page.dispatchEvent(new CustomEvent('odk-remote-page-input', { detail: { input: 'primary' }, bubbles: true }))
  })()`)
  await page(win, PAGES.dot('pi-sessions'))
  await showList()
  await win.webContents.executeJavaScript(`document.querySelector('.dot.active').focus()`)
  await delay(100)
  const browseInitial = await scrollState(win, detail)
  for (const input of ['up', 'down']) {
    await remoteInput(win, input)
    const state = await scrollState(win, detail)
    check(`Remote ${input} leaves Pi Sessions browsing state unchanged`, state.top === browseInitial.top && state.page === browseInitial.page)
  }

  // The page lands on the live list, and the Shell's focus entry point follows
  // the view it can see. Primary enters App Focus Mode on that row.
  await remoteInput(win, 'primary')
  let current = await view()
  check('Remote App Focus Mode enters the live list it can see',
    current.listOpen && current.focusedCell && current.detailInert)
  const listContext = current.context
  await remoteInput(win, 'down')
  const afterDown = await view()
  check('Remote App Focus Mode keeps vertical input on the visible list',
    afterDown.context === listContext && afterDown.listOpen && afterDown.focusedCell)
  await remoteInput(win, 'up')
  // Select the focused row: the page opens that session without leaving itself.
  await remoteInput(win, 'primary')
  await delay(120)
  current = await view()
  check('Remote Select opens the focused session without paging',
    current.listOpen === false && current.detailInert === false && current.context === listContext)

  // The Pi Sessions page declares its own primary axis: Select activates in
  // place, vertical input scrolls the session detail, horizontal input switches
  // sessions, and none of them pages the shell.
  const beforeScroll = await scrollState(win, detail)
  await remoteInput(win, 'down')
  const afterScroll = await scrollState(win, detail)
  const followingLatest = await win.webContents.executeJavaScript(`(() => {
    const detail = document.querySelector('${detail}')
    return Math.abs(detail.scrollHeight - detail.clientHeight - detail.scrollTop) <= 2
  })()`)
  check('Remote App Focus Mode keeps working sessions at the latest event without paging',
    followingLatest && afterScroll.page === beforeScroll.page)

  const firstPosition = (await view()).subtitle
  await remoteInput(win, 'right')
  const secondPosition = (await view()).subtitle
  check('Remote App Focus Mode switches sessions without paging',
    secondPosition !== firstPosition && (await scrollState(win, detail)).page === beforeScroll.page)

  // The details declare their own primary axis: Back returns to the live list,
  // and Back in the list is left to the Shell, which ends App Focus Mode
  // without leaving the page.
  await remoteInput(win, 'back')
  await remoteInput(win, 'back')
  const afterBack = await view()
  check('Remote Back returns to the live list and leaves App Focus Mode to the Shell',
    afterBack.listOpen && afterBack.detailInert && afterBack.context === listContext &&
    publishedRemoteState?.mode === 'browse' && publishedRemoteState?.focus === 'items')
  await page(win, PAGES.dot('pi-sessions'))
}

async function remoteStripControls(win) {
  const original = sessions
  const startedAt = Date.now() - 60000
  sessions = {
    source: { kind: 'local', label: 'Local' },
    summary: { running: 1, settled: 1, total: 3, workspacesCount: 3 },
    sessions: [
      { status: 'running', pid: 4102, uuid: 'strip-a', workspaceName: 'Strip desk', cwd: '/workspace/strip', startedAt, latestGoal: 'Select me.', modifiedFiles: [], activity: 'bash: strip' },
      { status: 'settled', pid: 4207, uuid: 'strip-b', workspaceName: 'Second desk', cwd: '/workspace/second', startedAt: startedAt - 60000, latestGoal: 'Switch to me.', modifiedFiles: [], activity: 'thinking' },
      { status: 'exited', pid: 4307, uuid: 'strip-c', workspaceName: 'Past desk', cwd: '/workspace/legacy', startedAt: startedAt - 120000, latestGoal: 'Remember me.', modifiedFiles: [], activity: 'bash: done' },
    ],
  }
  const pager = `${PAGES.surface('pi-sessions')}`
  const surface = `${pager} .pi-app-wrapper`
  const readActions = () => (publishedRemoteState?.actions || [])
  const position = () => win.webContents.executeJavaScript(`document.querySelector('${surface} #pi-view-subtitle').textContent`)
  const listState = () => win.webContents.executeJavaScript(`(() => {
    const surface = document.querySelector('${surface}')
    return {
      subtitle: surface.querySelector('#pi-view-subtitle').textContent,
      status: surface.querySelector('#pi-status').textContent,
      cells: [...surface.querySelectorAll('.pi-overview-cell')].map(cell => cell.querySelector('.pi-overview-path').textContent),
      overviewHidden: surface.querySelector('#pi-overview').hidden,
    }
  })()`)
  const showList = () => win.webContents.executeJavaScript(`(() => {
    const page = document.querySelector('${pager}')
    const surface = page.querySelector('.pi-app-wrapper')
    if (surface.querySelector('#pi-overview').hidden) page.dispatchEvent(new CustomEvent('odk-remote-page-input', { detail: { input: 'primary' }, bubbles: true }))
  })()`)
  try {
    await page(win, PAGES.dot('pi-sessions'))
    await showList()
    await delay(140)
    // Pi's own Remote contract: the page owns one Strip button, the Session
    // Filter, and Back and Select remain the rest of the interface.
    check('the Pi Sessions page publishes one Session Filter Strip button',
      readActions().length === 1 && readActions()[0].id === 'pi-session-filter' &&
      readActions()[0].label === 'LIVE' && publishedRemoteState?.focus === 'items',
      { state: publishedRemoteState })

    // The page lands on the live set, so exited history is not listed yet. The
    // Overview carries no summary line: the set is named in the live region.
    const live = await listState()
    check('the page lands on the live set and never lists exited history there',
      live.cells.join(',') === '/workspace/strip,/workspace/second' &&
      live.subtitle === '' && /2 live sessions/.test(live.status) && live.overviewHidden === false, live)

    // The Strip filter button advances the filter and narrows the list.
    await remoteAction(win, 'pi-session-filter')
    const afterFilter = await listState()
    check('the Strip filter button advances the Session Filter',
      readActions()[0].label === 'WORKING' && /\b1 working session\b/.test(afterFilter.status) &&
      afterFilter.cells.join(',') === '/workspace/strip', { actions: readActions(), state: afterFilter })

    await win.webContents.executeJavaScript(`document.querySelector('${surface} .pi-filter-btn[data-filter="exited"]').click()`)
    await delay(120)
    const history = await listState()
    check('the Exited tab admits history without leaving the page',
      history.overviewHidden === false && history.cells.join(',') === '/workspace/legacy' &&
      /\b1 exited session\b/.test(history.status), history)
    await win.webContents.executeJavaScript(`document.querySelector('${surface} .pi-filter-btn[data-filter="live"]').click()`)
    await delay(120)
    const restored = await listState()
    check('returning to Live restores the started sessions',
      restored.cells.join(',') === live.cells.join(',') && restored.subtitle === live.subtitle, restored)

    // The page's own horizontal input switches sessions inside the live set.
    // The Shell only delivers directional input in App Focus Mode, so the
    // scenario enters it the way the Remote does: one primary press.
    await win.webContents.executeJavaScript(`document.querySelectorAll('${surface} .pi-overview-cell')[0].click()`)
    await delay(120)
    await remoteInput(win, 'primary')
    const firstPosition = await position()
    await remoteInput(win, 'right')
    const switched = await position()
    await remoteInput(win, 'right')
    check('session switching stays inside the live set',
      firstPosition === '/workspace/strip' && switched === '/workspace/second' &&
      (await position()) === '/workspace/second',
      { firstPosition, switched, after: await position() })

    // A selected session that leaves the live set hands over to a survivor.
    sessions = {
      ...sessions,
      summary: { running: 0, settled: 1, total: 1, workspacesCount: 1 },
      sessions: [sessions.sessions[1]],
    }
    await page(win, PAGES.dot('pi-sessions'))
    await delay(160)
    check('a session that leaves the live set hands the selection to a survivor',
      (await position()) === '/workspace/second', { position: await position() })

    // Back returns to the Session Overview without leaving the page.
    await remoteInput(win, 'back')
    const backState = await listState()
    check('Back returns to the Session Overview without leaving the page',
      backState.overviewHidden === false, backState)
  } finally {
    sessions = original
    await page(win, PAGES.dot('pi-sessions'))
  }
}

async function processIdentityContinuity(win) {
  const original = sessions
  const pager = `${PAGES.surface('pi-sessions')}`
  const surface = `${pager} .pi-app-wrapper`
  const position = () => win.webContents.executeJavaScript(`document.querySelector('${surface} #pi-view-subtitle').textContent`)
  const showList = () => win.webContents.executeJavaScript(`(() => {
    const page = document.querySelector('${pager}')
    const surface = page.querySelector('.pi-app-wrapper')
    if (surface.querySelector('#pi-overview').hidden) page.dispatchEvent(new CustomEvent('odk-remote-page-input', { detail: { input: 'primary' }, bubbles: true }))
  })()`)
  try {
    sessions = structuredClone(original)
    delete sessions.sessions[0].uuid
    sessions.sessions[0].id = 'process-with-local-id'
    await page(win, PAGES.dot('pi-sessions'))
    await showList()
    await win.webContents.executeJavaScript(`document.querySelector('${surface} .pi-overview-cell').click()`)
    await delay(120)
    const before = await position()
    sessions.sessions[0].latestGoal = 'Updated goal for the same local process'
    await page(win, PAGES.dot('pi-sessions'))
    check('a session without a uuid keeps its selection across a refresh', (await position()) === before, { before, after: await position() })
    await showList()
    check('the session overview selects exactly one session',
      await win.webContents.executeJavaScript(`document.querySelectorAll('${surface} .pi-overview-cell.is-selected').length === 1`))
  } finally {
    sessions = original
    await page(win, PAGES.dot('pi-sessions'))
  }
}

async function quotaRefreshFeedback(win) {
  await openQuota(win)
  completeQuotaRefresh = () => {}
  try {
    const feedback = await win.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('#quota-refresh')
      const initial = button.getBoundingClientRect()
      const label = button.textContent
      button.click()
      const next = button.getBoundingClientRect()
      return button.disabled && button.getAttribute('aria-busy') === 'true' && label === button.textContent && initial.width === next.width && initial.height === next.height
    })()`)
    check('Usage refresh exposes busy state without moving its label', feedback)
    await delay(50)
    completeQuotaRefresh()
    completeQuotaRefresh = null
    await delay(50)
    check('Usage refresh restores its actionable state', await win.webContents.executeJavaScript(`!document.querySelector('#quota-refresh').disabled && !document.querySelector('#quota-refresh').hasAttribute('aria-busy')`))
  } finally {
    completeQuotaRefresh?.()
    completeQuotaRefresh = null
    await closeQuota(win)
  }
}

async function scannerRecovery(win) {
  const original = sessions
  const pager = `${PAGES.surface('pi-sessions')}`
  try {
    scanFails = true
    await page(win, PAGES.dot('pi-sessions'))
    await delay(160)
    const announced = await win.webContents.executeJavaScript(`(() => {
      const page = document.querySelector('${pager}')
      return {
        title: page.querySelector('#pi-view-subtitle').textContent,
        region: page.querySelector('#pi-overview-list').textContent,
        detail: page.querySelector('#pi-detail-body').textContent,
        cells: page.querySelectorAll('.pi-overview-cell').length,
      }
    })()`)
    // The title row states the condition once, and the board repeats neither it
    // nor a Refresh instruction the page does not offer. An empty lane heading is
    // the board's own structure, not a restatement.
    check('a failed scan is named as unavailable without a Refresh instruction',
      /unavailable/i.test(announced.title) && !/refresh/i.test(announced.title) &&
      !/unavailable/i.test(announced.region) && !/refresh/i.test(announced.region), announced)
    check('a failed scan never fabricates a session',
      /unavailable/i.test(announced.title) && announced.cells === 0, announced)
  } finally {
    sessions = original
    scanFails = false
    await page(win, PAGES.dot('pi-sessions'))
  }
}

async function builtinApps(win) {
  for (const id of ['pomodoro', 'year', 'app-manager', 'pi-sessions', 'quota']) {
    const result = await win.webContents.executeJavaScript(`(async () => {
      await window.odkAppPlatform.openApp({ appId: '${id}' })
      const surface = document.querySelector('#app-runtime .runtime-app')
      return Boolean(surface) && surface.scrollWidth <= surface.clientWidth + 2
    })()`)
    check(`built-in ${id}: contained App interior`, result)
    await win.webContents.executeJavaScript(`document.querySelector('#app-back').click()`)
    await delay(50)
  }
}

async function dropdowns(win) {
  const run = (script, gesture = false) => win.webContents.executeJavaScript(script, gesture)
  const selector = '#futu-order'
  const openPicker = async () => run(`(() => {
    const field = document.querySelector('${selector}')
    field.focus()
    field.showPicker()
  })()`, true)
  const checkPopup = async label => {
    const popup = await run(`(() => {
      const field = document.querySelector('${selector}')
      const picker = getComputedStyle(field, '::picker(select)')
      const channels = value => value.match(/[\\d.]+/g).map(Number)
      const blend = ([r, g, b, alpha = 1], base) => [r, g, b].map((value, index) => value * alpha + base[index] * (1 - alpha))
      const luma = rgb => rgb.reduce((sum, channel, index) => {
        const s = channel / 255
        return sum + [.2126, .7152, .0722][index] * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4)
      }, 0)
      return { open: field.matches(':open'), fill: picker.backgroundColor,
        checkmark: getComputedStyle(field.selectedOptions[0], '::checkmark').content,
        options: [...field.options].map(option => {
          const { color, backgroundColor } = getComputedStyle(option)
          const fill = blend(channels(backgroundColor), channels(picker.backgroundColor))
          const fg = luma(blend(channels(color), fill)), bg = luma(fill)
          const rect = option.getBoundingClientRect()
          return { ratio: (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05),
            height: rect.height, contained: rect.left >= 0 && rect.right <= innerWidth }
        }) }
    })()`)
    check(`${label}: open choices are opaque, legible and contained`, popup.open && popup.fill.startsWith('rgb(') &&
      !['none', 'normal', '""'].includes(popup.checkmark) && popup.options.length === 3 &&
      popup.options.every(option => option.ratio >= 4.5 && option.height >= 44 && option.contained), popup)
  }
  const themeBefore = await run('odkTheme.get()')
  const debuggerAttached = win.webContents.debugger.isAttached()
  if (!debuggerAttached) win.webContents.debugger.attach('1.3')
  try {
    for (const [width, height] of [[1280, 800], [320, 480]]) {
      await resize(win, width, height)
      await run(`odkAppPlatform.openApp({appId: 'futu'})`)
      for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
        await run(`odkTheme.set('${theme}'); document.fonts.ready.then(() => new Promise(requestAnimationFrame))`)
        const label = `${theme} ${width}×${height}`
        const field = await run(`(() => {
          const style = getComputedStyle(document.querySelector('${selector}'))
          return { endInset: parseFloat(style.paddingInlineEnd), appearance: style.appearance }
        })()`)
        check(`${label}: dropdown reserves 16px after its arrow`, field.endInset >= 16, field)
        check(`${label}: the picker follows the Shell appearance`, field.appearance === 'base-select', field)
        if (field.appearance !== 'base-select') continue
        await openPicker()
        await checkPopup(label)
        await pressKey(win, 'Escape')
        check(`${label}: Escape closes only the picker and restores field focus`, await run(`(() => {
          const field = document.querySelector('${selector}')
          return !document.querySelector('#app-view').hidden && !!field && !field.matches(':open') && document.activeElement === field
        })()`))
      }
      if (await run(`document.querySelector('${selector}').matches(':open')`)) throw new Error('Dropdown did not dismiss')
      if (await run(`getComputedStyle(document.querySelector('${selector}')).appearance === 'base-select'`)) {
        await openPicker()
        await pressKey(win, 'Down')
        await pressKey(win, 'Enter')
        check(`${width}×${height}: keyboard selection sorts holdings`, await run(`
          document.querySelector('${selector}').value === 'up-first' &&
          document.querySelector('#futu-rows .futu-sym').textContent === 'TEM'
        `))
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] })
        try {
          assert.equal(await run(`matchMedia('(forced-colors: active)').matches`), true)
          await openPicker()
          await checkPopup(`${width}×${height} high contrast`)
          await pressKey(win, 'Escape')
        } finally {
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
        }
      }
      await run(`document.querySelector('#app-back').click()`)
      await delay(50)
    }
  } finally {
    if (!debuggerAttached) win.webContents.debugger.detach()
    await run(`odkTheme.set(${JSON.stringify(themeBefore)})`)
  }
}

async function main() {
  // Hidden on purpose: this harness must never activate a window on the desk it
  // measures. Layout, focus and hit testing still work offscreen, and
  // backgroundThrottling stays off so rAF keeps running.
  const win = new BrowserWindow({ width: 1920, height: 1280, useContentSize: true, frame: false, show: false,
    webPreferences: { preload: path.join(root, 'src/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true },
  })
  await installPiPageCompatibilityFixture(win)
  await win.loadFile(path.join(root, 'src/renderer/index.html'))
  await win.webContents.executeJavaScript('document.fonts.ready')
  PAGES = await resolvePages(win)
  if (process.argv.includes('--dropdowns-only')) {
    await dropdowns(win)
    assert.equal(failures, 0, `${failures} dropdown checks failed`)
    console.log('DROPDOWNS_PASS')
    return
  }
  if (process.argv.includes('--surface-frames')) {
    await surfaceAffordances(win)
    assert.equal(failures, 0, `${failures} frame checks failed`)
    console.log('SURFACE_FRAMES_PASS')
    return
  }
  if (process.argv.includes('--widget-design-only')) {
    await widgetDesignRoles(win)
    assert.equal(failures, 0, `${failures} Widget design checks failed`)
    console.log('WIDGET_DESIGN_ROLES_PASS')
    return
  }
  if (process.argv.includes('--liquid-glass-narrow-scroll-only')) {
    await liquidGlassNarrowDeskScroll(win)
    assert.equal(failures, 0, `${failures} narrow scroll checks failed`)
    console.log('LIQUID_GLASS_NARROW_SCROLL_PASS')
    return
  }
  for (const [width, height] of [[1920, 1280], [1920, 1080], [960, 640], [480, 854], [320, 480]]) {
    await resize(win, width, height)
    const label = `${width}x${height}`
    await widgets(win, label)
    await appPage(win, PAGES.dot('pi-sessions'), label)
    await quotaAppPage(win, label)
  }
  await widgetDesignRoles(win)
  await liquidGlassNarrowDeskScroll(win)
  await resize(win, 1920, 1280)
  const savedSessions = sessions
  const savedSessionEvents = sessionEvents
  await require('./pi-design-refinement.cjs').run(win, check, value => { sessions = value }, value => { sessionEvents = value })
  sessions = savedSessions
  sessionEvents = savedSessionEvents
  await require('./pi-reading-stability.cjs').run(win, check, value => { sessions = value })
  sessions = savedSessions
  await processIdentityContinuity(win)
  await contrastAndMotion(win)
  await builtinApps(win)
  await resize(win, 1920, 1280)
  win.webContents.setZoomFactor(2)
  await delay(350)
  await widgets(win, '200% zoom')
  await appPage(win, PAGES.dot('pi-sessions'), '200% zoom')
  await quotaAppPage(win, '200% zoom')
  win.webContents.setZoomFactor(1)
  await resize(win, 320, 480)
  quota = { state: 'available', snapshot: { accounts: [{ id: 'codex-test', provider: 'codex', fileName: 'codex-test.json', account: 'test@example.com', plan: 'Pro', resetCredits: { available: 2, expiresAt: ['2027-01-01T00:00:00Z'] }, groups: [{ title: 'Codex limits', description: null, quotas: [{ label: '5 hour limit', remainingPct: 58, resetAt: '2027-01-01T05:00:00Z', description: null }, { label: 'Weekly limit', remainingPct: 37, resetAt: '2027-01-07T00:00:00Z', description: null }] }] }] } }
  await win.webContents.executeJavaScript('window.odkServices.subscription.refresh()')
  await quotaAppPage(win, '320x480 configured usage')
  sessions = { source: { kind: 'local', label: 'Local' }, summary: { running: 0, settled: 0, total: 0, workspacesCount: 0 }, sessions: [] }
  await page(win, PAGES.dot('pi-sessions'))
  await delay(80)
  check('an empty session set is stated honestly and stays readable', await win.webContents.executeJavaScript(`(() => {
    const empty = document.querySelector('${PAGES.surface('pi-sessions')} .pi-empty-state')
    const detail = document.querySelector('${PAGES.surface('pi-sessions')} #pi-detail')
    return Boolean(empty) && empty.scrollWidth <= detail.clientWidth + 1 && /No session matches Live\./i.test(empty.textContent)
  })()`))
  await require('./design-refinement.cjs')(win, check)
  await quotaRefreshFeedback(win)
  await keyboardScrolling(win)
  await editableKeyboard(win)
  await nativeAppScrolling(win)
  await remoteScrollingIsolation(win)
  await remoteStripControls(win)
  await scannerRecovery(win)
  await pomodoroCentering(win)
  await surfaceAffordances(win)
  await dropdowns(win)
  assert.equal(failures, 0, `${failures} interior checks failed`)
  console.log('WIDGET_APP_STYLES_PASS')
}

const timeout = setTimeout(() => { console.error('STYLE_TEST_TIMEOUT'); app.exit(1) }, 90000)
app.whenReady().then(main).then(() => { clearTimeout(timeout); app.exit(0) }).catch(error => { console.error(error); app.exit(1) })
