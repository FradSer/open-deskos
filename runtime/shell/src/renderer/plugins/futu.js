;
(function (root) {
  'use strict'

  const REFRESH_EVERY_TICKS = 30

  const directionTone = direction => direction === 'up' ? 'gain' : direction === 'down' ? 'loss' : 'flat'
  const DATA_FONT_FLOOR = 14

  function writeText(node, text) {
    if (node && node.textContent !== text) node.textContent = text
  }

  function fitValue(node) {
    if (!node) return
    const avail = node.clientWidth || 0
    if (!avail) return
    let size = 96
    node.style.fontSize = `${size}px`
    let guard = 83
    while (guard-- > 0 && size > DATA_FONT_FLOOR && node.scrollWidth > node.clientWidth + 1) {
      size = Math.max(DATA_FONT_FLOOR, size - 1)
      node.style.fontSize = `${size}px`
    }
  }

  function escapeAttr(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }

  function shortCode(code) {
    const parts = String(code || '').split('.')
    return parts.length > 1 ? parts.slice(1).join('.') : String(code || '')
  }

  function formatReturn(ratio) {
    if (!Number.isFinite(ratio) || !Number.isFinite(ratio * 100)) return '--'
    const percent = ratio * 100
    return `${percent > 0 ? '+' : ''}${percent.toFixed(2)}%`
  }

  function holdingRow(position) {
    const symbol = shortCode(position.code)
    const price = Number.isFinite(position.price) ? position.price.toFixed(2) : '--'
    const change = formatReturn(position.dayRatio)
    const label = `${symbol}, price ${price === '--' ? 'unavailable' : price}, ${change === '--' ? 'daily return unavailable' : `today ${change}`}`
    return `<li class="futu-holding" aria-label="${escapeAttr(label)}">`
      + `<span class="futu-sym">${escapeAttr(symbol)}</span>`
      + `<span class="futu-price">${price}</span>`
      + `<span class="futu-pill is-${directionTone(position.todayDirection)}">${change}</span></li>`
  }

  function formatTime(value) {
    if (!value) return ''
    const at = new Date(value)
    if (Number.isNaN(at.getTime())) return ''
    const pad = (n) => String(n).padStart(2, '0')
    return `${pad(at.getHours())}:${pad(at.getMinutes())}`
  }

  function visibleHoldings(positions, refs) {
    if (!refs.search) return positions.slice(0, 3)
    const query = refs.search.value.trim().toLocaleLowerCase()
    const matches = positions.filter(position => !query || position.code.toLocaleLowerCase().includes(query)
      || (typeof position.name === 'string' && position.name.toLocaleLowerCase().includes(query)))
    const order = refs.order.value
    const buckets = order === 'up-first' ? ['up', 'flat', 'down', null] : order === 'down-first' ? ['down', 'flat', 'up', null] : null
    matches.sort((a, b) => (buckets ? buckets.indexOf(a.todayDirection) - buckets.indexOf(b.todayDirection) : 0)
      || a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: 'base' }))
    writeText(refs.results, !matches.length ? 'No matching holdings' : query ? 'Matching holdings' : '')
    return matches
  }

  function fitWidgetRows(list, value) {
    if (!list.clientWidth) return false
    const rows = [...list.querySelectorAll('.futu-holding')]
    const clipped = node => node.scrollWidth > node.clientWidth + 1
    if (rows.some(row => clipped(row) || [...row.children].some(clipped))) {
      list.classList.add('is-stacked')
    }
    let shown = rows.length
    // Preserve complete readings in the Widget. The App has the full list.
    while (shown > 1 && list.scrollHeight > list.clientHeight + 1) {
      rows[--shown].hidden = true
    }
    // Only a Cell too short for one complete row may reduce the main reading.
    let size = parseFloat(value.style.fontSize)
    while (shown === 1 && size > DATA_FONT_FLOOR && list.scrollHeight > list.clientHeight + 1) {
      size = Math.max(DATA_FONT_FLOOR, size - 2)
      value.style.fontSize = `${size}px`
    }
    return shown < rows.length
  }

  function writeRows(list, positions) {
    const html = positions.map(holdingRow).join('')
    if (list.innerHTML === html) return
    const scroll = list.scrollTop
    list.innerHTML = html
    list.scrollTop = scroll
  }

  function render(el, refs, reading) {
    if (typeof root.odkFutuPresentation === 'function') reading = root.odkFutuPresentation(reading)
    const state = reading?.state || 'syncing'
    const summary = reading?.summary
    const positions = Array.isArray(reading?.positions) ? reading.positions : []
    const stale = state === 'unavailable' && positions.length > 0
    const expanded = el.dataset?.expanded === 'true'
    if ((state === 'live' || stale) && summary?.hasHoldings && positions.length) {
      const direction = summary.todayDirection
      const change = summary.mixedCurrencies ? '--' : formatReturn(reading.todayRatio)
      writeText(refs.value, change)
      refs.value.className = `w-state futu-ratio${stale ? ' is-stale' : ''} is-${directionTone(direction)}`
      refs.value.setAttribute('aria-label', summary.mixedCurrencies ? 'Daily return unavailable for mixed currencies'
        : change === '--' ? 'Daily return unavailable' : `${stale ? 'Stale holdings' : 'Today'} ${change}`)
      refs.rows.className = `futu-holdings${stale ? ' is-stale' : ''}`
      const rows = visibleHoldings(positions, refs)
      writeRows(refs.rows, rows)
      const time = formatTime(reading.updatedAt)
      const detail = summary.mixedCurrencies ? 'Mixed currencies' : stale ? time : expanded && time ? `Updated ${time}` : 'Today'
      writeText(refs.detail, [stale ? 'Stale' : '', detail].filter(Boolean).join(' · '))
      refs.detail.setAttribute('aria-label', refs.detail.textContent)
      fitValue(refs.value)
      if (!expanded) {
        fitWidgetRows(refs.rows, refs.value)
        const shown = [...refs.rows.querySelectorAll('.futu-holding:not([hidden])')].length
        refs.detail.setAttribute('aria-label', `${refs.detail.textContent}; ${shown} of ${positions.length} holdings shown`)
      }
      return
    }
    writeText(refs.value, '--')
    refs.value.className = 'w-state futu-ratio'
    refs.value.setAttribute('aria-label', state === 'live' && summary ? 'No holdings' : 'Holdings unavailable')
    refs.rows.className = 'futu-holdings'
    refs.rows.innerHTML = ''
    writeText(refs.results, '')
    if (state === 'live') writeText(refs.detail, summary ? 'No holdings' : 'Invalid Futu data')
    else if (state === 'unconfigured') writeText(refs.detail, 'Not connected')
    else if (state === 'needs-auth') writeText(refs.detail, expanded ? 'Futu access required' : 'Access required')
    else if (state === 'unavailable') writeText(refs.detail, expanded ? 'Refresh to retry' : 'Unavailable')
    else writeText(refs.detail, 'Syncing')
    refs.detail.setAttribute('aria-label', refs.detail.textContent)
  }

  function mountHoldings(el, ctx, expanded = false) {
      el.dataset.expanded = String(expanded)
      el.innerHTML = `
        <div class="widget-signal futu-body odk-col ${expanded ? 'runtime-app futu-app' : ''}">
          ${expanded ? '<header class="reading-head"><h2>Daily return</h2><button class="button-pill button-secondary reading-refresh" type="button">Refresh</button></header>' : '<div class="futu-name widget-heading" id="futu-name">Holdings</div>'}
          <div class="w-state futu-ratio" id="futu-value" aria-label="Holdings unavailable">--</div>
          ${expanded ? `<div class="futu-toolbar">
            <label for="futu-search">Search holdings<input id="futu-search" class="app-search" type="search" spellcheck="false"></label>
            <label for="futu-order">Sort by<select id="futu-order">
              <option value="symbol">Symbol A–Z</option><option value="up-first">Up first</option>
              <option value="down-first">Down first</option>
            </select></label>
            <p id="futu-results" class="futu-results" role="status"></p>
          </div><div class="futu-columns" aria-hidden="true"><span>Symbol</span><span>Price</span><span>Today</span></div>` : ''}
          <ul class="futu-holdings" id="futu-rows" ${expanded ? 'tabindex="0" aria-label="Holdings"' : ''}></ul>
          <div class="futu-note" id="futu-detail" ${expanded ? 'role="status"' : 'role="note"'}>Syncing holdings</div>
        </div>`
      const refs = { value: el.querySelector('#futu-value'), detail: el.querySelector('#futu-detail'), rows: el.querySelector('#futu-rows') }
      let active = true
      ctx.trackCleanup?.(() => { active = false })
      if (expanded) {
        let hideScrollbar
        const showScrollbar = () => {
          refs.rows.dataset.scrolling = 'true'
          clearTimeout(hideScrollbar)
          hideScrollbar = setTimeout(() => { delete refs.rows.dataset.scrolling }, 900)
        }
        refs.rows.addEventListener('scroll', showScrollbar, { passive: true })
        ctx.trackCleanup?.(() => {
          clearTimeout(hideScrollbar)
          refs.rows.removeEventListener('scroll', showScrollbar)
          delete refs.rows.dataset.scrolling
        })
      }
      const refreshButton = expanded ? el.querySelector('.reading-refresh') : null
      let pending = false
      let refreshQueued = false
      let lastReading = null
      if (expanded) {
        refs.search = el.querySelector('#futu-search')
        refs.order = el.querySelector('#futu-order')
        refs.results = el.querySelector('#futu-results')
        const applyControls = () => {
          if (!active) return
          refs.rows.scrollTop = 0
          render(el, refs, lastReading)
        }
        refs.search.addEventListener('input', applyControls)
        refs.order.addEventListener('change', applyControls)
        ctx.trackCleanup?.(() => {
          refs.search.removeEventListener('input', applyControls)
          refs.order.removeEventListener('change', applyControls)
        })
      }
      render(el, refs, null)
      const refresh = async ({ invalidate = false } = {}) => {
        if (!active) return
        if (pending) { if (invalidate) refreshQueued = true; return }
        pending = true
        refreshQueued = false
        if (refreshButton) refreshButton.disabled = true
        try {
          const reading = root.odkPlatform?.getFutuHoldings
            ? await root.odkPlatform.getFutuHoldings({ service: 'futu-poller' }) : { state: 'unconfigured' }
          if (!active || refreshQueued) return
          lastReading = reading
          render(el, refs, reading)
        } catch {
          if (!active || refreshQueued) return
          lastReading = { ...lastReading, state: 'unavailable' }
          render(el, refs, lastReading)
        } finally {
          pending = false
          if (active && refreshButton) refreshButton.disabled = false
          if (active && refreshQueued) void refresh()
        }
      }
      refreshButton?.addEventListener('click', refresh)
      const unsubscribe = root.odkPlatform?.onDataChanged?.(ids => {
        if (ids?.includes('futu-poller')) void refresh({ invalidate: true })
      })
      if (typeof unsubscribe === 'function') ctx.trackCleanup?.(unsubscribe)
      refresh()
      const refit = () => { if (active) fitValue(el.querySelector('#futu-value')) }
      let refitQueued = false
      const relayout = () => { if (!active) return; if (lastReading) render(el, refs, lastReading); else refit() }
      const queueRefit = () => {
        if (refitQueued) return
        if (typeof requestAnimationFrame !== 'function') { relayout(); return }
        refitQueued = true
        requestAnimationFrame(() => { refitQueued = false; relayout() })
      }
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(queueRefit)
        observer.observe(el)
        ctx.trackCleanup?.(() => observer.disconnect())
      }
      if (typeof document !== 'undefined' && document.fonts?.ready?.then) {
        document.fonts.ready.then(queueRefit).catch(() => {})
        document.fonts.addEventListener?.('loadingdone', queueRefit)
        ctx.trackCleanup?.(() => document.fonts.removeEventListener?.('loadingdone', queueRefit))
      }
      if (typeof document !== 'undefined') {
        const themeObserver = typeof MutationObserver === 'function' ? new MutationObserver(queueRefit) : null
        themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
        const stylesheetLoaded = event => { if (event.target?.tagName === 'LINK' && event.target.rel === 'stylesheet') queueRefit() }
        document.addEventListener('load', stylesheetLoaded, true)
        ctx.trackCleanup?.(() => {
          themeObserver?.disconnect()
          document.removeEventListener('load', stylesheetLoaded, true)
        })
      }
      let tickCount = 0
      ctx.onTick(() => {
        tickCount = (tickCount + 1) % REFRESH_EVERY_TICKS
        if (tickCount === 1) refresh()
      })
  }

  root.odkPlugins.register({
    id: 'odk.tile.futu',
    manifest: { schemaVersion: 1 },
    kind: 'tile',
    css: 'plugins/futu.css',
    app: 'Futu holdings',
    state: 'Syncing',
    interaction: 'display-only',
    opensApp: 'futu',
    mount: mountHoldings,
  })
  root.odkPlugins.register({
    id: 'odk.app.futu', manifest: { schemaVersion: 1 }, kind: 'app', appId: 'futu',
    app: 'Futu holdings', name: 'Futu holdings', appKind: 'ui', source: 'builtin', capabilities: [],
    css: 'plugins/futu.css',
    mount(el, ctx) { mountHoldings(el, ctx, true) },
  })
})(typeof window !== 'undefined' ? window : globalThis)
