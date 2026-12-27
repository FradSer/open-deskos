;(function (root) {
  'use strict'

  const working = turn => ['starting', 'running', 'cancelling'].includes(turn?.state)
  // A valid bot ID can also be a UUID. Keep the two conversations separate.
  const keyFor = entry => entry.members ? 'room:' + entry.id : entry.id
  const isRoom = key => key?.startsWith('room:')
  const activeTurn = detail => detail?.turns.find(working)
  function summary(turn) {
    if (!turn) return 'No messages yet.'
    if (turn.state === 'finished') return {
      passed: 'Verified', needs_review: 'Finished · Needs review', not_run: 'Finished · Not verified',
    }[turn.verification] || 'Finished · Not verified'
    return { starting: 'Starting', running: 'Running', cancelling: 'Cancelling', failed: 'Failed',
      cancelled: 'Cancelled', interrupted: 'Interrupted' }[turn.state] || 'Status unavailable'
  }
  const failures = {
    stale: 'The conversation changed. Check the latest state before trying again.',
    busy: 'Another task is running. Wait for it to finish.',
    capacity: 'The bot list is full.',
    invalid: 'Check the fields and try again.',
    unavailable: 'Connection unavailable. Your draft is kept.',
    unknown: 'Delivery is unconfirmed. Check the conversation before resending.',
  }
  function node(tag, style, text) {
    const item = document.createElement(tag)
    item.className = style
    if (text !== undefined) item.textContent = text
    return item
  }

  function mount(panel, avatars) {
    const api = root.odkPersonalAgent
    if (typeof api?.botCommand !== 'function') return
    const open = node('button', 'agent-bots-open', 'Bots')
    open.type = 'button'
    open.hidden = true
    panel.querySelector('.agent-head').append(open)
    const parent = [...panel.children]
    const page = node('section', 'agent-bots')
    page.setAttribute('aria-label', 'Bots')
    page.hidden = true
    page.innerHTML = `
      <header class="agent-bots-header">
        <button type="button" class="agent-bots-back">Back</button>
        <button type="button" class="agent-bots-close">Close</button>
        <div class="agent-bot-title"><h2 tabindex="-1"></h2><span></span></div>
        <button type="button" class="agent-bots-new">New bot</button>
        <button type="button" class="agent-bot-edit">Edit</button>
      </header>
      <div class="agent-bots-list">
        <div class="agent-rooms" hidden>
          <div class="agent-room-heading"><h3>Rooms</h3><button type="button" class="agent-room-new">New room</button></div>
          <div class="agent-room-list"></div>
          <h3>Direct messages</h3>
        </div>
        <div class="agent-bot-contacts"></div>
      </div>
      <form class="agent-bot-profile" autocomplete="off">
        <label>Name<input name="name" maxlength="120" required></label>
        <label>Bot ID<input name="id" maxlength="64" pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*" spellcheck="false" required aria-describedby="agent-bot-id-help">
          <span id="agent-bot-id-help">Start with a letter. Use a–z, 0–9 and single hyphens.</span></label>
        <fieldset><legend>Avatar</legend><div class="agent-bot-icons"></div></fieldset>
        <label>Role<textarea name="role" maxlength="3000" rows="3" required></textarea></label>
        <button type="submit">Save</button>
      </form>
      <form class="agent-bot-profile agent-room-profile" autocomplete="off">
        <label>Room name<input name="name" maxlength="120" required></label>
        <fieldset><legend>Choose 2–4 bots</legend><div class="agent-room-members"></div></fieldset>
        <span class="agent-bot-meta">Rooms are for discussion only. Bots cannot take actions here.</span>
        <button type="submit">Create room</button>
      </form>
      <div class="agent-bot-log" tabindex="0" role="log" aria-live="polite"></div>
      <div class="agent-bots-notice" role="status" hidden><span></span><button type="button">Check status</button></div>
      <div class="agent-room-mentions" role="group" aria-label="Mention a room member" hidden></div>
      <form class="agent-bot-form agent-composer" data-mode="keyboard">
        <textarea rows="1" placeholder="Message…" maxlength="3000" autocomplete="off"></textarea>
        <button type="button" class="agent-bot-stop">Stop</button>
      </form>`
    const $ = selector => page.querySelector(selector)
    const back = $('.agent-bots-back'), close = $('.agent-bots-close'), add = $('.agent-bots-new'), edit = $('.agent-bot-edit')
    const title = $('.agent-bot-title').firstElementChild, subtitle = $('.agent-bot-title span'), notice = $('.agent-bots-notice')
    const list = $('.agent-bots-list'), log = $('.agent-bot-log'), form = $('.agent-bot-form'), profile = $('.agent-bot-profile')
    const roomProfile = $('.agent-room-profile'), newRoom = $('.agent-room-new'), mentions = $('.agent-room-mentions')
    const field = form.querySelector('textarea'), stop = $('.agent-bot-stop')
    const send = panel.querySelector('.agent-send').cloneNode(true)
    form.append(send)
    for (const [key, icon] of Object.entries(avatars)) {
      const label = document.createElement('label')
      label.innerHTML = '<input type="radio" name="avatar"><span>' + icon + '</span>'
      label.firstChild.value = key
      label.firstChild.setAttribute('aria-label', key)
      $('.agent-bot-icons').append(label)
    }
    panel.append(page)

    // Only an acknowledgement for this exact edit clears its draft.
    const drafts = new Map(), pending = new Set(), errors = new Map(), unread = new Set()
    let roster, rooms, selected, detail, mode, revision, destroyed = false
    let view = 0, loading = false, saving = false
    async function command(value) {
      try { return await api.botCommand(value) }
      catch { return { ok: false, reason: 'unknown' } }
    }
    // One read in flight per view. A burst of updates requests one fresh snapshot.
    // Navigation can abandon a slow read without blocking a different conversation.
    function reader(query, render) {
      let current
      return {
        cancel() { current = undefined },
        async refresh() {
          if (!revision || destroyed) return
          if (current) { current.changed = true; return }
          const request = current = {}
          let result
          do {
            request.changed = false
            result = await command(query())
            if (destroyed || current !== request) return
            if (!request.changed || result?.ok) render(result)
          } while (request.changed)
          current = undefined
        },
      }
    }
    function feedback(message = '', retry = false) {
      notice.hidden = !message
      notice.firstChild.textContent = message
      notice.lastChild.hidden = !retry
    }
    function controls() {
      const task = activeTurn(detail)
      const disabled = !revision || !detail || detail.bot?.unavailable || pending.has(selected) || loading
      stop.hidden = !working(task)
      stop.disabled = disabled || task?.state === 'cancelling'
      send.hidden = !stop.hidden
      send.disabled = disabled || !field.value.trim() || working(task)
      edit.disabled = disabled
      add.disabled = !revision || saving
      profile.querySelector('button').disabled = !revision || saving
      profile.inert = saving
      newRoom.disabled = !revision || saving || !rooms || roster.length < 2
      roomProfile.inert = saving
      if (mode === 'room') {
        const count = roomProfile.querySelectorAll(':checked').length
        roomProfile.querySelector('button').disabled = !revision || saving || count < 2 || count > 4
        for (const input of roomProfile.querySelectorAll('[name=members]')) input.disabled = count >= 4 && !input.checked
      }
    }
    function updateBadge() {
      open.toggleAttribute('data-unread', !!unread.size)
      open.setAttribute('aria-label', unread.size ? 'Bots · New result' : 'Bots')
      back.toggleAttribute('data-unread', !!unread.size)
    }
    function avatar(bot) {
      const icon = node('span', 'agent-child-avatar')
      icon.innerHTML = Object.hasOwn(avatars, bot?.avatar) ? avatars[bot.avatar] : avatars.agent
      return icon
    }
    function contactLabel(entry) {
      const label = node('span', 'agent-bot-label')
      const caption = entry.members ? entry.members.length + ' bots' : '@' + entry.id
      label.append(node('span', 'agent-child-name', entry.name), node('span', '', caption))
      return label
    }
    function showList() {
      if (!roster) return
      const focused = document.activeElement?.dataset.key
      const direct = $('.agent-bot-contacts'), group = $('.agent-room-list')
      direct.replaceChildren()
      group.replaceChildren()
      $('.agent-rooms').hidden = !rooms
      if (!roster.length) direct.append(node('p', 'agent-bot-empty', 'No bots yet. Each bot has its own conversation.'))
      if (!rooms?.length) group.append(node('p', 'agent-bot-meta', roster.length < 2
        ? 'Create at least two bots to start a room.' : 'Invite bots to discuss a question together.'))
      for (const entry of [...(rooms ?? []), ...roster]) {
        const key = keyFor(entry)
        const button = node('button', 'agent-bot-row')
        button.type = 'button'
        button.dataset.key = key
        button.disabled = !!entry.unavailable
        if (entry.members) {
          button.dataset.roomId = entry.id
          const stack = node('span', 'agent-room-stack')
          for (const id of entry.members.slice(0, 2)) stack.append(avatar(roster.find(bot => bot.id === id)))
          button.append(stack)
        } else {
          button.dataset.botId = entry.id
          button.append(avatar(entry))
        }
        const state = node('span', 'agent-bot-result', entry.unavailable ? 'History unavailable' : summary(entry.latest))
        if (unread.has(key)) state.prepend(node('span', 'agent-bot-new', 'New'))
        button.append(contactLabel(entry), state)
        button.addEventListener('click', () => { if (revision) navigate('chat', key) })
        const destination = entry.members ? group : direct
        destination.append(button)
        if (focused === key) button.focus({ preventScroll: true })
      }
      root.odkIcons.apply(list)
      controls()
    }
    function chooseMembers() {
      const members = $('.agent-room-members')
      members.replaceChildren()
      for (const bot of roster) {
        const label = node('label', 'agent-room-member')
        const check = node('input', '')
        check.type = 'checkbox'
        check.name = 'members'
        check.value = bot.id
        label.append(avatar(bot), contactLabel(bot), check)
        members.append(label)
      }
      root.odkIcons.apply(members)
    }
    function showMentions(room) {
      mentions.replaceChildren()
      for (const id of new Set(['all', ...room.members])) {
        const name = '@' + id
        const button = node('button', '', name)
        button.type = 'button'
        button.dataset.mention = id
        button.title = name
        button.addEventListener('click', () => {
          const start = field.selectionStart, end = field.selectionEnd
          const prefix = start && !/\s/.test(field.value[start - 1]) ? ' ' : ''
          if (field.value.length - (end - start) + prefix.length + name.length + 1 > field.maxLength) {
            errors.set(selected, 'Shorten your message before adding a mention.')
            feedback(errors.get(selected))
            return
          }
          field.setRangeText(prefix + name + ' ', start, end, 'end')
          field.dispatchEvent(new Event('input', { bubbles: true }))
          field.focus({ preventScroll: true })
        })
        mentions.append(button)
      }
      mentions.hidden = false
    }
    function answerFor(turn, entry) {
      const answer = node('article', 'agent-message agent-message-assistant')
      const author = turn.identity
      answer.setAttribute('aria-label', entry.members ? author.name + ' @' + author.id : author.name)
      const draft = turn.state === 'running' && turn.source !== 'delegated' && turn.preview
      const status = draft ? 'Draft' : summary(turn)
      if (entry.members) {
        const byline = node('div', 'agent-room-author')
        byline.title = '@' + author.id
        const duplicate = roster?.some(bot => bot.id !== author.id && entry.members.includes(bot.id) && bot.name === author.name)
        byline.append(avatar(author), node('span', 'agent-child-name', duplicate ? author.name + ' @' + author.id : author.name), node('span', 'agent-bot-meta', status))
        answer.append(byline)
        root.odkIcons.apply(byline)
      }
      if (turn.response || draft) {
        const bubble = node('div', 'agent-message-bubble'), body = node('div', 'agent-message-body')
        if (draft) {
          body.classList.add('agent-bot-preview')
          body.textContent = draft
        } else root.odkPersonalAgentReply.render(body, turn.response)
        bubble.append(body)
        answer.append(bubble)
      }
      if (!entry.members) {
        const name = author.name === entry.name ? '' : author.name + ' · '
        answer.append(node('div', 'agent-bot-meta', name + status))
      }
      return answer
    }
    // Keep unchanged articles mounted while a member streams. This preserves links,
    // selections, and the scroll anchor even if the resident trims an earlier round.
    let articles = new Map()
    function showChat(next) {
      const follow = !detail || log.scrollHeight - log.clientHeight - log.scrollTop < 40
      const top = log.getBoundingClientRect().top
      const anchor = !follow && [...log.querySelectorAll('[data-turn]')].find(el => el.getBoundingClientRect().bottom > top)
      const offset = anchor && anchor.getBoundingClientRect().top - top
      const { room, turns, omittedCount } = next, entry = room ?? next.bot
      detail = next
      if (entry.unavailable) feedback('History unavailable.', true)
      else feedback(errors.get(selected))
      form.hidden = false
      title.textContent = entry.name
      title.title = entry.name
      subtitle.textContent = room ? 'Discussion only' : '@' + entry.id
      if (room && mentions.hidden) showMentions(room)
      field.setAttribute('aria-label', 'Message ' + entry.name)
      log.setAttribute('aria-label', 'Conversation with ' + entry.name)

      const rows = new Map()
      function row(key, content, build) {
        const signature = JSON.stringify(content)
        let item = articles.get(key)
        if (item?.signature !== signature) {
          item = { signature, element: build() }
          item.element.dataset.turn = key
        }
        rows.set(key, item)
      }
      if (omittedCount) row('earlier', omittedCount, () => node('p', 'agent-bot-meta', omittedCount + (omittedCount === 1 ? ' earlier turn omitted' : ' earlier turns omitted')))
      if (!turns.length && !entry.unavailable) row('empty', null, () => node('p', 'agent-bot-empty', room ? 'Ask everyone or mention a bot.' : 'No messages yet.'))
      for (const turn of turns) {
        const key = turn.taskId + '/' + turn.turn
        if (!rows.has(key)) row(key, [turn.source, turn.request], () => {
          const request = node('article', 'agent-message agent-message-user')
          if (turn.source === 'delegated') request.append(node('div', 'agent-bot-meta', 'From Personal Agent'))
          request.append(node('div', 'agent-message-body', turn.request))
          return request
        })
        row(key + '/' + turn.identity.id, [entry.name, turn], () => answerFor(turn, entry))
      }
      for (const [key, item] of articles) if (rows.get(key) !== item) item.element.remove()
      let index = 0
      for (const { element } of rows.values()) {
        if (log.children[index] !== element) log.insertBefore(element, log.children[index] ?? null)
        index++
      }
      articles = rows
      if (follow) log.scrollTop = log.scrollHeight
      else if (anchor) {
        const retained = rows.get(anchor.dataset.turn)?.element
        if (retained) log.scrollTop += retained.getBoundingClientRect().top - log.getBoundingClientRect().top - offset
      }
      unread.delete(selected)
      updateBadge()
    }
    const chat = reader(() => isRoom(selected)
      ? { action: 'room_read', id: selected.slice(5) }
      : { action: 'read', id: selected }, result => {
      loading = false
      const entry = result?.room ?? result?.bot
      if (result?.ok && entry && keyFor(entry) === selected && Array.isArray(result.turns)) {
        showChat(result)
      } else {
        detail = undefined
        feedback('Conversation unavailable.', true)
      }
      controls()
    })
    function readChat(background = false) {
      loading = !background
      controls()
      void chat.refresh()
    }
    const contacts = reader(() => ({ action: 'list' }), result => {
      if (!result?.ok || !Array.isArray(result.bots)) {
        if (mode === 'list') feedback('Bot list unavailable.', true)
        if (mode === 'chat') readChat()
        return
      }
      const before = new Map([...(roster ?? []), ...(rooms ?? [])].map(entry => [keyFor(entry), entry]))
      roster = result.bots
      rooms = result.rooms
      const entries = [...roster, ...(rooms ?? [])]
      const showing = detail?.room ?? detail?.bot
      for (const entry of entries) {
        const key = keyFor(entry), prior = before.get(key)
        const seen = key === selected && entry.cursor === showing?.cursor
        if (!seen && prior && entry.latest && !working(entry.latest) && prior.cursor !== entry.cursor) unread.add(key)
      }
      updateBadge()
      if (mode === 'list') {
        showList()
        feedback()
      } else if (mode === 'chat') {
        const entry = entries.find(item => keyFor(item) === selected)
        // Draft text can advance without changing the committed cursor.
        if (!showing || !entry || activeTurn(detail) || entry.cursor !== showing.cursor || entry.revision !== showing.revision
          || !!entry.unavailable !== !!showing.unavailable) readChat(!!activeTurn(detail))
      }
    })
    function navigate(next, id) {
      view++
      chat.cancel()
      const previous = selected
      selected = id
      mode = next
      loading = false
      feedback()
      page.hidden = !mode
      for (const sibling of parent) sibling.inert = !!mode
      profile.hidden = mode !== 'profile'
      roomProfile.hidden = mode !== 'room'
      list.hidden = mode !== 'list'
      log.hidden = mode !== 'chat'
      edit.hidden = log.hidden || isRoom(id)
      back.hidden = mode === 'list'
      close.hidden = add.hidden = mode !== 'list'
      form.hidden = mentions.hidden = true
      log.replaceChildren()
      articles.clear()
      profile.reset()
      roomProfile.reset()
      field.value = ''
      subtitle.textContent = ''
      title.removeAttribute('title')
      if (mode === 'room') {
        title.textContent = 'New room'
        chooseMembers()
        roomProfile.scrollTop = 0
        roomProfile.elements.name.focus({ preventScroll: true })
      } else if (mode === 'profile') {
        const bot = id ? detail.bot : null
        title.textContent = bot ? 'Edit bot' : 'New bot'
        const fields = profile.elements
        fields.id.disabled = !!bot
        fields.id.value = bot?.id ?? ''
        fields.name.value = bot?.name ?? ''
        fields.role.value = bot?.role ?? ''
        fields.avatar.value = bot?.avatar ?? 'agent'
        profile.scrollTop = 0
        fields.name.focus({ preventScroll: true })
      } else {
        detail = undefined
        if (!mode) { open.focus({ preventScroll: true }); return }
        title.textContent = mode === 'list' ? 'Bots' : isRoom(id) ? 'Room' : '@' + id
        title.focus({ preventScroll: true })
        if (mode === 'list') {
          showList()
          if (!roster) feedback('Loading…')
          if (previous) list.querySelector('[data-key="' + previous + '"]')?.focus({ preventScroll: true })
          void contacts.refresh()
        } else {
          field.value = drafts.get(id)?.text ?? ''
          feedback('Loading…')
          if (revision) readChat()
        }
      }
      if (!revision) feedback(failures.unavailable)
      controls()
    }
    function goBack() {
      if (mode === 'profile' && selected) navigate('chat', selected)
      else navigate(mode === 'list' ? null : 'list')
    }
    open.addEventListener('click', () => navigate('list'))
    back.addEventListener('click', goBack)
    close.addEventListener('click', goBack)
    add.addEventListener('click', () => navigate('profile'))
    newRoom.addEventListener('click', () => navigate('room'))
    edit.addEventListener('click', () => navigate('profile', selected))
    notice.lastChild.addEventListener('click', () => mode === 'chat' ? readChat() : contacts.refresh())
    page.addEventListener('keydown', event => {
      if (event.isComposing) return
      if (event.key === 'Escape') { event.preventDefault(); goBack() }
      if (event.key === 'Escape' || /^(Arrow|Home|End)/.test(event.key)) event.stopPropagation()
    })
    async function save(event) {
      event.preventDefault()
      if (!revision || saving) return
      const fields = event.currentTarget.elements
      const name = fields.name.value.trim()
      if (!name || new TextEncoder().encode(name).length > 120) return feedback('Use a name of 1 to 120 bytes.')
      const room = mode === 'room'
      let value
      if (room) {
        const members = new FormData(roomProfile).getAll('members')
        if (members.length < 2 || members.length > 4) return feedback('Choose 2–4 bots.')
        value = { action: 'room_create', name, members }
      } else {
        const role = fields.role.value.trim()
        if (!role || new TextEncoder().encode(role).length > 3000) return feedback('Use a role of 1 to 3000 bytes.')
        value = { action: 'save', id: fields.id.value, avatar: fields.avatar.value, name, role,
          ...(selected ? { expectedRevision: detail.bot.revision } : {}) }
      }
      saving = true
      controls()
      const request = view
      const result = await command(value)
      saving = false
      if (destroyed) return
      controls()
      if (request !== view) return
      if (result?.ok && result.id && (room || result.id === value.id)) navigate('chat', room ? 'room:' + result.id : result.id)
      else if (room && result?.reason === 'capacity') feedback('The room list is full.')
      else feedback(failures[result?.reason] || failures.unknown)
    }
    profile.addEventListener('submit', save)
    roomProfile.addEventListener('change', controls)
    roomProfile.addEventListener('submit', save)

    async function mutate(action) {
      const key = selected
      if (!revision || !detail || detail.bot?.unavailable || pending.has(key) || loading) return
      const { bot, room } = detail, { id, cursor } = room ?? bot
      const draft = drafts.get(key)
      const text = draft?.text.trim()
      const task = activeTurn(detail)
      if (action === 'send' && (!text || task)) return
      if (action === 'cancel' && (!task || task.state === 'cancelling')) return
      if (action === 'send' && new TextEncoder().encode(text).length > 3000) return feedback('Shorten your message before sending.')
      pending.add(key)
      controls()
      const payload = action === 'send' ? { cursor, ...(bot ? { revision: bot.revision } : {}), text }
        : { taskId: task.taskId, turn: task.turn }
      const result = await command({ action: room ? 'room_' + action : action, id, ...payload })
      if (destroyed) return
      pending.delete(key)
      if (result?.ok) {
        errors.delete(key)
        if (action === 'send' && drafts.get(key) === draft) {
          drafts.delete(key)
          if (selected === key) field.value = ''
        }
      } else if (room && result?.reason === 'invalid') errors.set(key, 'Check your message. Mention a room member or @all.')
      else if (result?.reason === 'capacity') errors.set(key, room
        ? 'Wait for other tasks to finish or mention fewer bots.'
        : 'All four tasks are busy. Wait for one to finish.')
      else errors.set(key, failures[result?.reason] || failures.unknown)
      if (mode !== 'chat' || selected !== key || !revision) return
      readChat()
    }
    field.addEventListener('input', () => {
      drafts.set(selected, { text: field.value })
      if (errors.delete(selected) && revision && detail && !detail.bot?.unavailable) feedback()
      controls()
    })
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit() }
    })
    form.addEventListener('submit', event => { event.preventDefault(); void mutate('send') })
    stop.addEventListener('click', () => mutate('cancel'))

    return {
      contact(row, bot) {
        const existing = row.querySelector('.agent-child-open')
        if (open.hidden || !bot) { existing?.remove(); return }
        if (existing) return
        const button = node('button', 'agent-child-open', 'Open')
        button.type = 'button'
        button.setAttribute('aria-label', 'Open conversation with ' + bot.name)
        button.addEventListener('click', () => { if (!open.hidden) navigate('chat', bot.id) })
        row.append(button)
      },
      update(status) {
        const next = status.state !== 'unavailable' && status.agents?.state === 'live' && typeof status.agents.botRevision === 'string' && status.agents.botRevision
        open.hidden = !next || status.state === 'recording'
        if (status.state === 'recording' && mode) navigate(null)
        if (next === revision) return
        if (!revision && (mode === 'profile' || mode === 'room')) feedback()
        revision = next
        list.inert = !revision
        if (revision) {
          void contacts.refresh()
        } else {
          contacts.cancel()
          chat.cancel()
          loading = false
          if (mode !== 'profile') detail = undefined
          feedback(failures.unavailable)
        }
        controls()
      },
      destroy() { destroyed = true; drafts.clear(); errors.clear() },
    }
  }

  root.odkPersonalAgentBots = { mount }
})(window)
