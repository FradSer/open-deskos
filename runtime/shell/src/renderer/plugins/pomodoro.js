;
(function (root) {
  'use strict'

  root.odkPlugins.register({
    id: 'odk.tile.pomodoro',
    manifest: { schemaVersion: 1, minCell: 186 },
    kind: 'tile',
    app: 'Pomodoro',
    state: 'App timer',
    interaction: 'display-only',
    opensApp: 'pomodoro',
    mount(el, ctx = {}) {
      el.innerHTML = `
        <div class="pomodoro-body widget-signal">
          <span class="pomodoro-state w-state">App timer</span>
          <div class="pomodoro-lane">
            <div class="pomodoro-ring-wrap">
              <svg viewBox="0 0 120 120" data-odk-graphic="media" aria-hidden="true">
                <circle class="ring-track" cx="60" cy="60" r="50"/>
                <circle class="ring-arc" cx="60" cy="60" r="50"/>
              </svg>
              <span class="ring-mmss">--:--</span>
              <span class="pomodoro-context">Focus</span>
            </div>
          </div>
        </div>`
      if (!ctx.onTick || !ctx.trackCleanup) return
      const time = el.querySelector('.ring-mmss')
      const state = el.querySelector('.pomodoro-state')
      const context = el.querySelector('.pomodoro-context')
      const arc = el.querySelector('.ring-arc')
      let released = false, selected = null, unsubscribe = null
      ctx.trackCleanup(() => { released = true; unsubscribe?.(); unsubscribe = null })
      const setState = (label) => {
        if (state.textContent !== label) state.textContent = label
        const hidden = !label
        if (state.hidden !== hidden) state.hidden = hidden
      }
      const setTime = (value) => {
        if (time.textContent !== value) time.textContent = value
      }
      const setPhase = phase => {
        const label = phase === 'short-break' ? 'Short break' : phase === 'long-break' ? 'Long break' : 'Focus'
        if (context.textContent !== label) context.textContent = label
      }
      const render = snapshot => {
        if (released) return
        setState(snapshot.mode === 'idle' ? '' : snapshot.state)
        setTime(snapshot.time)
        setPhase(snapshot.phase)
        arc.style.strokeDashoffset = String(314 * Math.max(0, Math.min(1, snapshot.remaining / snapshot.duration)))
      }
      const refresh = () => {
        if (released) return
        const current = ctx.focus
        if (current !== selected) {
          unsubscribe?.()
          unsubscribe = null
          selected = current
          if (current) unsubscribe = current.subscribe(snapshot => { if (ctx.focus === current) render(snapshot) })
        }
        if (current) render(current.snapshot())
        else {
          setTime('--:--')
          setState('App timer')
          setPhase('focus')
          arc.style.strokeDashoffset = '314'
        }
      }
      ctx.onTick(refresh)
      refresh()
    },
  })
})(typeof window !== 'undefined' ? window : globalThis)
