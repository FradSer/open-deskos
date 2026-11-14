;
(function (root) {
  'use strict'

  function lifecycleFor(mount) {
    return {
      install() {}, enable() {}, mount, start() {}, pause() {}, resume() {},
      stop() {}, unmount(el) { el.replaceChildren() }, disable() {}, uninstall() {},
    }
  }

  const app = (id, name, mount, capabilities = [], handleAction = null) => ({
    id: `odk.app.${id}`,
    manifest: { schemaVersion: 1 },
    kind: 'app',
    appId: id,
    app: name,
    name,
    appKind: 'ui',
    source: 'builtin',
    capabilities,
    handleAction,
    lifecycle: lifecycleFor(mount),
  })


  // The Pomodoro session is module state: the App owns every control, and a
  // session keeps running and keeps its remaining time while the App is closed.
  // A reading never depends on how many ticks ran, because a running session
  // counts from its own end time.
  const FOCUS_MINUTES = [15, 25, 45]
  const DEFAULT_FOCUS_SECONDS = 25 * 60
  const FOCUS_ROUNDS = 4
  const PHASE_LABELS = { focus: 'Focus', 'short-break': 'Short break', 'long-break': 'Long break' }
  const BREAK_SECONDS = { 'short-break': 5 * 60, 'long-break': 15 * 60 }

  const phaseDuration = (phase, focusDuration) => BREAK_SECONDS[phase] ?? focusDuration
  const nextPhase = ({ phase, rounds, mode }) => {
    if (phase !== 'focus') return 'focus'
    const completed = rounds + (mode === 'completed' ? 0 : 1)
    return completed >= FOCUS_ROUNDS ? 'long-break' : 'short-break'
  }
  const canSkipBreak = ({ phase, mode }) => phase === 'focus' ? mode === 'completed' : mode !== 'completed'


  const focus = {
    mode: 'idle',
    phase: 'focus',
    focusDuration: DEFAULT_FOCUS_SECONDS,
    rounds: 0,
    completedFocus: 0,
    focusedSeconds: 0,
    remaining: DEFAULT_FOCUS_SECONDS,
    endAt: null,
    subscribers: new Set(),
    subscribe(callback) {
      this.subscribers.add(callback)
      return () => this.subscribers.delete(callback)
    },
    notify() {
      const snapshot = this.snapshot()
      for (const callback of [...this.subscribers]) {
        try {
          callback(snapshot)
        } catch (error) {
          console.error('odk focus callback failed:', error)
        }
      }
    },
    remainingNow() {
      if (this.mode !== 'running' || this.endAt === null) return this.remaining
      return Math.max(0, Math.ceil((this.endAt - Date.now()) / 1000))
    },
    settle() {
      if (this.mode !== 'running' || this.endAt === null) return
      const remaining = this.remainingNow()
      if (remaining <= 0) {
        this.mode = 'completed'
        this.remaining = 0
        this.endAt = null
        if (this.phase === 'focus') {
          this.rounds += 1
          this.completedFocus += 1
          this.focusedSeconds += this.focusDuration
        }
        return
      }
      this.remaining = remaining
    },
    tick() {
      this.notify()
    },
    selectDuration(minutes) {
      if (this.mode !== 'idle' || !FOCUS_MINUTES.includes(minutes)) return false
      this.focusDuration = minutes * 60
      this.remaining = this.focusDuration
      this.notify()
      return true
    },
    prepare(phase) {
      if (phase === 'focus' && this.rounds === FOCUS_ROUNDS) this.rounds = 0
      this.phase = phase
      this.mode = 'idle'
      this.remaining = phaseDuration(phase, this.focusDuration)
      this.endAt = null
    },
    start() {
      this.settle()
      if (this.mode === 'running') return
      if (this.mode === 'completed') this.prepare('focus')
      this.startCurrent()
    },
    startCurrent() {
      this.mode = 'running'
      this.endAt = Date.now() + this.remaining * 1000
      this.notify()
    },
    pause() {
      this.settle()
      if (this.mode !== 'running') return
      this.mode = 'paused'
      this.endAt = null
      this.notify()
    },
    toggle(visibleMode) {
      this.settle()
      if (this.mode !== visibleMode) return this.notify()
      if (this.mode === 'running') return this.pause()
      if (this.mode === 'completed') this.prepare(nextPhase(this))
      this.startCurrent()
    },
    skipBreak() {
      this.settle()
      if (!canSkipBreak(this)) return
      this.prepare('focus')
      this.startCurrent()
    },
    reset() {
      this.settle()
      this.prepare('focus')
      this.notify()
    },
    snapshot() {
      this.settle()
      const { mode, phase, remaining, focusDuration, rounds, completedFocus, focusedSeconds } = this
      const minutes = String(Math.floor(remaining / 60)).padStart(2, '0')
      const seconds = String(remaining % 60).padStart(2, '0')
      const state = mode === 'running' ? (phase === 'focus' ? 'Focusing' : 'On break')
        : mode === 'paused' ? 'Paused'
          : mode === 'completed' ? 'Completed'
            : 'Focus'
      return {
        mode, phase, remaining, duration: phaseDuration(phase, focusDuration), focusDuration,
        time: `${minutes}:${seconds}`, state, rounds, completedFocus, focusedSeconds,
      }
    },
  }

  const focusReading = { snapshot: () => focus.snapshot(), subscribe: callback => focus.subscribe(callback) }
  const publishFocus = () => root.odkServices?.registerService('odk.service.focus', focusReading)
  if (!root.odkServices?.get?.('odk.service.focus')) publishFocus()

  root.odkPlugins.register(app('pomodoro', 'Pomodoro', (el, ctx) => {
    publishFocus()
    el.innerHTML = `<div class="runtime-app" data-view="pomodoro"><header class="app-surface-header"><h2 class="app-surface-heading">Pomodoro</h2></header><div class="pomodoro-app-body"><p class="runtime-value pomodoro-dial" id="pomodoro-dial">25:00</p><p class="runtime-state app-detail" id="pomodoro-state" role="status">Focus</p><p class="app-detail" id="pomodoro-next">Next: Short break · 5 min</p><div class="pomodoro-controls"><button class="button-pill button-primary pomodoro-toggle" id="pomodoro-toggle" type="button">Start</button><button class="button-pill button-secondary pomodoro-reset" id="pomodoro-reset" type="button" hidden>Reset</button><button class="button-pill button-secondary" id="pomodoro-skip" type="button" hidden>Skip break</button></div><div class="pomodoro-duration"><label class="app-detail" for="pomodoro-duration">Focus duration</label><select id="pomodoro-duration">${FOCUS_MINUTES.map(minutes => `<option value="${minutes}">${minutes} min</option>`).join('')}</select></div><div class="pomodoro-progress"><p class="app-detail" id="pomodoro-rounds">0 of 4 focus rounds</p><progress id="pomodoro-progress" max="4" value="0" aria-label="Focus rounds"></progress><p class="app-detail" id="pomodoro-stats">This run: 0 focus blocks · 0 min</p></div></div></div>`

    const dial = el.querySelector('#pomodoro-dial')
    const state = el.querySelector('#pomodoro-state')
    const toggleBtn = el.querySelector('#pomodoro-toggle')
    const resetBtn = el.querySelector('#pomodoro-reset')
    const skipBtn = el.querySelector('#pomodoro-skip')
    const duration = el.querySelector('#pomodoro-duration')
    const next = el.querySelector('#pomodoro-next')
    const rounds = el.querySelector('#pomodoro-rounds')
    const progress = el.querySelector('#pomodoro-progress')
    const stats = el.querySelector('#pomodoro-stats')

    const setText = (node, text) => {
      if (node.textContent !== text) node.textContent = text
    }

    let visibleMode
    const render = (snap) => {
      visibleMode = snap.mode
      const upcoming = nextPhase(snap)
      const upcomingLabel = PHASE_LABELS[upcoming]
      const nextMinutes = phaseDuration(upcoming, snap.focusDuration) / 60
      const blocks = snap.completedFocus === 1 ? 'block' : 'blocks'
      setText(dial, snap.time)
      setText(state, snap.phase === 'focus' ? snap.state : `${PHASE_LABELS[snap.phase]} · ${snap.state}`)
      setText(next, `Next: ${upcomingLabel} · ${nextMinutes} min`)
      setText(rounds, `${snap.rounds} of ${FOCUS_ROUNDS} focus rounds`)
      setText(stats, `This run: ${snap.completedFocus} focus ${blocks} · ${snap.focusedSeconds / 60} min`)
      if (progress.value !== snap.rounds) progress.value = snap.rounds
      dial.classList.toggle('is-running', snap.mode === 'running')
      const label = snap.mode === 'running' ? 'Pause'
        : snap.mode === 'paused' ? 'Resume'
          : snap.mode === 'completed' ? `Start ${upcomingLabel.toLowerCase()}` : 'Start'
      setText(toggleBtn, label)
      const idle = snap.mode === 'idle'
      const hideSkip = !canSkipBreak(snap)
      if (resetBtn.hidden !== idle) resetBtn.hidden = idle
      if (skipBtn.hidden !== hideSkip) skipBtn.hidden = hideSkip
      if (duration.disabled !== !idle) duration.disabled = !idle
      const selected = String(snap.focusDuration / 60)
      if (duration.value !== selected) duration.value = selected
    }

    const onToggle = () => focus.toggle(visibleMode)
    const onReset = () => focus.reset()
    const onSkip = () => focus.skipBreak()
    const onDuration = () => {
      if (!focus.selectDuration(Number(duration.value))) render(focus.snapshot())
    }

    toggleBtn.addEventListener('click', onToggle)
    resetBtn.addEventListener('click', onReset)
    skipBtn.addEventListener('click', onSkip)
    duration.addEventListener('change', onDuration)

    const unsub = focus.subscribe(render)
    ctx.trackCleanup(() => {
      unsub()
      toggleBtn.removeEventListener('click', onToggle)
      resetBtn.removeEventListener('click', onReset)
      skipBtn.removeEventListener('click', onSkip)
      duration.removeEventListener('change', onDuration)
    })

    ctx.onTick(() => focus.tick())

    render(focus.snapshot())
  }, [], (intent) => {
    const action = intent.action
    if (action === 'resume' && focus.snapshot().mode !== 'paused') return false
    if (action === 'start' || action === 'resume') focus.start()
    else if (action === 'pause') focus.pause()
    else if (action === 'stop') focus.reset()
    else return false
    return true
  }))
  root.odkPlugins.register(app('year', 'Year progress', (el, ctx) => {
    el.innerHTML = '<div class="runtime-app" data-view="year"><header class="app-surface-header"><h2 class="app-surface-heading">Year progress</h2></header><div class="year-reading"><p class="runtime-value">--%</p><progress class="year-meter" max="100" value="0" aria-label="Year elapsed"></progress><p class="runtime-state app-detail"></p></div><dl class="year-calendar"><div><dt>Days completed</dt><dd class="year-days-completed">--</dd></div><div><dt>Days left</dt><dd class="year-days-left">--</dd></div></dl></div>'
    const value = el.querySelector('.runtime-value')
    const status = el.querySelector('.runtime-state')
    const meter = el.querySelector('.year-meter')
    const completedDays = el.querySelector('.year-days-completed')
    const remainingDays = el.querySelector('.year-days-left')
    let lastDate
    ctx.onTick((now) => {
      const year = now.getFullYear()
      const start = new Date(year, 0, 1)
      const end = new Date(year + 1, 0, 1)
      const ratio = (now - start) / (end - start)
      const reading = `${Math.round(ratio * 100)}%`
      if (meter.value !== ratio * 100) meter.value = ratio * 100
      const today = Date.UTC(year, now.getMonth(), now.getDate())
      if (today !== lastDate) {
        lastDate = today
        const first = Date.UTC(year, 0, 1)
        const completed = (today - first) / 86400000
        const total = (Date.UTC(year + 1, 0, 1) - first) / 86400000
        completedDays.textContent = String(completed)
        remainingDays.textContent = String(total - completed)
      }
      const detail = `of ${year} elapsed · Local time`
      if (value.textContent !== reading) value.textContent = reading
      if (status.textContent !== detail) status.textContent = detail
    })
  }))
  let returnQuery = ''
  root.odkPlugins.register(app('app-manager', 'Built-in views', (el, ctx) => {
    el.innerHTML = '<div class="runtime-app app-manager"><header class="app-surface-header"><h2 class="app-surface-heading">Built-in views</h2></header><label class="app-search-label" for="app-search">Search built-in views</label><input id="app-search" class="app-search" type="search" aria-label="Search built-in views" placeholder="Search built-in views" /><p class="app-manager-status runtime-state app-detail" role="status" aria-live="polite"></p><button class="button-pill button-secondary app-manager-retry" type="button" hidden>Reload</button><ul class="app-list"></ul></div>'
    const search = el.querySelector('.app-search')
    const status = el.querySelector('.app-manager-status')
    const retry = el.querySelector('.app-manager-retry')
    const list = el.querySelector('.app-list')
    const doc = el.ownerDocument
    if (ctx.route === 'app-catalog-return') search.value = returnQuery
    returnQuery = ''
    let opening = false
    let items = []
    let loaded = false
    let released = false
    ctx.trackCleanup?.(() => { released = true })
    const render = () => {
      if (released || !loaded) return
      const query = search.value.trim().toLowerCase()
      const entries = items.filter((item) =>
        !query || item.name.toLowerCase().includes(query) || item.appId.toLowerCase().includes(query))
      status.textContent = entries.length ? '' : items.length
        ? 'No matching built-in views. Clear search to see all views.'
        : 'No built-in views available.'
      list.replaceChildren(...entries.map(item => {
        const row = doc.createElement('li')
        const name = doc.createElement('strong')
        name.textContent = item.name
        const detail = doc.createElement('span')
        detail.textContent = [item.kind, item.version, item.source, item.state].join(' · ')
        row.append(name, detail)
        if (item.kind === 'ui' && item.appId !== 'app-manager' && item.state !== 'removed') {
          const open = doc.createElement('button')
          open.type = 'button'
          open.className = 'button-pill button-secondary'
          open.textContent = 'Open'
          open.setAttribute('aria-label', 'Open ' + item.name)
          open.addEventListener('click', async () => {
            if (released || opening) return
            opening = true
            open.disabled = true
            returnQuery = search.value
            try {
              if (!await ctx.platform.openApp({ appId: item.appId, route: 'app-catalog' }) && !released) {
                status.textContent = 'Could not open ' + item.name + '. Try again.'
              }
            } catch {
              if (!released) status.textContent = 'Could not open ' + item.name + '. Try again.'
            } finally {
              opening = false
              if (!released) open.disabled = false
            }
          })
          row.append(open)
        }
        return row
      }))
    }
    const load = async () => {
      if (released) return
      loaded = false
      status.textContent = 'Loading built-in views.'
      retry.hidden = true
      try {
        const next = await ctx.platform.listApps()
        if (released) return
        items = next
        loaded = true
        status.textContent = ''
        render()
      } catch (error) {
        if (released) return
        items = []
        list.replaceChildren()
        status.textContent = `Unable to load built-in views: ${error.message || 'Unknown error'}`
        retry.hidden = false
      }
    }
    search.addEventListener('input', render)
    retry.addEventListener('click', load)
    const unsubscribe = ctx.platform.subscribeAppState((appId, state) => {
      if (!loaded) return
      const item = items.find(candidate => candidate.appId === appId)
      const next = state.toLowerCase()
      if (item && item.state !== next) {
        item.state = next
        render()
      }
    })
    ctx.trackCleanup?.(unsubscribe)
    load()
  }))
})(typeof window !== 'undefined' ? window : globalThis)
