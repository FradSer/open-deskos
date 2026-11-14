;(function (root) {
  'use strict'
  let returnQuery = ''
  const titles = { pomodoro: 'Pomodoro', year: 'Year progress', 'app-manager': 'Built-in views' }
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value }
  // This fixture owns a separate session. It uses only the public App context.
  const durations = [15, 25, 45]
  const roundLimit = 4
  const labels = { focus: 'Focus', 'short-break': 'Short break', 'long-break': 'Long break' }
  const breaks = { 'short-break': 5 * 60, 'long-break': 15 * 60 }
  const session = { mode: 'idle', phase: 'focus', focusDuration: 25 * 60, remaining: 25 * 60,
    endAt: null, rounds: 0, completedFocus: 0, focusedSeconds: 0 }
  const views = new Set()
  const durationFor = phase => breaks[phase] ?? session.focusDuration
  function settle() {
    if (session.mode !== 'running') return
    session.remaining = Math.max(0, Math.ceil((session.endAt - Date.now()) / 1000))
    if (session.remaining > 0) return
    session.mode = 'completed'
    session.endAt = null
    if (session.phase === 'focus') {
      session.rounds++
      session.completedFocus++
      session.focusedSeconds += session.focusDuration
    }
  }
  function snapshot() {
    settle()
    const { mode, phase, focusDuration, remaining, rounds, completedFocus, focusedSeconds } = session
    const time = String(Math.floor(remaining / 60)).padStart(2, '0') + ':' + String(remaining % 60).padStart(2, '0')
    const state = mode === 'running' ? (phase === 'focus' ? 'Focusing' : 'On break')
      : mode === 'paused' ? 'Paused' : mode === 'completed' ? 'Completed' : 'Focus'
    return { mode, remaining, duration: durationFor(phase), time, state, phase, focusDuration, rounds, completedFocus, focusedSeconds }
  }
  const focusReading = {
    snapshot,
    subscribe(callback) {
      const notify = () => callback(snapshot())
      views.add(notify)
      return () => views.delete(notify)
    },
  }
  const publishFocus = () => root.odkServices?.registerService('odk.service.focus', focusReading)
  if (!root.odkServices?.get?.('odk.service.focus')) publishFocus()
  function update() {
    settle()
    for (const render of views) render()
  }
  function nextPhase(snap) {
    if (snap.phase !== 'focus') return 'focus'
    return snap.rounds + (snap.mode === 'completed' ? 0 : 1) >= roundLimit ? 'long-break' : 'short-break'
  }
  function startPhase(phase) {
    if (phase === 'focus' && session.rounds >= roundLimit) session.rounds = 0
    session.phase = phase
    session.remaining = durationFor(phase)
    session.mode = 'running'
    session.endAt = Date.now() + session.remaining * 1000
  }
  function action(intent) {
    const name = intent.action
    if (!['start', 'resume', 'pause', 'stop'].includes(name)) return false
    settle()
    if (name === 'resume' && session.mode !== 'paused') return false
    if (name === 'stop') {
      if (session.rounds >= roundLimit) session.rounds = 0
      Object.assign(session, { mode: 'idle', phase: 'focus', remaining: session.focusDuration, endAt: null })
    } else if (name === 'pause') {
      if (session.mode === 'running') { session.mode = 'paused'; session.endAt = null }
    } else if (session.mode === 'paused') {
      session.mode = 'running'
      session.endAt = Date.now() + session.remaining * 1000
    } else if (session.mode !== 'running') startPhase('focus')
    update()
    return true
  }
  function mount(id, el, ctx) {
    const doc = el.ownerDocument
    const make = (tag, className, content) => {
      const node = doc.createElement(tag); node.className = className
      if (content !== undefined) node.textContent = content
      return node
    }
    const body = make('div', id === 'app-manager' ? 'runtime-app app-manager' : 'runtime-app')
    const header = make('header', 'app-surface-header')
    header.append(make('h2', 'app-surface-heading', titles[id])); body.append(header); el.append(body)
    if (id === 'pomodoro') {
      publishFocus()
      body.dataset.view = 'pomodoro'
      const appBody = make('div', 'pomodoro-app-body')
      const dial = make('p', 'runtime-value pomodoro-dial', '25:00'); dial.id = 'pomodoro-dial'
      const state = make('p', 'runtime-state app-detail', 'Focus'); state.id = 'pomodoro-state'
      state.setAttribute?.('role', 'status')
      const next = make('p', 'app-detail', 'Next: Short break · 5 min'); next.id = 'pomodoro-next'
      const controls = make('div', 'pomodoro-controls')
      const toggle = make('button', 'button-pill button-primary pomodoro-toggle', 'Start')
      toggle.id = 'pomodoro-toggle'; toggle.type = 'button'
      const reset = make('button', 'button-pill button-secondary pomodoro-reset', 'Reset')
      reset.id = 'pomodoro-reset'; reset.type = 'button'; reset.hidden = true
      const skip = make('button', 'button-pill button-secondary', 'Skip break')
      skip.id = 'pomodoro-skip'; skip.type = 'button'; skip.hidden = true
      controls.append(toggle, reset, skip)
      const picker = make('div', 'pomodoro-duration')
      const label = make('label', 'app-detail', 'Focus duration'); label.htmlFor = 'pomodoro-duration'
      const duration = make('select', ''); duration.id = 'pomodoro-duration'
      duration.append(...durations.map(minutes => {
        const option = make('option', '', `${minutes} min`)
        option.value = String(minutes)
        return option
      }))
      picker.append(label, duration)
      const progressPanel = make('div', 'pomodoro-progress')
      const rounds = make('p', 'app-detail', '0 of 4 focus rounds'); rounds.id = 'pomodoro-rounds'
      const progress = make('progress', ''); progress.id = 'pomodoro-progress'; progress.max = roundLimit; progress.value = 0
      progress.setAttribute?.('aria-label', 'Focus rounds')
      const stats = make('p', 'app-detail', 'This run: 0 focus blocks · 0 min'); stats.id = 'pomodoro-stats'
      progressPanel.append(rounds, progress, stats)
      appBody.append(dial, state, next, controls, picker, progressPanel)
      body.append(appBody)
      let visibleMode
      const render = () => {
        const snap = snapshot(), upcoming = nextPhase(snap)
        visibleMode = snap.mode
        text(dial, snap.time)
        text(state, snap.phase === 'focus' ? snap.state : `${labels[snap.phase]} · ${snap.state}`)
        text(next, `Next: ${labels[upcoming]} · ${durationFor(upcoming) / 60} min`)
        text(toggle, snap.mode === 'running' ? 'Pause' : snap.mode === 'paused' ? 'Resume'
          : snap.mode === 'completed' ? `Start ${labels[upcoming].toLowerCase()}` : 'Start')
        reset.hidden = snap.mode === 'idle'
        skip.hidden = !(snap.phase === 'focus' ? snap.mode === 'completed' : snap.mode === 'running' || snap.mode === 'paused')
        duration.disabled = snap.mode !== 'idle'
        duration.value = String(snap.focusDuration / 60)
        text(rounds, `${snap.rounds} of ${roundLimit} focus rounds`)
        if (progress.value !== snap.rounds) progress.value = snap.rounds
        text(stats, `This run: ${snap.completedFocus} focus ${snap.completedFocus === 1 ? 'block' : 'blocks'} · ${snap.focusedSeconds / 60} min`)
        dial.classList.toggle('is-running', snap.mode === 'running')
      }
      const onToggle = () => {
        const snap = snapshot()
        if (snap.mode !== visibleMode) return update()
        if (snap.mode === 'completed') { startPhase(nextPhase(snap)); update() }
        else action({ action: snap.mode === 'running' ? 'pause' : 'start' })
      }
      const onReset = () => action({ action: 'stop' })
      const onSkip = () => {
        const snap = snapshot()
        if (snap.phase === 'focus' ? snap.mode !== 'completed' : !['running', 'paused'].includes(snap.mode)) return
        startPhase('focus')
        update()
      }
      const onDuration = () => {
        const minutes = Number(duration.value)
        if (session.mode === 'idle' && durations.includes(minutes)) {
          session.focusDuration = minutes * 60
          session.remaining = session.focusDuration
          update()
        } else render()
      }
      toggle.addEventListener('click', onToggle)
      reset.addEventListener('click', onReset)
      skip.addEventListener('click', onSkip)
      duration.addEventListener('change', onDuration)
      views.add(render)
      ctx.trackCleanup(() => {
        views.delete(render)
        toggle.removeEventListener('click', onToggle)
        reset.removeEventListener('click', onReset)
        skip.removeEventListener('click', onSkip)
        duration.removeEventListener('change', onDuration)
      })
      ctx.onTick(update)
      update()
      return
    }
    if (id === 'app-manager') {
      const label = make('label', 'app-search-label', 'Search built-in views'); label.htmlFor = 'app-search'
      const input = make('input', 'app-search'); input.id = 'app-search'; input.type = 'search'
      input.setAttribute('aria-label', 'Search built-in views'); input.placeholder = 'Search built-in views'
      if (ctx.route === 'app-catalog-return') input.value = returnQuery
      returnQuery = ''
      const status = make('p', 'app-manager-status runtime-state app-detail')
      status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite')
      const retry = make('button', 'button-pill button-secondary app-manager-retry', 'Reload'); retry.type = 'button'; retry.hidden = true
      const list = make('ul', 'app-list'); body.append(label, input, status, retry, list)
      let rows = [], ready = false, released = false, opening = false
      ctx.trackCleanup(() => { released = true })
      const render = () => {
        if (released || !ready) return
        const query = input.value.trim().toLowerCase()
        const visible = rows.filter(row => [row.name, row.appId].some(value => value.toLowerCase().includes(query)))
        text(status, visible.length ? '' : rows.length ? 'No matching built-in views. Clear search to see all views.' : 'No built-in views available.')
        list.replaceChildren(...visible.map(row => {
          const li = doc.createElement('li')
          const name = doc.createElement('strong'); name.textContent = row.name
          const detail = doc.createElement('span'); detail.textContent = [row.kind, row.version, row.source, row.state].join(' · ')
          li.append(name, detail)
          if (row.kind === 'ui' && row.appId !== 'app-manager' && row.state !== 'removed') {
            const launch = make('button', 'button-pill button-secondary', 'Open')
            launch.type = 'button'
            launch.setAttribute('aria-label', 'Open ' + row.name)
            launch.addEventListener('click', async () => {
              if (released || opening) return
              opening = true
              launch.disabled = true
              returnQuery = input.value
              try {
                if (!await ctx.platform.openApp({ appId: row.appId, route: 'app-catalog' }) && !released) {
                  text(status, 'Could not open ' + row.name + '. Try again.')
                }
              } catch {
                if (!released) text(status, 'Could not open ' + row.name + '. Try again.')
              } finally {
                opening = false
                if (!released) launch.disabled = false
              }
            })
            li.append(launch)
          }
          return li
        }))
      }
      const load = async () => {
        if (released) return
        ready = false; text(status, 'Loading built-in views.'); retry.hidden = true
        try { const result = await ctx.platform.listApps(); if (released) return; rows = result; ready = true; render() }
        catch (error) { if (released) return; rows = []; list.replaceChildren(); text(status, `Unable to load built-in views: ${error.message || 'Unknown error'}`); retry.hidden = false }
      }
      input.addEventListener('input', render); retry.addEventListener('click', load)
      ctx.trackCleanup(ctx.platform.subscribeAppState((appId, state) => {
        const row = ready && rows.find(item => item.appId === appId)
        if (!row || row.state === state.toLowerCase()) return
        row.state = state.toLowerCase()
        render()
      }))
      void load(); return
    }
    const value = make('p', 'runtime-value')
    const status = make('p', 'runtime-state app-detail', '')
    let meter, completed, remaining
    if (id === 'year') {
      body.dataset.view = 'year'
      const reading = make('div', 'year-reading')
      meter = make('progress', 'year-meter'); meter.max = 100; meter.value = 0; meter.setAttribute('aria-label', 'Year elapsed')
      reading.append(value, meter, status)
      const calendar = make('dl', 'year-calendar')
      completed = make('dd', 'year-days-completed', '--'); remaining = make('dd', 'year-days-left', '--')
      for (const [label, counter] of [['Days completed', completed], ['Days left', remaining]]) {
        const row = doc.createElement('div'); row.append(doc.createElement('dt'), counter); row.firstChild.textContent = label; calendar.append(row)
      }
      body.append(reading, calendar)
    } else body.append(value, status)
    ctx.onTick(now => {
      {
        const year = now.getFullYear(), boundaries = [new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime()]
        text(value, Math.round(100 * (now.getTime() - boundaries[0]) / (boundaries[1] - boundaries[0])) + '%')
        text(status, `of ${year} elapsed · Local time`)
        meter.value = 100 * (now.getTime() - boundaries[0]) / (boundaries[1] - boundaries[0])
        const firstDay = Date.UTC(year, 0, 1)
        const elapsedDays = (Date.UTC(year, now.getMonth(), now.getDate()) - firstDay) / 86400000
        text(completed, String(elapsedDays))
        text(remaining, String((Date.UTC(year + 1, 0, 1) - firstDay) / 86400000 - elapsedDays))
      }
    })
  }
  root.odkBuiltinViewReplacements = Object.entries(titles).map(([appId, title]) => ({
    id: `odk.app.${appId}`, manifest: { schemaVersion: 1, version: '2.0.0' }, kind: 'app',
    appId, app: title, name: title, appKind: 'ui', source: 'builtin', capabilities: [], handleAction: appId === 'pomodoro' ? action : null,
    mount(el, ctx) { mount(appId, el, ctx) }, unmount(el) { el.replaceChildren() },
  }))
})(window)
