// Generate the input with pnpm test:proactive:live --run --corpus.
// Usage: electron scripts/capture-paradigms.cjs --corpus <json> --out <dir>
const assert = require('node:assert/strict')
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { projectConversationFrame } = require('../src/personal-agent-frame')
const { capturePaintedPage } = require('../tests/helpers/native-page-capture')

app.commandLine.appendSwitch('ozone-platform', 'headless')
app.disableHardwareAcceleration()
if (require('../tests/helpers/electron-fixture').launchStandalone(module)) return
const profile = app.getPath('userData')

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name)
  return index > -1 ? path.resolve(process.argv[index + 1]) : fallback
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

const CASE_NAMES = {
  'commute-anomaly': '通勤延误',
  'commitment-guard': '日程提醒',
  'commute-tradeoff': '出行方案',
  'release-pipeline': '构建状态',
}

app.whenReady().then(async () => {
  const corpusPath = arg('--corpus')
  if (!corpusPath) throw Error('Supply --corpus from the proactive acceptance run')
  const { frames } = JSON.parse(fs.readFileSync(corpusPath, 'utf8'))
  const outDir = arg('--out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'odk-paradigm-cases-'))
  fs.mkdirSync(outDir, { recursive: true })
  for (const channel of ['odk-opencode-go-status', 'odk-pi-sessions', 'odk-hydra-status', 'odk-weread-highlight',
    'odk-futu-holdings', 'odk-weather-status', 'odk-user-apps-list', 'odk-camera-frame', 'odk-app-manager-list',
    'odk-personal-agent-status', 'odk-remote-publish-page-state', 'odk-personal-agent-consumer-ready',
    'odk-renderer-development-plugins', 'odk-remote-link-state']) {
    ipcMain.handle(channel, () => ({ ok: false, sessions: [], workspaces: [], apps: [], state: 'disconnected', sequence: 0 }))
  }
  ipcMain.handle('odk-personal-agent-text', () => ({ accepted: true }))
  ipcMain.handle('odk-personal-agent-proposal', () => ({ accepted: true }))

  const win = new BrowserWindow({
    show: false, width: 480, height: 1100, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../src/preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true }
  })
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: /^https?:/.test(details.url) }))
  await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'))
  const run = script => win.webContents.executeJavaScript(script)
  await delay(900)
  await run(`odkTheme.set('instrument'); document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(r)))`)
  await delay(300)

  assert.deepEqual(frames.map(item => item.name), Object.keys(CASE_NAMES))
  const shots = []
  for (const { name, status } of frames) {
    assert.equal(status.type, 'status')
    assert.equal(status.judgment?.status, 'ready')
    assert.equal(status.proposals.length, 1)
    const [proposal] = status.proposals
    assert.equal(proposal.ruleId, name)
    assert.equal(proposal.status, 'pending')
    assert.equal(proposal.action, null)
    assert.ok(proposal.ui && proposal.advice && proposal.evidence.length)
    win.setContentSize(480, 1100)
    win.webContents.send('odk-personal-agent-status', projectConversationFrame(status))
    await delay(350)
    const shown = await run(`(() => {
      const card = document.querySelector('.agent-conversation .personal-agent-proposal')
      const list = document.querySelector('.agent-conversation')
      return { overflow: list.scrollHeight - list.clientHeight, advice: card?.querySelector('.personal-agent-proposal-advice')?.textContent,
        caption: document.querySelector('.agent-state').textContent,
        steps: [...card.querySelectorAll('.personal-agent-proposal-next-step')].map(item => item.textContent),
        splitLabels: [...card.querySelectorAll('.openui-row .personal-agent-preview-label')].filter(item => {
          if (!/^[a-z]{1,6}$/i.test(item.textContent)) return false
          const range = document.createRange()
          range.selectNodeContents(item)
          return range.getClientRects().length > 1
        }).map(item => item.textContent),
        execute: !!card.querySelector('[data-proposal-action="accept"], [data-proposal-action="execute"]') }
    })()`)
    assert.equal(shown.advice, proposal.advice)
    assert.equal(shown.execute, false)
    assert.doesNotMatch(shown.caption, /Connection unavailable/)
    assert.deepEqual(shown.splitLabels, [])
    assert.deepEqual(shown.steps, [proposal.nextStep])
    if (shown.overflow > 0) win.setContentSize(480, 1100 + Math.ceil((shown.overflow + 64) / 0.65))
    await run(`document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))`)
    await delay(180)
    const visible = await run(`(() => {
      const list = document.querySelector('.agent-conversation')
      const card = list.querySelector('.personal-agent-proposal').getBoundingClientRect()
      const head = document.querySelector('.agent-capsule').getBoundingClientRect()
      const input = document.querySelector('.agent-composer').getBoundingClientRect()
      return card.top >= head.bottom && card.bottom <= input.top
    })()`)
    assert.ok(visible, 'The full suggestion must fit between the header and the input')
    assert.equal(await run(`document.querySelector('.agent-latest').hidden`), true, 'A fully visible suggestion is already at the latest message')
    const rect = await run(`(() => { const r = document.getElementById('personal-agent').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } })()`)
    const png = (await capturePaintedPage(win, rect)).toPNG()
    const file = `case-${shots.length + 1}-${name}.png`
    fs.writeFileSync(path.join(outDir, file), png)
    console.log('CAPTURED', file)
    shots.push({ label: CASE_NAMES[name], count: proposal.evidence.length, height: rect.height, png })
  }

  const url = png => 'data:image/png;base64,' + png.toString('base64')
  const rows = []
  for (let i = 0; i < shots.length; i += 2) rows.push(Math.max(...shots.slice(i, i + 2).map(shot => shot.height)) + 96)
  const height = 106 + rows.reduce((sum, row) => sum + row + 14, 0)
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:#000;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;width:1080px;height:${height}px;padding:22px;display:flex;flex-direction:column;gap:14px}
    header{border-bottom:1px solid #27272a;padding-bottom:12px}
    h1{font-size:19px;font-weight:700;letter-spacing:-.02em}
    header p{font-size:12px;color:#a1a1aa;margin-top:4px}
    .grid{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:${rows.map(size => size + 'px').join(' ')};gap:14px;flex:1;min-height:0}
    .cell{background:#0d0d0f;border:1px solid #27272a;border-radius:12px;padding:11px;display:flex;flex-direction:column;gap:7px;overflow:hidden}
    .cap{font-size:13px;font-weight:700}
    .desc{font-size:11px;line-height:1.4;color:#8b8b93;min-height:32px}
    .box{flex:1;min-height:0;border-radius:8px;overflow:hidden;border:1px solid #1b1b1e;background:#000;display:flex;align-items:center;justify-content:center}
    .box img{width:100%;height:100%;object-fit:contain;object-position:top}
  </style></head><body>
  <header><h1>Personal Agent · 主动建议</h1><p>真实模型生成 · 模拟数据源 · Electron 渲染</p></header>
  <div class="grid">${shots.map(s => `<div class="cell"><div class="cap">${s.label}</div><div class="desc">引用 ${s.count} 条观测记录</div><div class="box"><img src="${url(s.png)}"/></div></div>`).join('')}</div>
  </body></html>`
  const matrixPath = path.join(profile, 'cases.html')
  fs.writeFileSync(matrixPath, html)
  const grid = new BrowserWindow({ show: false, width: 1080, height, useContentSize: true, webPreferences: { contextIsolation: true, sandbox: true, offscreen: true, backgroundThrottling: false } })
  await grid.loadFile(matrixPath)
  await delay(500)
  fs.writeFileSync(path.join(outDir, 'agent-cases-matrix.png'), (await capturePaintedPage(grid)).toPNG())
  console.log('CAPTURED agent-cases-matrix.png')
  console.log('OUT_DIR ' + outDir)

  win.destroy(); grid.destroy(); app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
