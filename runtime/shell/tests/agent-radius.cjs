// Asserts one concentric radius scale across Agent surfaces in the real renderer.
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const assert = require('node:assert/strict')
const os = require('node:os')
const fs = require('node:fs')
const { capturePaintedPage } = require('./helpers/native-page-capture')

app.commandLine.appendSwitch('ozone-platform', 'headless')
app.disableHardwareAcceleration()
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-agent-radius-'))
app.setPath('userData', profile)
app.on('will-quit', () => { try { fs.rmSync(profile, { recursive: true, force: true }) } catch {} })
const timer = setTimeout(() => app.exit(1), 90000)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

// An unrelated Pi update retains its Reply target beside the recommendation.
const remoteMessage = {
  id: '4'.repeat(64),
  at: 1000,
  text: 'Synthetic Pi update.',
  presentation: 'assistant_update',
  sources: [{
    key: 'a'.repeat(64), revision: 'b'.repeat(64), threadId: 'c'.repeat(64),
    machine: 'CM5', sessionId: 'synthetic-session', project: '/synthetic/training',
    taskName: 'Synthetic Mac', control: 'report_only', availability: 'live',
  }],
}

const proposal = {
  id: 'e311a280-c0b9-4411-96cd-4e1e92385349',
  ruleId: 'dry-soil',
  status: 'pending',
  offered: true,
  presented: true,
  advice: '检测到盆栽土壤湿度**偏低**，建议检查并记录补水。',
  preview: {
    summary: '理想中心（公司） → 静安里（家）',
    items: [{ label: '预计耗时', value: '52min', tone: 'warn' }, { label: '车型', value: '约 32 元' }],
    from: [{ handle: 'from-a', name: '理想中心' }],
    to: [{ handle: 'to-a', name: '静安里' }]
  },
  action: { tool: 'memory_update', params: { category: 'watering', value: '已检查盆土' } },
  confirmation: '记住 watering：已检查盆土',
  nextStep: '保存浇水备忘',
  createdAt: new Date().toISOString(),
  evidence: [{ readingId: 'odk.tile.hydra', field: 'soilPercent', value: 12, state: 'live', measuredAt: new Date().toISOString() }]
}

app.whenReady().then(async () => {
  for (const channel of ['odk-opencode-go-status', 'odk-pi-sessions', 'odk-hydra-status', 'odk-weread-highlight',
    'odk-futu-holdings', 'odk-weather-status', 'odk-user-apps-list', 'odk-camera-frame', 'odk-app-manager-list',
    'odk-personal-agent-status', 'odk-remote-publish-page-state', 'odk-personal-agent-consumer-ready',
    'odk-renderer-development-plugins', 'odk-remote-link-state']) {
    ipcMain.handle(channel, () => ({ ok: false, sessions: [], workspaces: [], apps: [], state: 'disconnected', sequence: 0 }))
  }
  ipcMain.handle('odk-personal-agent-text', () => ({ accepted: true }))
  ipcMain.handle('odk-personal-agent-proposal', () => ({ accepted: true }))
  let status = { state: 'idle', judgment: { status: 'ready', provider: 'model', model: 'fixture' },
    proposals: [proposal], proposalCapabilities: { read: true, respond: true, acknowledge: true },
    remote: { state: 'partial', messages: [remoteMessage], replies: [] } }
  ipcMain.removeHandler('odk-personal-agent-status')
  ipcMain.handle('odk-personal-agent-status', () => status)

  const win = new BrowserWindow({
    show: false, width: 480, height: 960, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../src/preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true }
  })
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: /^https?:/.test(details.url) }))
  await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'))
  win.webContents.debugger.attach('1.3')
  const run = script => win.webContents.executeJavaScript(script)
  await delay(700)
  await run(`(() => { if (window.odkPersonalAgent) window.odkPersonalAgent.supportsReplyTo = true })()`)
  status = { ...status, state: 'thinking', transcript: '请把检查结果和下一步简洁列出。' }
  win.webContents.send('odk-personal-agent-status', status)
  await delay(30)
  status = { ...status, state: 'idle', message: '检查已完成。当前数据已核对，可以继续查看详细结果。' }
  win.webContents.send('odk-personal-agent-status', status)
  await delay(350)
  await run(`document.querySelector('[data-proposal-action="execute"]')?.click()`)
  await delay(150)
  await run(`(() => { const d = document.querySelector('.personal-agent-ride-route'); if (d) d.hidden = false })()`)
  await delay(150)

  const read = () => run(`(() => {
    const num = v => {
      if (v.includes('50%')) return Infinity
      if (v === '0px') return 0
      const m = v.match(/(-?[\\d.]+)px/)
      return m ? parseFloat(m[1]) : NaN
    }
    const px = sel => { const n = document.querySelector(sel); if (!n) return null; const s = getComputedStyle(n); const r = n.getBoundingClientRect(); return { sel, tl: s.borderTopLeftRadius, tr: s.borderTopRightRadius, br: s.borderBottomRightRadius, radius: num(s.borderTopLeftRadius), width: r.width, height: r.height } }
    const panel = document.querySelector('.agent-panel')
    const probe = document.createElement('span')
    probe.hidden = true
    probe.style.cssText = 'padding-top:var(--agent-pad-surface);padding-right:var(--agent-pad-card);row-gap:var(--agent-gap-block);column-gap:var(--agent-gap-chip)'
    panel.append(probe)
    const { paddingTop: padSurface, paddingRight: padCard, rowGap: gapBlock, columnGap: gapChip } = getComputedStyle(probe)
    probe.remove()
    return {
      tokens: {
        padSurface, padCard, pill: getComputedStyle(panel).getPropertyValue('--odk-radius-pill').trim()
      },
      markdown: (() => {
        const advice = document.querySelector('.agent-recommendation .personal-agent-proposal-advice')
        const remote = document.querySelector('.agent-update .agent-message-body')
        const textInset = node => {
          const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()
          const range = document.createRange()
          range.selectNodeContents(text)
          const bubble = node.closest('.agent-message-bubble').getBoundingClientRect()
          return +(range.getClientRects()[0].left - bubble.left).toFixed(1)
        }
        return {
          adviceStrong: advice ? advice.querySelector('strong')?.textContent ?? null : null,
          adviceScript: advice ? !!advice.querySelector('script') : null,
          adviceText: advice ? advice.textContent : null,
          remoteText: remote ? remote.textContent : null,
          leadingInsets: [textInset(remote), textInset(advice)],
        }
      })(),
      padding: (() => {
        const q = s => { const n = document.querySelector(s); if (!n) return null; const c = getComputedStyle(n); return [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft] }
        const lineRatio = selector => {
          const { fontSize, lineHeight } = getComputedStyle(document.querySelector(selector))
          return parseFloat(lineHeight) / parseFloat(fontSize)
        }
        const card = q('.personal-agent-preview-card'), chip = q('.personal-agent-preview-chip')
        return { card, chip, cardPad: padCard, gapBlock, gapChip,
          proposalGap: getComputedStyle(document.querySelector('.personal-agent-proposal')).rowGap,
          lineRatios: ['.personal-agent-proposal-advice', '.personal-agent-preview-summary', '.personal-agent-preview-chip'].map(lineRatio) }
      })(),
      parts: {
        capsule: px('.agent-identity .agent-capsule'),
        bubble: px('.agent-message-bubble'),
        card: px('.personal-agent-preview-card'),
        chip: px('.personal-agent-preview-chip'),
        inset: px('.personal-agent-preview-card ul.openui-option-set'),
        next: px('.personal-agent-proposal-next'),
        confirm: px('.personal-agent-proposal-primary'),
        secondary: px('.personal-agent-proposal-secondary'),
        composer: px('.agent-composer'),
        composerButton: px('.agent-composer .agent-send'),
        latest: px('.agent-latest'),
        footerReply: px('.agent-recommendation .agent-session-reply'),
        remoteReply: px('.agent-update .agent-session-reply')
      },
      bubbleTrailingGaps: [...document.querySelectorAll('.agent-message-assistant .agent-message-bubble')]
        .filter(node => node.getClientRects().length)
        .map(node => +(node.closest('.agent-message').getBoundingClientRect().right - node.getBoundingClientRect().right).toFixed(1)),
      optionListReadOnly: (() => {
        const options = document.querySelector('.personal-agent-preview-card ul.openui-option-set')
        return Boolean(options?.querySelector('li')) && !options.querySelector('button, select, input')
      })(),
      footer: (() => {
        const sel = s => document.querySelector('.agent-update ' + s)
        const reply = sel('.agent-session-reply')
        const name = sel('.agent-session-name')
        const bubble = sel('.agent-message-bubble')
        const group = sel('.agent-update-sources')
        const open = sel('.agent-update-sources .agent-session-open')
        const svg = sel('.agent-update-sources .agent-session-open svg')
        const cs = n => n ? getComputedStyle(n) : null
        const rect = n => n ? n.getBoundingClientRect() : null
        const B = rect(bubble)
        return {
          bubblePad: bubble ? [cs(bubble).paddingTop, cs(bubble).paddingRight, cs(bubble).paddingBottom, cs(bubble).paddingLeft] : null,
          groupGap: group ? cs(group).rowGap : null,
          gapBlock,
          // Icon and source text stay strictly on one line. The group may take a
          // tiny optical nudge below the Reply centre (a transform, not a layout
          // move), so the Reply and the touch target stay put.
          iconLeft: svg ? +(rect(svg).left - B.left).toFixed(1) : null,
          iconBottom: svg ? +(B.bottom - rect(svg).bottom).toFixed(1) : null,
          textBottom: name ? +(B.bottom - rect(name).bottom).toFixed(1) : null,
          replyRight: reply ? +(B.right - rect(reply).right).toFixed(1) : null,
          replyBottom: reply ? +(B.bottom - rect(reply).bottom).toFixed(1) : null,
          iconTextSpread: svg && name ? +Math.abs((rect(svg).top + rect(svg).height/2) - (rect(name).top + rect(name).height/2)).toFixed(1) : null,
          sourceNudge: name && reply ? +((rect(name).top + rect(name).height/2) - (rect(reply).top + rect(reply).height/2)).toFixed(1) : null,
          openBoxH: open ? +rect(open).height.toFixed(1) : null,
          touchTarget: open ? parseFloat(cs(open).minHeight) : null,
          padLeft: parseFloat(cs(bubble).paddingLeft),
          padBottom: parseFloat(cs(bubble).paddingBottom),
        }
      })(),
    }
  })()`)

  const record = { theme: null, values: {} }
  const captureDir = process.argv.find(arg => arg.startsWith('--capture-dir='))?.slice('--capture-dir='.length)
  if (captureDir) fs.mkdirSync(captureDir, { recursive: true })
  const surfaceColors = () => run(`(() => {
    const color = value => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d'); context.fillStyle = value; context.fillRect(0,0,1,1);
      return [...context.getImageData(0,0,1,1).data];
    };
    const read = selector => {
      const node = document.querySelector(selector), style = getComputedStyle(node);
      return { fill: color(style.backgroundColor), foreground: color(style.color),
        edge: color(style.outlineColor), edgeWidth: style.outlineWidth, edgeStyle: style.outlineStyle,
        border: style.borderTopWidth, size: style.fontSize };
    };
    const probe = document.createElement('i'); probe.style.color = 'var(--odk-surface)'; document.body.append(probe);
    const base = color(getComputedStyle(probe).color); probe.remove();
    return { base, assistant: read('.agent-update .agent-message-bubble'), owner: read('.agent-message-user'),
      generated: read('.agent-recommendation .agent-message-bubble'), ordinary: read('.agent-message-assistant:not(.agent-update):not(.agent-recommendation) .agent-message-bubble'),
      supporting: color(getComputedStyle(document.querySelector('.agent-session-name')).color) };
  })()`)
  const luminance = color => color.slice(0,3).map(channel => {
    const value = channel / 255; return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126,0.7152,0.0722][index], 0)
  const contrast = (a,b) => (Math.max(luminance(a),luminance(b))+0.05)/(Math.min(luminance(a),luminance(b))+0.05)
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) for (const [width, height] of [[1280, 800], [480, 960]]) {
    win.setContentSize(width, height)
    await run(`odkTheme.set(${JSON.stringify(theme)}); document.fonts.ready`)
    await delay(320)
    if (captureDir && width === 1280) {
      await run('document.querySelector(".agent-conversation").scrollTop=document.querySelector(".agent-conversation").scrollHeight')
      for (const [name, fill, owner, edge] of [
        ['raised', 'var(--odk-elevated)', 'var(--odk-elevated)', 'transparent'],
        ['edged', 'color-mix(in srgb, var(--odk-elevated) 45%, var(--odk-button))', 'color-mix(in srgb, var(--odk-elevated) 45%, var(--odk-button))', 'color-mix(in srgb, var(--odk-stroke-focus) 20%, var(--odk-stroke))'],
        ['layered', 'color-mix(in srgb, var(--odk-elevated) 45%, var(--odk-button))', 'var(--odk-button)', 'color-mix(in srgb, var(--odk-stroke-focus) 20%, var(--odk-stroke))'],
      ]) {
        const key = await win.webContents.insertCSS('.agent-message-bubble,.agent-message-user{background:'+fill+'!important;outline:1px solid '+edge+'!important;outline-offset:-1px!important}.agent-message-user{background:'+owner+'!important}')
        try {
          await run('document.fonts.ready');
          const region = await run(`(() => { const r=document.getElementById('personal-agent').getBoundingClientRect();return {x:Math.floor(r.x),y:Math.floor(r.y),width:Math.floor(r.width),height:Math.floor(r.height)} })()`)
          fs.writeFileSync(path.join(captureDir, theme+'-'+name+'.png'), (await capturePaintedPage(win, region)).toPNG())
        } finally { await win.webContents.removeInsertedCSS(key) }
      }
    }
    const colors = await surfaceColors()
    if (captureDir) {
      const region = await run(`(() => { const r=document.getElementById('personal-agent').getBoundingClientRect();return {x:Math.floor(r.x),y:Math.floor(r.y),width:Math.floor(r.width),height:Math.floor(r.height)} })()`)
      fs.writeFileSync(path.join(captureDir, theme+'-'+width+'-actual.png'), (await capturePaintedPage(win,region)).toPNG())
    }
    record.values[theme+'/'+width+'/surfaces'] = colors
    assert.ok(luminance(colors.assistant.fill) > luminance(colors.base), theme+': reply fill rises above the base surface')
    assert.ok(contrast(colors.owner.fill, colors.assistant.fill) >= 1.12 && luminance(colors.owner.fill)>luminance(colors.assistant.fill), theme+': owner and Agent fills have a visible tonal difference')
    for (const role of ['assistant','owner','generated','ordinary']) {
      const surface = colors[role]
      assert.equal(surface.fill[3],255, theme+'/'+role+': an opaque fill keeps text contrast independent of the backdrop')
      assert.equal(surface.size,'24px',theme+'/'+role+': message type stays at 24px')
      assert.ok(contrast(surface.foreground,surface.fill)>=4.5,theme+'/'+role+': message text stays readable')
      assert.ok(surface.edgeWidth==='1px' && surface.edgeStyle==='solid' && contrast(surface.edge,surface.fill)>=1.3,theme+'/'+role+': an inset edge separates the message')
      assert.equal(surface.border,'0px',theme+'/'+role+': the edge cannot change padding or wrapping')
    }
    assert.ok(contrast(colors.supporting,colors.assistant.fill)>=4.5,theme+': the source caption stays readable on its reply bubble')
    assert.deepEqual(colors.assistant.fill,colors.generated.fill,theme+': generated content shares the reply surface')
    assert.deepEqual(colors.assistant.fill,colors.ordinary.fill,theme+': ordinary replies share the same surface')
    const m = await read()
    record.theme = theme
    record.values[`${theme}/${width}`] = m
    for (const [name, part] of Object.entries(m.parts)) {
      if (!part) continue
      assert.ok(!Number.isNaN(part.radius), `${theme}/${name}: unparseable radius ${part.tl}`)
      assert.equal(part.tl, part.tr, `${theme}/${name}: horizontal and vertical radii differ`)
      assert.equal(part.tl, part.br, `${theme}/${name}: opposite corners differ`)
    }
    // Concentric means each inner radius equals its container radius minus the padding
    // between them, so the corners stay tangent. A proportional guess would pass an
    // ordering check but fail this one.
    const radius = name => (name in m.parts && m.parts[name]) ? m.parts[name].radius : null
    const bubble = radius('bubble'), card = radius('card'), inset = radius('inset'), control = m.parts.confirm.radius, chip = radius('chip')
    const padSurface = parseFloat(m.tokens.padSurface), padCard = parseFloat(m.tokens.padCard)
    assert.equal(padSurface, 12, `${theme}: bubble block inset follows the 24px spacing scale`)
    assert.equal(padCard, 12, `${theme}: card inset follows the 24px spacing scale`)
    const near = (a, b) => Math.abs(a - b) <= 0.02
    assert.equal(m.optionListReadOnly, true, `${theme}: the inset must be a read-only option list`)
    if (theme === 'pixel') {
      assert.equal(bubble, 0, 'pixel: surface collapses')
      assert.equal(card, 0, 'pixel: card collapses')
      assert.equal(inset, 0, 'pixel: inset collapses')
      assert.equal(control, 0, 'pixel: control collapses')
      assert.equal(chip, 0, 'pixel: chip collapses')
    } else {
      assert.ok(near(bubble - card, padSurface), `${theme}: card ${card} must equal surface ${bubble} minus padding ${padSurface}`)
      assert.equal(inset, 0, `${theme}: the read-only option list remains unframed`)
      assert.ok(near(card - chip, padCard), `${theme}: chip ${chip} must equal card ${card} minus padding ${padCard}`)
      assert.equal(control, card, `${theme}: an action button shares the card radius (${card})`)
      assert.ok(bubble > card && card > chip, `${theme}: the framed surface chain decreases strictly`)
    }
    // Advice renders safe semantic Markdown: strong shows, raw HTML never runs.
    assert.equal(m.markdown.adviceStrong, '偏低', `${theme}: advice strong text renders through the safe Markdown library`)
    assert.equal(m.markdown.adviceScript, false, `${theme}: advice never injects a script element`)
    assert.ok(m.markdown.adviceText?.includes('检测到盆栽土壤湿度偏低'), `${theme}: advice keeps its full readable sentence`)
    assert.deepEqual(m.markdown.leadingInsets, [18, 18], `${theme}/${width}: remote prose and advice start at the same reading inset`)
    assert.equal(m.parts.footerReply, null, `${theme}: the recommendation cannot inherit an unrelated session Reply`)
    assert.ok(m.parts.remoteReply, `${theme}: a remote message keeps its own Reply`)
    assert.ok(m.bubbleTrailingGaps.length >= 2, `${theme}/${width}: both assistant bubbles render`)
    assert.deepEqual(
      { trailingGaps: m.bubbleTrailingGaps, right: m.footer.replyRight, bottom: m.footer.replyBottom },
      { trailingGaps: m.bubbleTrailingGaps.map(() => 0), right: padSurface, bottom: padSurface },
      `${theme}/${width}: bubbles fill the lane and Reply shares the trailing and bottom inset`,
    )
    const footerR = m.parts.remoteReply.radius
    assert.equal(footerR, card, `${theme}: footer Reply ${footerR} must share the card radius ${card}`)
    assert.equal(footerR, control, `${theme}: footer Reply must share the action button radius ${control}`)
    const [padTop, padRight, padBottom, padLeft] = m.footer.bubblePad.map(parseFloat)
    assert.equal(padTop, padSurface, `${theme}: bubble top padding keeps the surface token`)
    assert.equal(padBottom, padSurface, `${theme}: bubble bottom padding is not reduced below the surface token`)
    assert.equal(padRight, padLeft, `${theme}: bubble horizontal padding stays symmetric`)
    assert.equal(m.footer.groupGap, m.footer.gapBlock, `${theme}: footer spacing comes from the named block gap`)
    // Icon and source text stay strictly on one line. The source group sits a
    // small optical 2px below the Reply centre; a 13px layout break is refused.
    // The larger gap below the small text is matched by growing the left inset.
    assert.ok(m.footer.iconTextSpread <= 1,
      `${theme}: icon and text must share a horizontal line (spread ${m.footer.iconTextSpread})`)
    assert.ok(m.footer.sourceNudge >= 1 && m.footer.sourceNudge <= 3,
      `${theme}: source group nudge ${m.footer.sourceNudge} must be a small optical offset (1-3px)`)
    const leftInset = padLeft + padCard
    assert.equal(m.footer.iconLeft, leftInset,
      `${theme}: source left inset ${m.footer.iconLeft} grows by the card padding token to ${leftInset}`)
    assert.ok(Math.abs(m.footer.iconLeft - m.footer.textBottom) <= 3,
      `${theme}: left inset ${m.footer.iconLeft} matches the gap below the text ${m.footer.textBottom}`)
    assert.equal(m.footer.touchTarget, 44, `${theme}: the session source keeps its 44px touch target`)
    if (theme === 'pixel') {
      assert.equal(footerR, 0, 'pixel: footer Reply collapses')
    }
    const pad = m.padding
    assert.deepEqual(pad.card, [pad.cardPad, pad.cardPad, pad.cardPad, pad.cardPad], `${theme}: card padding matches the concentric token on all four sides`)
    assert.equal(pad.proposalGap, pad.gapBlock, `${theme}: block gap comes from the named scale`)
    assert.deepEqual(pad.lineRatios, [1.5, 1.5, 1.5], `${theme}: advice, summary and chips share the same line-height ratio`)
    assert.ok(parseFloat(pad.chip[0]) >= parseFloat(pad.gapChip), `${theme}: chip text does not crowd its corners`)
    assert.equal(m.parts.composer.radius, bubble, `${theme}: composer and bubble share one surface radius`)
    assert.equal(m.parts.latest.tl, m.tokens.pill, `${theme}: the latest overlay uses the theme's pill radius`)
    // Pixel collapses every level to a hard edge.
    if (theme === 'pixel') for (const [name, part] of Object.entries(m.parts)) {
      if (part) assert.equal(part.radius, 0, `pixel/${name}: expected a hard edge, got ${part.tl}`)
    } else {
      // No level may fall back to a pill or an unrelated fixed value.
      for (const [name, part] of Object.entries(m.parts)) {
        if (!part || name === 'composerButton' || name === 'latest') continue
        assert.ok(Number.isFinite(part.radius) && part.radius < 40, `${theme}/${name}: ${part.tl} is not part of the concentric scale`)
      }
      // A square icon control reads as a circle, so it is not part of the surface chain.
      const cbtn = m.parts.composerButton
      assert.equal(cbtn.tl, '50%', `${theme}: the square send control is a circle, got ${cbtn.tl}`)
      assert.ok(Math.abs(cbtn.width - cbtn.height) < 1, `${theme}: the circle needs a square box, got ${cbtn.width}x${cbtn.height}`)
    }
    console.log(`AGENT_RADIUS ${theme}/${width} ${JSON.stringify({ bubble, card, inset, control, chip, send: m.parts.composerButton?.tl })}`)
  }
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    await run(`odkTheme.set(${JSON.stringify(theme)}); document.fonts.ready`)
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-contrast',value:'more'}]})
    const increased = await surfaceColors()
    for (const role of ['assistant','owner','generated','ordinary']) assert.ok(contrast(increased[role].edge,increased[role].fill)>=3,theme+'/'+role+': increased contrast uses a strong message edge')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]})
    const forced = await surfaceColors()
    for (const role of ['assistant','owner','generated','ordinary']) {
      assert.ok(contrast(forced[role].foreground,forced[role].fill)>=4.5 && contrast(forced[role].edge,forced[role].fill)>=3,theme+'/'+role+': system colors keep text and message edges visible')
      assert.deepEqual(forced[role].fill,forced.assistant.fill,theme+': system canvas overrides tonal role differences')
    }
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]})
  }
  fs.writeFileSync(path.join(os.tmpdir(), 'odk-agent-radius.json'), JSON.stringify(record, null, 2))
  if (captureDir) fs.writeFileSync(path.join(captureDir,'contrast-metrics.json'),JSON.stringify(record,null,2))
  console.log('AGENT_RADIUS_PASS: full assistant lane, equal Reply insets and concentric radii across four themes and two widths')
  clearTimeout(timer)
  win.destroy()
  app.exit(0)
}).catch(error => { console.error(error); clearTimeout(timer); app.exit(1) })
