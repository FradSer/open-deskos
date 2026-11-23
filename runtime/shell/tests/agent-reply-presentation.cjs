const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const assert = require('node:assert/strict')
const os = require('node:os')
const fs = require('node:fs')
const { capturePaintedPage } = require('./helpers/native-page-capture')
const { integrationURL } = require('./helpers/repo-root')
const { randomUUID } = require('node:crypto')

const nativeGpu = (process.argv.includes('--native-gpu') || (process.platform === 'linux' && process.arch === 'arm64' && require('../src/gpu-config').resolveGpuBackend() === 'mali'))
  ? require('./helpers/native-gpu').nativeGpuCheck(app) : null
if (!nativeGpu) {
  app.commandLine.appendSwitch('ozone-platform', 'headless')
  app.disableHardwareAcceleration()
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-agent-reply-presentation-'))
app.setPath('userData', profile)
app.on('will-quit', () => { try { fs.rmSync(profile, { recursive: true, force: true }) } catch {} })
const timer = setTimeout(() => app.exit(1), 90000)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

const reply = [
  '已在目标 **cm5**、项目 `/home/orangepi/Developer/open-deskos` 启动 Hosted Pi 草稿任务。任务正在运行；尚无草稿路径或字段解析检查结果，因此暂不能确认这些工作已完成。',
  '',
  '完成检查未通过证据校验，尚不能确认完成。安装工具另行验证并成功安装当前包。',
  '',
  '仍需确认：返回准确的 taskId、目标 cm5 和项目路径收据；创建 Widget 草稿并返回草稿路径及独立字段解析检查结果。',
].join('\n')
let replyActionHandler = () => ({accepted:false,delivery:'refused'})

app.whenReady().then(async () => {
  for (const channel of ['odk-opencode-go-status', 'odk-pi-sessions', 'odk-hydra-status', 'odk-weread-highlight',
    'odk-futu-holdings', 'odk-weather-status', 'odk-user-apps-list', 'odk-camera-frame', 'odk-app-manager-list',
    'odk-personal-agent-status', 'odk-remote-publish-page-state', 'odk-personal-agent-consumer-ready',
    'odk-renderer-development-plugins', 'odk-remote-link-state']) {
    ipcMain.handle(channel, () => ({ ok: false, sessions: [], workspaces: [], apps: [], state: 'disconnected', sequence: 0 }))
  }
  ipcMain.handle('odk-personal-agent-text', () => ({ accepted: true }))
  ipcMain.handle('odk-personal-agent-proposal', () => ({ accepted: true }))
  ipcMain.handle('odk-personal-agent-reply-action', (_event,id) => replyActionHandler(id))

  const win = new BrowserWindow({
    show: false, width: 480, height: 925, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../src/preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true },
  })
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: /^https?:/.test(details.url) }))
  await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'))
  if (nativeGpu) await nativeGpu(win)
  const run = script => win.webContents.executeJavaScript(script)
  await delay(700)

  // A generated card is the result: full by default, collapsed only when very long.
  const card = (...paragraphs) => ({ type: 'Suggestion', props: {}, children: [
    { type: 'Heading', props: { value: '安装状态' }, children: [] },
    { type: 'Reading', props: { label: 'cm5-api-clock', value: 'UTC Live 2.1' }, children: [] },
    ...paragraphs.map(value => ({ type: 'Text', props: { value }, children: [] })),
  ] })
  const normal = card('读数未包含设备名字段，本次只读取，未安装或改动任何包。')
  const paragraph = '读数未包含设备名字段，无法断定是哪台机器。'.repeat(9)
  const lastParagraph = '设备验收仍待确认。'
  const veryLong = card(paragraph, paragraph, paragraph, lastParagraph)

  const lead = '两个包都读到了，没有改动。'
  const sendCard = async ui => {
    win.webContents.send('odk-personal-agent-status', {
      state: 'idle', message: reply, replyPresentation: { text: lead, ui },
      proposals: [], proposalCapabilities: { read: true, respond: true, acknowledge: true },
      remote: { state: 'partial', messages: [], replies: [] },
    })
    await delay(300)
    return run(`(() => {
      const detail = document.querySelector('.agent-remote-detail')
      if (!detail) return { error: 'no detail card' }
      const cardEl = detail.querySelector('.openui-suggestion')
      if (!cardEl) return { error: 'no generated detail' }
      const toggle = detail.querySelector('.agent-remote-detail-expand')
      const cardStyle = getComputedStyle(cardEl)
      const children = [...cardEl.children]
      const gap = parseFloat(cardStyle.rowGap)
      const childGaps = children.slice(1).map((element, index) =>
        element.getBoundingClientRect().top - children[index].getBoundingClientRect().bottom)
      return { lead: detail.previousSibling?.textContent, tag: detail.tagName, clipped: detail.classList.contains('agent-remote-detail-clipped'),
        expanded: detail.classList.contains('agent-remote-detail-expanded'),
        hasToggle: !!toggle, toggleText: toggle?.textContent, ariaExpanded: toggle?.getAttribute('aria-expanded'),
        cardVisible: cardEl.getBoundingClientRect().height > 0,
        flat: cardStyle.backgroundColor === 'rgba(0, 0, 0, 0)' && cardStyle.boxShadow === 'none' &&
          ['Top', 'Right', 'Bottom', 'Left'].every(side => parseFloat(cardStyle['border' + side + 'Width']) === 0 &&
            parseFloat(cardStyle['padding' + side]) === 0),
        fade: cardStyle.maskImage !== 'none', togglePosition: toggle ? getComputedStyle(toggle).position : null,
        textLength: cardEl.textContent.length, gap, childGaps }
    })()`)
  }

  const shown = await sendCard(normal)
  assert.ok(!shown.error, shown.error)
  assert.equal(shown.lead, lead, 'the card shows its lead instead of repeating the original text')
  assert.equal(shown.clipped, false, 'a normal generated card must render in full')
  assert.equal(shown.hasToggle, false, 'a normal card must not show an expand control')
  assert.equal(shown.cardVisible, true, 'the normal card content must be visible')
  assert.equal(shown.flat, true, 'the generated reply shares the message surface and inset')
  assert.ok(shown.childGaps.every(gap => Math.abs(gap - shown.gap) <= 1),
    `reply card spacing must use its ${shown.gap}px gap, measured ${shown.childGaps.join(', ')}px`)
  console.log(`PASS normal card: ${shown.tag}, fully visible, ${shown.textLength} chars, no expand control`)

  const long = await sendCard(veryLong)
  assert.equal(long.tag, 'DIV', 'a very long card stays one card message, not a details list')
  assert.equal(long.clipped, true, 'a very long card is clipped')
  assert.equal(long.fade, true, 'the clipped card fades out at the bottom')
  assert.equal(long.hasToggle, true, 'an expand text button is present')
  assert.equal(long.toggleText, 'Show more')
  assert.equal(long.ariaExpanded, 'false', 'the card starts collapsed')
  assert.equal(long.togglePosition, 'absolute', 'the button overlays the fade')
  const originalTheme = await run('document.documentElement.dataset.theme')
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    const toggle = await run(`(async () => {
      await odkTheme.set('${theme}')
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const style = getComputedStyle(document.querySelector('.agent-remote-detail-expand'))
      return { fill: style.backgroundColor, material: style.backgroundImage, blur: style.backdropFilter,
        border: style.borderTopWidth, shadow: style.boxShadow }
    })()`)
    assert.deepEqual(toggle, { fill: 'rgba(0, 0, 0, 0)', material: 'none', blur: 'none', border: '0px', shadow: 'none' },
      theme + ': only the text sits over the card fade')
  }
  await run(`odkTheme.set(${JSON.stringify(originalTheme)})`)
  console.log(`PASS very-long card: clipped card with bottom fade, Show more overlay, ${long.textLength} chars`)

  await run(`document.querySelector('.agent-remote-detail-expand')?.click()`)
  await delay(100)
  const opened = await run(`(() => { const d=document.querySelector('.agent-remote-detail'); const t=d?.querySelector('.agent-remote-detail-expand');
    return { expanded:d?.classList.contains('agent-remote-detail-expanded'), toggleText:t?.textContent,
      ariaExpanded:t?.getAttribute('aria-expanded'), fade:getComputedStyle(d.querySelector('.openui-suggestion')).maskImage!=='none',
      lastText: d.querySelector('.openui-suggestion').lastElementChild.textContent } })()`)
  assert.equal(opened.expanded, true, 'clicking Show more reveals the whole card')
  assert.equal(opened.toggleText, 'Show less')
  assert.equal(opened.ariaExpanded, 'true')
  assert.equal(opened.fade, false, 'an expanded card has no fade')
  assert.equal(opened.lastText, lastParagraph, 'the final paragraph remains in the expanded card')
  console.log('PASS expanded: whole card visible, no fade, Show less')

  const refreshed = await sendCard(veryLong)
  assert.equal(refreshed.expanded, true, 'an unchanged reply keeps its open card across a status refresh')
  assert.equal(refreshed.ariaExpanded, 'true')

  win.webContents.send('odk-personal-agent-status', {
    state: 'idle', message: reply, replyPresentation: { text: lead, ui: null },
  })
  await delay(100)
  const fallback = await run(`(() => {
    const body = [...document.querySelectorAll('.agent-message-body')].at(-1)
    return { text: body?.textContent, card: Boolean(body?.querySelector('.agent-remote-detail')) }
  })()`)
  assert.match(fallback.text, /仍需确认/)
  assert.equal(fallback.card, false)

  const { projectPersonalAgentFrame } = require('../src/personal-agent-frame')
  const shortTurnId = 'f1111111-1111-4111-8111-111111111111'
  const repeated = { text: '', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Heading', props: { value: '验证场' }, children: [] },
    { type: 'Reading', props: { label: '验证场', value: '验证场' }, children: [] },
  ] } }
  for (const retained of [false, true]) {
    const frame = projectPersonalAgentFrame({ state: 'idle', ownerTurnId: shortTurnId, transcript: '以后请回复验证场。',
      message: '验证场', replyPresentation: repeated,
      ...(retained ? { conversation: { revision: 1, omittedCount: 0, turns: [{ id: shortTurnId, at: 1,
        transcript: '以后请回复验证场。', message: '验证场', state: 'idle', replyPresentation: repeated }] } } : {}),
    })
    win.webContents.send('odk-personal-agent-status', frame)
    await delay(150)
    const short = await run(`(() => {
      const body = [...document.querySelectorAll('.agent-message-body')].at(-1)
      const text = body?.querySelector('.openui-text')
      return { text: body?.textContent, card: Boolean(body?.querySelector('.agent-remote-detail')),
        font: text && getComputedStyle(text).fontSize }
    })()`)
    assert.equal(short.text, '验证场', `${retained ? 'history' : 'live'} reply must show the phrase once`)
    assert.equal(short.card, false)
    assert.equal(short.font, '24px')
  }
  await run(`document.querySelector('.agent-latest')?.click()`)
  await delay(150)
  const shortVisible = await run(`(() => {
    const body = [...document.querySelectorAll('.agent-message-body')].at(-1).getBoundingClientRect()
    const view = document.querySelector('.agent-conversation').getBoundingClientRect()
    return body.top >= view.top && body.bottom <= view.bottom + 1
  })()`)
  assert.equal(shortVisible, true, 'the single short reply is visible inside the conversation viewport')
  console.log('PASS live and retained short reply: one phrase, no generated card, 24px body')
  if (process.env.ODK_TEST_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.ODK_TEST_SCREENSHOT_DIR, { recursive: true })
    const image = await capturePaintedPage(win)
    fs.writeFileSync(path.join(process.env.ODK_TEST_SCREENSHOT_DIR, 'reply-short-once.png'), image.toPNG())
  }

  const { parseRemoteConversation } = require('../src/remote-conversation-frame')
  const task = {
    id: 'a'.repeat(64), at: 2000, text: '文档已更新。\n独立验收待确认。',
    presentation: 'assistant_update', verification: 'reported_unverified', synthesisVerification: 'passed',
    sources: [{ key: 'b'.repeat(64), revision: 'c'.repeat(64), threadId: 'd'.repeat(64), machine: 'Synthetic Mac',
      sessionId: 'synthetic-sdlc', project: '/synthetic', taskName: 'SDLC 文档', control: 'report_only' }],
  }
  const remoteCard = { text: '文档已更新。', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Text', props: { value: '独立验收待确认。' }, children: [] },
  ] } }
  const showTask = async item => {
    const remote = parseRemoteConversation({ state: 'live', messages: [item] })
    win.webContents.send('odk-personal-agent-status', { state: 'idle', remote })
    await delay(150)
    return run(`(() => {
      const rows = document.querySelectorAll('[data-remote-id="${task.id}"]')
      const body = rows[0]?.querySelector('.agent-message-body')
      const card = body?.querySelector('.openui-suggestion')
      const bubble = body.closest('.agent-message-bubble')
      const bubbleBounds = bubble.getBoundingClientRect()
      const reply = bubble.querySelector('.agent-session-reply').getBoundingClientRect()
      const source = bubble.querySelector('.agent-session-name')
      const sourceButton = source.closest('.agent-session-open').getBoundingClientRect()
      const lead = document.createRange()
      lead.selectNodeContents(body.firstChild)
      return { rows: rows.length, text: body?.textContent, lead: body?.firstChild?.textContent,
        card: card?.textContent, cardControls: card?.querySelectorAll('button, input, select').length,
        task: source.textContent, reply: bubble.querySelectorAll('.agent-session-reply').length,
        replyInsets: [+(bubbleBounds.right - reply.right).toFixed(1), +(bubbleBounds.bottom - reply.bottom).toFixed(1)],
        leadInset: +(lead.getClientRects()[0].left - bubbleBounds.left).toFixed(1),
        sourceTaller: source.getBoundingClientRect().height > reply.height,
        sourceReplyCenterDistance: Math.abs((sourceButton.top + sourceButton.bottom - reply.top - reply.bottom) / 2) }
    })()`)
  }
  const retainedTask = await showTask(task)
  assert.match(retainedTask.text, /文档已更新。\s*独立验收待确认。/)
  const presentedTask = await showTask({ ...task, replyPresentation: remoteCard })
  assert.equal(presentedTask.rows, 1)
  assert.equal(presentedTask.lead, remoteCard.text)
  assert.equal(presentedTask.card, '独立验收待确认。')
  assert.equal(presentedTask.cardControls, 0)
  assert.equal(presentedTask.task, 'SDLC 文档')
  assert.equal(presentedTask.reply, 1)
  assert.deepEqual(presentedTask.replyInsets, [12, 12], 'the generated card keeps equal Reply insets')
  assert.equal(presentedTask.text.match(/独立验收待确认。/g)?.length, 1)
  await run(`window.retainedTaskNode=document.querySelector('[data-remote-id="${task.id}"]')`)
  const composedCard = { text: '文档已更新。', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Readings', props: {}, children: [
      { type: 'Reading', props: { label: '独立验收', value: '待确认' }, children: [] },
    ] },
  ] } }
  await showTask({ ...task, replyPresentation: composedCard })
  const replaced = await run(`(() => {
    const row=document.querySelector('[data-remote-id="${task.id}"]');
    return {same:row===window.retainedTaskNode,readings:row.querySelectorAll('.openui-reading').length,
      value:row.querySelector('.personal-agent-preview-value')?.textContent,
      reply:row.querySelectorAll('.agent-session-reply').length};
  })()`)
  assert.deepEqual(replaced,{same:true,readings:1,value:'待确认',reply:1},'a new generated layout replaces the existing Text echo in place')
  win.setContentSize(320, 925)
  const longTaskName = '软件交付流程文档与独立验收报告'.repeat(3).slice(0, 40)
  const wrappedTask = await showTask({ ...task, replyPresentation: remoteCard,
    sources: [{ ...task.sources[0], taskName: longTaskName }],
  })
  assert.equal(wrappedTask.task, longTaskName)
  assert.equal(wrappedTask.sourceTaller, true, 'the source label wraps past the Reply height')
  assert.equal(wrappedTask.leadInset, 18, 'generated prose keeps the reading inset at 320px')
  assert.equal(wrappedTask.replyInsets[0], 12, 'Reply keeps its right inset beside a wrapped title')
  assert.ok(wrappedTask.sourceReplyCenterDistance <= 3, 'the wrapped source label and Reply align on the same row center')
  console.log('PASS task update: one read-only card with its retained source and Reply control')

  const alignmentTree = { type: 'Suggestion', props: {}, children: [
    { type: 'Heading', props: { value: '文档位置' }, children: [] },
    { type: 'Text', props: { value: '正文保留原有内容。\n\n| 名称 | 状态 |\n| :---: | ---: |\n| 文档 | 待确认 |' }, children: [] },
    { type: 'Readings', props: {}, children: [
      { type: 'Reading', props: { label: '目录', tone: 'good', value: 'INTENT.md、SPEC.md、PLAN.md、HANDOFF.md 作为当前任务唯一可编辑副本。'.repeat(2) }, children: [] },
      { type: 'Reading', props: { label: '日志', value: 'events.jsonl' }, children: [] },
      { type: 'Reading', props: { label: '独立验收', value: '待确认', tone: 'warn' }, children: [] },
    ] },
    { type: 'Metric', props: { label: '版本', value: '2.1' }, children: [] },
    { type: 'Badge', props: { value: '待确认' }, children: [] },
    { type: 'Stack', props: {}, children: [{ type: 'Text', props: { value: '嵌套正文。' }, children: [] }] },
    { type: 'OptionSet', props: { label: '显示', mode: 'buttons' }, children: [
      { type: 'Option', props: { label: '当前副本', value: 'current' }, children: [] },
    ] },
  ] }
  for (const width of [320, 1280]) {
    win.setContentSize(width, 925)
    for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
      for (const recommendation of [false, true]) {
        const aligned = await run(`(async()=>{
          await odkTheme.set('${theme}');await document.fonts.ready;
          document.querySelector('[data-alignment-fixture]')?.remove();
          const host=document.createElement('article');host.dataset.alignmentFixture='true';
          host.className='agent-message agent-message-assistant'+(${recommendation}?' agent-recommendation':'');
          const bubble=document.createElement('div');bubble.className='agent-message-bubble';
          const group=document.createElement('div');group.className=${recommendation}?'personal-agent-proposal':'agent-remote-detail';
          if(${recommendation})group.dataset.compact='true';
          group.style.textAlign='right';
          group.append(odkOpenUIDOM.renderOpenUI(${JSON.stringify(alignmentTree)},{document,renderText:odkPersonalAgentReply.render}));
          bubble.append(group);host.append(bubble);document.querySelector('.agent-conversation').append(host);
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          const text=[...group.querySelectorAll('.openui-heading,.openui-text,.personal-agent-preview-label,.personal-agent-preview-value,.openui-badge,.openui-options-label,.openui-option,th,td')];
          const left=node=>{const s=getComputedStyle(node);return s.textAlign==='left'||s.textAlign==='start'&&s.direction==='ltr'};
          const values=[...group.querySelectorAll('.openui-reading .personal-agent-preview-value')];
          const range=document.createRange();range.selectNodeContents(values[0]);
          const lines=[...range.getClientRects()].filter(r=>r.width>0);
          const box=node=>node.getBoundingClientRect();
          const long=values[0], longStyle=getComputedStyle(long), label=long.previousElementSibling;
          const readingGroup=long.closest('.openui-readings');
          return {allLeft:text.length>=10&&text.every(left),
            noLeadingMargin:values.every(node=>parseFloat(getComputedStyle(node).marginInlineStart)===0),
            wrapped:lines.length>1,alignedLines:lines.every(r=>Math.abs(r.left-lines[0].left)<1),
            paragraph:box(long).top>=box(label).bottom-1 && Math.abs(box(long).left-box(readingGroup).left)<1 && Math.abs(box(long).right-box(readingGroup).right)<1,
            regular:longStyle.fontWeight==='400' && longStyle.fontSize==='24px' && longStyle.color===getComputedStyle(bubble).color,
            valueColumn:Math.abs(box(values[1]).left-box(values[2]).left)<1,
            exact:long.textContent===${JSON.stringify(alignmentTree.children[2].children[0].props.value)} && values[2].textContent==='待确认'};
        })()`)
        assert.ok(Object.values(aligned).every(Boolean),
          `${theme} ${width}px ${recommendation?'recommendation':'reply'}: reading hierarchy and alignment: ${JSON.stringify(aligned)}`)
      }
    }
  }
  await run(`document.querySelector('[data-alignment-fixture]')?.remove()`)
  win.setContentSize(320, 925)
  console.log('PASS OpenUI left alignment across four themes, two widths, replies and recommendations')

  const code = 'const previewCount = 2;\n  console.log(previewCount);'
  const source = ['检查 `previewCount`。', '', '```js', code, '```'].join('\n')
  const ownerTurnId = '12345678-1234-4123-8123-123456789abc'
  const codeProjection = { text: '', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Text', props: { value: source }, children: [] },
  ] } }
  win.webContents.send('odk-personal-agent-status', {
    state: 'idle', ownerTurnId, transcript: 'Show a preview', message: source, replyPresentation: codeProjection,
  })
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    await run(`(async()=>{await odkTheme.set('${theme}');await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})()`)
    const actual = await run(`(() => {
      const body = [...document.querySelectorAll('.agent-message-assistant .agent-message-body')].find(node => node.textContent.includes('previewCount'))
      const inline = body.querySelector(':not(pre) > code')
      const block = body.querySelector('pre > code')
      const style = node => node && getComputedStyle(node)
      return {
        openui: Boolean(block?.closest('.openui-suggestion')),
        inline: inline?.textContent, code: block?.textContent,
        fonts: [style(inline)?.fontFamily, style(block)?.fontFamily],
        sizes: [style(inline)?.fontSize, style(block)?.fontSize],
        radii: [style(inline)?.borderRadius, style(block?.parentElement)?.borderRadius],
        fits: body.scrollWidth <= body.clientWidth + 1,
      }
    })()`)
    assert.ok(actual.openui && actual.fits, theme + ': code stays inside the generated OpenUI reply')
    assert.equal(actual.inline, 'previewCount')
    assert.equal(actual.code, code + '\n')
    assert.deepEqual(actual.sizes, ['24px', '24px'])
    assert.ok(actual.fonts.every(font => font.startsWith('ui-monospace')), theme + ': code uses the shared monospace stack')
    assert.deepEqual(actual.radii, ['4px', '12px'], theme + ': code backgrounds have rounded corners')
  }
  console.log('PASS inline and fenced OpenUI code with rounded corners across four themes at 320px')

  // Drive real controls through the channel, service, and transaction engine.
  // Only the provider and model are substituted; this cannot reach a real ride.
  const { createRideEngine } = await import(integrationURL('personal-agent/src/didi/engine.mjs'))
  const { PersonalAgentService } = await import(integrationURL('personal-agent/src/service.mjs'))
  const { listen } = await import(integrationURL('personal-agent/src/socket.mjs'))
  const { protectProactivePath } = await import(integrationURL('personal-agent/src/proactive-private.mjs'))
  const { createPersonalAgentClient } = require('../src/personal-agent-client')
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(),'odk-reply-actions-'))
  protectProactivePath(stateDir)
  const calls = [], turns = []
  let clock = Date.now()
  const engine = await createRideEngine({stateFile:path.join(stateDir,'ride.json'),sandbox:true,now:()=>clock,
    call:async (name,args) => {
      calls.push(name)
      if(name==='maps_textsearch')return [{display_name:args.keywords,location:{lng:1,lat:2}}]
      if(name==='taxi_estimate')return {traceId:'fixture-quote',items:[{productName:'快车',productCategory:'1',priceText:'20元'},{productName:'出租车',productCategory:'2',priceText:'26元'}]}
      if(name==='taxi_create_order')return {orderId:'fixture-order',statusCode:0}
      if(name==='taxi_cancel_order')return {success:true}
      if(name==='taxi_query_order')return {orderId:'fixture-order',statusCode:engine.snapshot().phase==='terminal'?7:0}
      throw Error('Unexpected fixture call')
    }})
  const quote = async () => {
    engine.beginTurn('Fixture quote')
    await engine.search({keywords:'起点',city:'深圳市'});await engine.search({keywords:'终点',city:'深圳市'})
    await engine.estimate({from_name:'起点',from_lng:'1',from_lat:'2',to_name:'终点',to_lng:'1',to_lat:'2'})
  }
  const {createConversationProjection} = await import(integrationURL('personal-agent/src/conversation-projection.mjs'))
  const conversation = await createConversationProjection({file:path.join(stateDir,'messages.json')})
  const service = new PersonalAgentService({getReplyActions:()=>engine.replyActions(),
    findReplyId:matches=>conversation.findReplyId(matches),record:async()=>{throw Error('No microphone')},transcribe:async()=>'',
    prompt:async text => {assert.equal(text,'Unrelated request');return 'Unrelated response'},
    projectReply:async text => {assert.equal(text,'Unrelated response');return {text}}})
  const stopHistory = service.subscribe(status=>conversation.observe(status))
  const stopTurns = service.subscribe(status=>{if(status.state==='thinking'&&status.ownerTurnId&&!turns.includes(status.ownerTurnId))turns.push(status.ownerTurnId)})
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\odk-actions-${randomUUID()}` : path.join(stateDir,'a.sock')
  const token = randomUUID()
  const server = await listen(endpoint,service,{token,conversation})
  let serverClosed = false
  const client = createPersonalAgentClient({socketPath:endpoint,token})
  const unsubscribe = client.subscribe(status=>win.webContents.send('odk-personal-agent-status',status))
  try {
    await quote();service.setState('idle','沙箱测试，不代表真实车辆或真实行程。请选择车型。','Fixture quote')
    client.start()
    for(let i=0;i<100&&!client.snapshot().textInput;i++)await delay(10)
    replyActionHandler=id=>client.replyActionReceipt(id)
    await delay(180)
    const click = async (label,mode='mouse') => {
      const target = await run(`(() => {const button=[...document.querySelectorAll('.agent-reply-actions button')].find(node=>node.textContent.startsWith(${JSON.stringify(label)}));if(!button)return null;button.scrollIntoView({block:'center'});button.focus({preventScroll:true});const rect=button.getBoundingClientRect();return {id:button.dataset.replyAction,disabled:button.disabled,x:rect.x+rect.width/2,y:rect.y+rect.height/2,height:rect.height,font:getComputedStyle(button).fontSize}})()`)
      assert.ok(target && !target.disabled,label+' is available');assert.ok(target.height>=44,label+' has a touch target')
      if(mode==='keyboard') {win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'})}
      else {win.webContents.sendInputEvent({type:'mouseDown',x:Math.round(target.x),y:Math.round(target.y),button:'left',clickCount:1});win.webContents.sendInputEvent({type:'mouseUp',x:Math.round(target.x),y:Math.round(target.y),button:'left',clickCount:1})}
      for(let i=0;i<150&&(!turns.length||service.status.state==='thinking'||client.snapshot().replyActions?.some(action=>action.id===target.id));i++)await delay(10)
      await service.pending;await delay(100)
      return target
    }
    await run(`(() => {const input=document.querySelector('.agent-composer textarea');input.value='保留我的草稿';input.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    for(const theme of ['instrument','pixel','border-beam','liquid-glass']) {
      await run(`odkTheme.set(${JSON.stringify(theme)})`)
      for(const width of [320,480]) {
        win.setContentSize(width,925);await delay(60)
        assert.equal(await run(`(() => {const group=document.querySelector('.agent-reply-actions');return group.getBoundingClientRect().height>0&&group.scrollWidth<=group.clientWidth+1&&[...group.querySelectorAll('button')].every(node=>node.getBoundingClientRect().height>=44)})()`),true,theme+' '+width+' action layout')
        const corners = await run(`(() => {
          const group=document.querySelector('.agent-reply-actions'),bubble=group.closest('.agent-message-bubble')
          const buttons=[...group.querySelectorAll('button')],outer=bubble.getBoundingClientRect(),style=getComputedStyle(bubble)
          return {outerRadius:parseFloat(style.borderBottomLeftRadius),inset:parseFloat(style.paddingBottom),
            radii:buttons.map(button=>parseFloat(getComputedStyle(button).borderBottomLeftRadius)),
            leading:buttons[0].getBoundingClientRect().left-outer.left,bottom:outer.bottom-buttons.at(-1).getBoundingClientRect().bottom}
        })()`)
        assert.deepEqual(corners.radii,corners.radii.map(()=>Math.max(0,corners.outerRadius-corners.inset)),theme+' '+width+' action corners follow their message bubble')
        assert.equal(corners.leading,corners.inset,theme+' '+width+' action leading inset')
        assert.equal(corners.bottom,corners.inset,theme+' '+width+' action bottom inset')
      }
    }
    win.setContentSize(1280,800);await delay(120)
    await click('选择快车')
    assert.equal(calls.includes('taxi_create_order'),false,'selection only prepares a proposal')
    const confirm = await run(`document.querySelector('.agent-reply-actions button').dataset.replyAction`)
    assert.match(await run(`document.querySelector('.agent-reply-actions').textContent`),/起点.*终点.*20元/s)
    if(process.env.ODK_TEST_SCREENSHOT_DIR)fs.writeFileSync(path.join(process.env.ODK_TEST_SCREENSHOT_DIR,'ride-confirm-buttons.png'),(await capturePaintedPage(win)).toPNG())
    await click('确认叫车','keyboard')
    assert.equal(calls.filter(name=>name==='taxi_create_order').length,1)
    assert.equal((await client.replyActionReceipt(confirm)).accepted,false,'consumed controls cannot be replayed')
    await click('取消订单')
    assert.equal(calls.includes('taxi_cancel_order'),false,'cancellation needs its separate confirmation')
    assert.match(await run(`document.querySelector('.agent-reply-actions').textContent`),/费用尚未确认/)
    await click('确认取消','keyboard')
    assert.equal(calls.filter(name=>name==='taxi_cancel_order').length,1)
    assert.equal(new Set(turns).size,4,'every control created a separate owner turn')
    const orderReceipt = await run(`document.querySelector('.agent-reply-actions').closest('article').querySelector('.agent-message-body').textContent`)
    assert.match(orderReceipt,/fixture-order/)
    assert.equal(service.sendText('Unrelated request'),true);await service.pending;await delay(150)
    const orderButtons = () => run(`Array.from(document.querySelectorAll('.agent-reply-actions button')).filter(node=>node.textContent==='查看订单状态').map(node=>node.closest('article').querySelector('.agent-message-body').textContent)`)
    assert.deepEqual(await orderButtons(),[orderReceipt],'an unrelated reply does not acquire the order button')
    const beforeQuery=calls.length
    await click('查看订单状态')
    assert.deepEqual(calls.slice(beforeQuery),['taxi_query_order'],'query only reads the existing order')
    const [statusReceipt,...otherReceipts]=await orderButtons()
    assert.match(statusReceipt,/^订单状态/)
    assert.equal(statusReceipt.match(/订单已取消/g)?.length,1)
    assert.deepEqual(otherReceipts,[],'the button moves only to the refreshed order receipt')
    assert.equal(await run(`document.querySelector('.agent-composer textarea').value`),'保留我的草稿')
    assert.ok(await run(`Boolean(document.querySelector('.agent-message-body .openui-suggestion'))`),'result uses shared OpenUI')
    await quote();service.setState('idle','新报价','Fixture quote');await delay(150)
    clock+=180000
    const stale=client.snapshot().replyActions[0].id
    assert.equal((await client.replyActionReceipt(stale)).accepted,false,'an expired quote is revalidated on the resident')
    await server.close();serverClosed = true;await delay(80)
    assert.equal(await run(`document.querySelectorAll('.agent-reply-actions button:not(:disabled)').length`),0,'disconnect removes controls')
    console.log('PASS ride buttons: scoped read-only status, separate pointer selection and keyboard confirmation, one create/cancel, stale/replay/disconnect refusal, preserved draft, four themes x two widths')
  } finally {
    unsubscribe();stopTurns();stopHistory();client.stop();await service.close();if (!serverClosed) await server.close();await conversation.close();await engine.close();fs.rmSync(stateDir,{recursive:true,force:true})
  }

  if (nativeGpu) await nativeGpu(win)
  clearTimeout(timer)
  win.destroy()
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
