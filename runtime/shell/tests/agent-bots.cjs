'use strict'
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { installGeometryFixtures } = require('./helpers/live-fixtures')
const { capturePaintedPage } = require('./helpers/native-page-capture')

app.disableHardwareAcceleration()
if (process.platform === 'darwin') app.dock.hide()
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-agent-bots-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
installGeometryFixtures(ipcMain)

let win, nativeScale, revision = 0
const commands = [], bots = new Map(), rooms = new Map()
const taskId = '64a7f377-3169-447c-9b85-547a2454c28f'
const roomId = 'e429c105-61bf-4f3e-93de-3f4f0df19631'
let blockRead, blockList, refuse
function update(live = true, tasks = []) {
  win.webContents.send('odk-personal-agent-status', live
    ? { state: 'idle', agents: { state: 'live', tasks, botRevision: String(++revision).padStart(64, '0') } }
    : { state: 'unavailable' })
}
ipcMain.handle('odk-personal-agent-bot', async (_event, command) => {
  commands.push(command)
  if (refuse && !['list', 'read', 'room_read'].includes(command.action)) return { ok: false, reason: refuse }
  const { action, id, name, role, avatar } = command
  const chat = bots.get(id)
  if (action === 'list') {
    if (blockList) await blockList
    return { ok: true, bots: [...bots.values()].map(({ bot: { role, ...bot }, turns }) => ({ ...bot, latest: turns.at(-1) })),
      rooms: [...rooms.values()].map(({ room, turns }) => ({ ...room, latest: turns.at(-1) })) }
  }
  if (action === 'room_create') {
    rooms.set(roomId, { room: { id: roomId, name, members: command.members, cursor: '4'.repeat(64) }, turns: [] })
    update()
    return { ok: true, id: roomId }
  }
  if (action.startsWith('room_')) {
    const { room, turns } = rooms.get(id)
    if (action === 'room_read') return { ok: true, room, turns, omittedCount: 0 }
    if (action === 'room_send') {
      const turn = (turns.at(-1)?.turn ?? 0) + 1
      for (const member of room.members) {
        if (command.text.startsWith('@reader ') && member !== 'reader') continue
        turns.push({ source: 'room', request: command.text, taskId: id, turn, identity: bots.get(member).bot,
          state: 'running', response: '', verification: 'not_run', updatedAt: new Date().toISOString() })
      }
    }
    if (action === 'room_cancel') {
      for (const entry of turns) if (entry.turn === command.turn && entry.state === 'running') entry.state = 'cancelled'
    }
    room.cursor = String(revision).padStart(64, '0')
    update()
    return { ok: true, taskId: id, turn: turns.at(-1).turn }
  }
  if (action === 'read') {
    const result = structuredClone(chat)
    if (blockRead && id === 'reporter') await blockRead
    return { ok: true, omittedCount: 0, ...result }
  }
  if (action === 'save') {
    bots.set(id, { bot: { id, name, role, avatar, revision: 'a'.repeat(64), cursor: 'b'.repeat(64) }, turns: chat?.turns ?? [] })
    update()
    return { ok: true, id }
  }
  const turn = chat.turns.length + 1
  if (action === 'send') chat.turns.push({ source: 'direct', request: command.text, identity: chat.bot, taskId, turn, response: '', verification: 'needs_review', state: 'running', updatedAt: new Date().toISOString() })
  if (action === 'cancel') chat.turns.at(-1).state = 'cancelled'
  update()
  return { ok: true, taskId, turn }
})
const evaluate = expression => win.webContents.executeJavaScript('(()=>{const $=s=>document.querySelector(s);return (' + expression + ')})()')
async function wait(expression) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail('Bot UI did not reach ' + expression)
}
async function click(selector) {
  const el = '$(' + JSON.stringify(selector) + ')'
  await wait(el + '?.offsetHeight && !' + el + '.disabled')
  await evaluate(el + '.click()')
}
async function fill(selector, text) {
  const el = '$(' + JSON.stringify(selector) + ')'
  await evaluate('(' + el + '.value=' + JSON.stringify(text) + ',' + el + '.dispatchEvent(new Event("input",{bubbles:true})))')
}
const settle = () => evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
const field = '.agent-bot-form textarea'
const reporter = '[data-bot-id="reporter"]'
async function capture(name) {
  const directory = process.env.ODK_BOT_CAPTURE
  if (!directory) return
  await settle()
  const rect = await evaluate(`(() => {
    const box = $('.agent-panel').getBoundingClientRect()
    return {x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.floor(box.width), height: Math.floor(box.height)}
  })()`)
  const image = await capturePaintedPage(win, rect)
  fs.writeFileSync(path.join(directory, name + '.png'), image.toPNG())
}
async function geometry(theme, width, height, zoom) {
  win.setContentSize(width, height)
  win.webContents.setZoomFactor(zoom)
  // Chromium can apply size and zoom in different frames. Two cases have the same CSS width.
  await wait(`innerWidth === ${width / zoom} && innerHeight === ${height / zoom} && Math.abs(devicePixelRatio - ${nativeScale * zoom}) < 0.01`)
  await evaluate(`odkTheme.set(${JSON.stringify(theme)})`)
  await evaluate('document.fonts.ready')
  await settle()
  const result = await evaluate(`(() => {
    const box = $('.agent-bots')
    const elements = [...box.querySelectorAll('button, input, textarea, .agent-bot-log, .agent-bots-list, .agent-bot-profile')].filter(el => el.offsetHeight)
    const buttons = elements.filter(el => el.matches('button, input, textarea')).map(el => el.closest('.agent-room-member') ?? el)
    const list = $('.agent-bot-log'), composer = $('.agent-bot-form')
    return { theme: document.documentElement.dataset.theme, zoom: window.innerWidth, right: box.getBoundingClientRect().right,
      minTarget: Math.min(...buttons.map(el=>Math.min(el.offsetHeight,el.offsetWidth))),
      overflow: elements.filter(el=>el.scrollWidth > el.clientWidth+1 && !el.matches('input,textarea')).map(el => el.className),
      fit: box.scrollWidth <= box.clientWidth + 1 && box.scrollHeight <= box.clientHeight + 1,
      separate: !list.offsetHeight || list.getBoundingClientRect().bottom < composer.getBoundingClientRect().top,
      current: getComputedStyle($('.agent-header-overlay')).visibility,
      known: !document.querySelector('.agent-bots script, .agent-bots img'),
      type: parseFloat(getComputedStyle($('.agent-bot-label')).fontSize),
      avatar: $('.agent-bot-icons svg').getAttribute('fill') }
  })()`)
  assert(result.theme === theme && result.right <= result.zoom + 1 && result.minTarget >= 44 && !result.overflow.length
    && result.fit && result.separate && result.current === 'hidden' && result.known && result.type >= 14
    && (theme !== 'pixel' || result.avatar === 'currentColor'), JSON.stringify({ theme, width, height, zoom, result }))
}
function finish(code) {
  clearTimeout(timer)
  win?.destroy()
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
  app.exit(code)
}
const timer = setTimeout(() => finish(1), 60000)
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1280, height: 800, show: false, useContentSize: true, webPreferences: {
    preload: path.join(__dirname, '../src/preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false,
  } })
  await win.loadFile(path.join(__dirname, '../src/renderer/index.html'))
  await wait("$('.agent-conversation')")
  await evaluate('document.fonts.ready')
  nativeScale = await evaluate('devicePixelRatio')
  assert.equal(await evaluate("!!$('.agent-bots-open')?.offsetHeight"), false)
  await click('.agent-keys')
  await fill('.agent-composer textarea', 'Parent draft')
  update()
  await click('.agent-bots-open')
  await wait("$('.agent-bots-list')?.textContent.includes('No bots')")
  assert.ok(await evaluate("$('.agent-room-new').offsetHeight && $('.agent-room-new').disabled"))
  await click('.agent-bots-new')
  await fill('.agent-bot-profile [name=id]', 'reporter')
  await fill('.agent-bot-profile [name=name]', 'Reporter')
  await fill('.agent-bot-profile [name=role]', 'Summarize reports.')
  await evaluate("$('.agent-bot-profile [value=book]').click()")
  await click('.agent-bot-profile button[type=submit]')
  await wait("$('.agent-bot-form textarea')?.offsetHeight")
  assert.deepEqual(commands.find(c => c.action === 'save'), { action: 'save', id: 'reporter', name: 'Reporter', role: 'Summarize reports.', avatar: 'book' })
  await fill(field, 'Summarize this week.')
  await evaluate("$('.agent-bot-form textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))")
  await wait("$('.agent-bot-log').textContent.includes('Running')")
  assert.deepEqual(commands.find(c => c.action === 'send'), { action: 'send', id: 'reporter', revision: 'a'.repeat(64), cursor: 'b'.repeat(64), text: 'Summarize this week.' })
  bots.get('reporter').turns[0].preview = 'Draft report <img src=x>'
  update()
  await wait("$('.agent-bot-preview')?.textContent.includes('Draft report') && !$('.agent-bot-preview img')")
  assert.match(await evaluate("$('.agent-bot-log .agent-bot-meta').textContent"), /Draft/)
  await click('.agent-bot-stop')
  await wait("$('.agent-bot-log').textContent.includes('Cancelled')")
  assert.equal(await evaluate("$('.agent-bot-preview')"), null)
  assert.deepEqual(commands.find(c => c.action === 'cancel'), { action: 'cancel', id: 'reporter', taskId, turn: 1 })
  await click('.agent-bot-edit')
  await fill('.agent-bot-profile [name=name]', 'Editor')
  refuse = 'stale'
  await click('.agent-bot-profile button[type=submit]')
  await wait("$('.agent-bot-profile [name=name]').value === 'Editor' && $('.agent-bots-notice').offsetHeight")
  assert.equal(commands.findLast(c => c.action === 'save').expectedRevision, 'a'.repeat(64))
  refuse = null
  await click('.agent-bots-back')
  await wait("$('.agent-bot-form textarea')?.offsetHeight")
  await fill(field, 'Second draft')
  update(false)
  await wait("$('.agent-bot-form button[type=submit]').disabled")
  update()
  await wait("!$('.agent-bot-form button[type=submit]').disabled")
  assert.equal(await evaluate("$('.agent-bot-form textarea').value"), 'Second draft')
  await click('.agent-bot-form button[type=submit]')
  await wait("$('.agent-bot-log').textContent.includes('Running')")
  await fill(field, 'Can you check the examples too?')
  bots.set('reader', { bot: { id: 'reader', name: 'Reader 中文', role: 'Read.', avatar: 'compass', cursor: 'c'.repeat(64), revision: 'e'.repeat(64) }, turns: [] })
  await click('.agent-bots-back')
  await click('[data-bot-id="reader"]')
  await wait("$('.agent-bot-form textarea')?.offsetHeight")
  assert.equal(await evaluate("$('.agent-bot-form textarea').value"), '')
  const current = bots.get('reporter')
  current.bot.cursor = 'd'.repeat(64)
  Object.assign(current.turns.at(-1), { state: 'finished', verification: 'passed', response: '**Report** ready. <img src=x>' })
  update()
  await click('.agent-bots-back')
  await wait("$('.agent-bots-list').textContent.includes('New')")
  await click(reporter)
  await wait("$('.agent-bot-log strong')?.textContent === 'Report'")
  assert.equal(await evaluate("$('.agent-bot-form textarea').value"), 'Can you check the examples too?')
  assert.equal(await evaluate("$('.agent-bot-log img') === null"), true)
  assert.equal(await evaluate("$('.agent-bot-log').textContent.includes('Verified')"), true)
  assert.equal(commands.filter(c => c.action === 'send').length, 2)
  await evaluate("$('.agent-bot-form textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await click('.agent-bots-close')
  assert.equal(await evaluate("$('.agent-composer textarea').value"), 'Parent draft')
  assert.equal(await evaluate("document.activeElement === $('.agent-bots-open')"), true)
  update(true, [{ taskId, state: 'running', identity: current.bot }])
  await click('.agent-child-open')
  await wait("$('.agent-bot-log strong')?.textContent === 'Report'")
  await click('.agent-bots-back')
  update()
  let release
  blockRead = new Promise(resolve => { release = resolve })
  await click(reporter)
  await wait("$('.agent-bots-notice').textContent.includes('Loading')")
  await click('.agent-bots-back')
  await click('[data-bot-id="reader"]')
  await wait("$('.agent-bot-form textarea')?.offsetHeight")
  release()
  blockRead = undefined
  await settle()
  assert.equal(await evaluate("$('.agent-bot-log').textContent.includes('Report')"), false)
  bots.get('reader').bot.unavailable = true
  update()
  await wait("$('.agent-bots-notice').textContent.includes('History unavailable')")
  assert.equal(await evaluate("$('.agent-bot-log').textContent.includes('No messages')"), false)
  await fill(field, 'Check the paper.')
  assert.equal(await evaluate("$('.agent-bot-form button[type=submit]').disabled"), true)
  delete bots.get('reader').bot.unavailable
  update()
  refuse = 'capacity'
  await click('.agent-bot-form button[type=submit]')
  await wait("$('.agent-bots-notice').textContent.includes('four tasks')")
  refuse = 'unknown'
  await click('.agent-bot-form button[type=submit]')
  await wait("$('.agent-bots-notice').textContent.includes('unconfirmed')")
  assert.equal(await evaluate("$('.agent-bot-form textarea').value"), 'Check the paper.')
  refuse = null
  await click('.agent-bots-back')
  await settle()
  blockList = new Promise(resolve => { release = resolve })
  const listCount = () => commands.filter(c => c.action === 'list').length
  const initial = listCount()
  for (let index = 0; index < 12; index++) update()
  await settle()
  assert.equal(listCount() - initial, 1)
  release()
  blockList = undefined
  await settle()
  assert.equal(listCount() - initial, 2)
  current.turns = [{ taskId, turn: 1, source: 'delegated', identity: current.bot, request: 'Check the release notes.',
    response: 'The notes cover the new **calendar** view. I found two missing links.', state: 'finished', verification: 'needs_review' },
    { taskId, turn: 2, source: 'direct', identity: current.bot, request: 'Which links?', response: 'The setup guide and the keyboard shortcuts.',
      state: 'finished', verification: 'passed' }]
  current.bot.cursor = 'f'.repeat(64)
  update()
  await wait("$('.agent-bots-list').textContent.includes('New')")
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    for (const [width, height, zoom] of [[1280, 800, 1], [320, 480, 1], [640, 960, 2]]) {
      const name = theme + '-' + width + 'x' + height
      current.bot.name = width === 1280 ? 'Reporter' : '<script>Literal</script>' + '非常长的名字'.repeat(4)
      update()
      await wait("$('.agent-bots-list .agent-child-name')?.textContent === " + JSON.stringify(current.bot.name))
      await geometry(theme, width, height, zoom)
      if (zoom === 1) await capture(name + '-list')
      await click(reporter)
      await wait("$('.agent-bot-log').textContent.includes('From Personal Agent') && $('.agent-bot-log').textContent.includes('Needs review')")
      await geometry(theme, width, height, zoom)
      if (zoom === 1) await capture(name + '-chat')
      await click('.agent-bot-edit')
      await geometry(theme, width, height, zoom)
      if (zoom === 1) await capture(name + '-edit')
      await click('.agent-bots-back')
      await click('.agent-bots-back')
    }
  }
  // At the history limit a new turn evicts an old one. Keep the visible turn in place.
  const example = current.turns.at(-1)
  const pair = turn => ({ ...example, turn, request: 'Question ' + turn, response: 'Answer ' + turn })
  current.turns = Array.from({ length: 32 }, (_, i) => pair(i + 1))
  current.bot.cursor = '7'.repeat(64)
  update()
  await click(reporter)
  await wait("$('.agent-bot-log').textContent.includes('Answer 32')")
  await settle()
  const log = "$('.agent-bot-log')"
  assert.ok(await evaluate(log + '.scrollHeight - ' + log + '.scrollTop - ' + log + '.clientHeight <= 1'), 'Open at the latest result')
  const anchor = "[...$('.agent-bot-log').querySelectorAll('.agent-message-user')].find(el => el.textContent === 'Question 16')"
  await evaluate(log + '.scrollTop += ' + anchor + '.getBoundingClientRect().top - ' + log + '.getBoundingClientRect().top')
  const position = await evaluate(anchor + '.getBoundingClientRect().top')
  current.turns = [...current.turns.slice(1), pair(33)]
  current.omittedCount = 1
  current.bot.cursor = '8'.repeat(64)
  update()
  await wait("$('.agent-bot-log').textContent.includes('Answer 33')")
  await settle()
  assert.ok(Math.abs(await evaluate(anchor + '.getBoundingClientRect().top') - position) <= 1, 'Keep the visible turn in place')
  assert.equal(commands.filter(c => c.action === 'send').length, 4)
  await click('.agent-bots-back')
  current.bot.name = 'Reporter'
  update()
  await click('.agent-room-new')
  await fill('.agent-room-profile [name=name]', 'Release notes')
  await click('.agent-room-profile [name=members][value=reader]')
  assert.equal(await evaluate("$('.agent-room-profile button[type=submit]').disabled"), true)
  await click('.agent-room-profile [name=members][value=reporter]')
  await click('.agent-room-profile button[type=submit]')
  await wait("$('.agent-bot-title').textContent.includes('Discussion only')")
  assert.deepEqual(commands.find(c => c.action === 'room_create'), { action: 'room_create', name: 'Release notes', members: ['reporter', 'reader'] })
  const send = '.agent-bot-form button[type=submit]'
  await fill(field, 'What is missing from the release notes?')
  await click(send)
  await wait("$('.agent-bot-log').querySelectorAll('article.agent-message-assistant').length === 2")
  assert.deepEqual(commands.find(c => c.action === 'room_send'), { action: 'room_send', id: roomId, cursor: '4'.repeat(64), text: 'What is missing from the release notes?' })
  assert.equal(await evaluate("$('.agent-bot-log').querySelectorAll('.agent-message-user').length"), 1)
  const { room, turns } = rooms.get(roomId)
  Object.assign(turns[0], { preview: 'Looking at the examples…' })
  Object.assign(turns[1], { state: 'finished', response: 'Add links to the **setup guide** and keyboard shortcuts.' })
  room.cursor = '5'.repeat(64)
  update()
  await wait("$('.agent-bot-preview')?.textContent.includes('examples') && $('.agent-bot-log strong')?.textContent === 'setup guide'")
  assert.match(await evaluate("$('.agent-bot-log').textContent"), /Reporter.*Draft.*Reader 中文/s)
  await evaluate("window.retainedAnswer = $('.agent-bot-log strong')")
  turns[0].preview = 'Have a look at the examples section.'
  update()
  await wait("$('.agent-bot-preview')?.textContent.includes('section')")
  assert.equal(await evaluate("window.retainedAnswer === $('.agent-bot-log strong')"), true)
  await click('.agent-bot-stop')
  await wait("$('.agent-bot-log').textContent.includes('Cancelled') && !$('.agent-bot-preview')")
  assert.deepEqual(commands.find(c => c.action === 'room_cancel'), { action: 'room_cancel', id: roomId, taskId: roomId, turn: 1 })
  await click('.agent-room-mentions [data-mention=reader]')
  assert.equal(await evaluate("$('.agent-bot-form textarea').value"), '@reader ')
  await fill(field, '@reader What should go in the guide?')
  await click(send)
  await wait("$('.agent-bot-log').querySelectorAll('article.agent-message-assistant').length === 3")
  assert.equal(commands.findLast(c => c.action === 'room_send').text, '@reader What should go in the guide?')
  turns.at(-1).preview = 'Checking the guide.'
  update()
  await wait("$('.agent-bot-preview')?.textContent.includes('Checking')")
  Object.assign(turns.at(-1), { state: 'finished', response: 'Include a short example and a link to the full reference.' })
  room.cursor = '6'.repeat(64)
  update()
  await wait("$('.agent-bot-log').textContent.includes('full reference') && !$('.agent-bot-preview')")
  await click('.agent-room-mentions [data-mention=all]')
  assert.equal(await evaluate("$('.agent-bot-form textarea').value"), '@all ')
  await fill(field, '@missing A question')
  refuse = 'invalid'
  await click(send)
  await wait("$('.agent-bots-notice').textContent.includes('member')")
  assert.equal(await evaluate("$('.agent-bot-form textarea').value"), '@missing A question')
  refuse = null
  await fill(field, 'Room draft')
  // Even a saved bot whose ID matches a room UUID has its own direct draft.
  bots.set(roomId, { bot: { ...current.bot, id: roomId, name: 'Other bot' }, turns: [] })
  update()
  await click('.agent-bots-back')
  await click('[data-bot-id="' + roomId + '"]')
  await wait("$('.agent-bot-form textarea').offsetHeight")
  assert.equal(await evaluate("$('.agent-bot-form textarea').value"), '')
  await fill(field, 'Different draft')
  await click('.agent-bots-back')
  const roomSelector = '[data-room-id="' + roomId + '"]'
  room.unavailable = true
  update()
  await wait("$('.agent-room-list button')?.disabled && $('.agent-room-list').textContent.includes('History unavailable')")
  assert.equal(await evaluate("$('.agent-bot-contacts button').disabled"), false)
  delete room.unavailable
  update()
  await wait("$('.agent-room-list button')?.disabled === false")
  await click(roomSelector)
  await wait("$('.agent-bot-form textarea').value === 'Room draft'")
  assert.equal(commands.filter(c => c.action === 'room_send').length, 3)
  bots.delete(roomId)
  await fill(field, '')
  await click('.agent-bots-back')
  Object.assign(turns[0], { state: 'finished', response: 'Show how to run the first example.' })
  Object.assign(turns[2], { state: 'running', preview: 'Start with a short example…', response: '' })
  room.cursor = '7'.repeat(64)
  update()
  for (const theme of ['instrument', 'pixel', 'border-beam', 'liquid-glass']) {
    for (const [width, height, zoom] of [[1280, 800, 1], [320, 480, 1], [640, 960, 2]]) {
      const name = theme + '-' + width + 'x' + height
      await geometry(theme, width, height, zoom)
      if (zoom === 1) await capture(name + '-rooms')
      await click('.agent-room-new')
      await fill('.agent-room-profile [name=name]', 'Design review')
      await click('.agent-room-profile [name=members][value=reader]')
      await click('.agent-room-profile [name=members][value=reporter]')
      await geometry(theme, width, height, zoom)
      if (zoom === 1) await capture(name + '-create')
      await click('.agent-bots-back')
      await click(roomSelector)
      await wait("$('.agent-bot-preview')?.textContent.includes('Start with')")
      await geometry(theme, width, height, zoom)
      assert.ok(await evaluate("[...$('.agent-bot-title').children].every(el => el.scrollWidth <= el.clientWidth + 1)"), 'Room title and discussion-only label fit')
      if (zoom === 1) await capture(name + '-discussion')
      await click('.agent-bots-back')
    }
  }
  for (const id of ['first', 'second', 'third']) bots.set(id, { bot: { ...current.bot, id, name: id }, turns: [] })
  update()
  await wait("$('.agent-bots-list').querySelectorAll('[data-bot-id]').length === 5")
  await click('.agent-room-new')
  for (const id of ['reader', 'reporter', 'first', 'second']) await click('.agent-room-profile [name=members][value=' + id + ']')
  assert.equal(await evaluate("$('.agent-room-profile [value=third]').disabled"), true)
  await click('.agent-room-profile [value=first]')
  assert.equal(await evaluate("$('.agent-room-profile [value=third]').disabled"), false)
  console.log('Bot profiles, direct and delegated turns, rooms, mentions, previews, cancellation, delayed reads, drafts, reconnect and four themes passed.')
  finish(0)
}).catch(error => { console.error(error); finish(1) })
