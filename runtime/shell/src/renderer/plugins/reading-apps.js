;(function (root) {
  'use strict'

  function register(id, name, load, render) {
    root.odkPlugins.register({
      id: `odk.app.${id}`, manifest: { schemaVersion: 1 }, kind: 'app', appId: id,
      app: name, name, appKind: 'ui', source: 'builtin', capabilities: [],
      css: 'plugins/reading-apps.css',
      mount(el, ctx) {
        const tapToRefresh = id === 'weread'
        const header = tapToRefresh ? `<h2 class="sr-only">${name}</h2>` : `<header class="reading-head"><h2 class="sr-only">${name}</h2><button class="button-pill button-secondary reading-refresh" type="button">Refresh</button></header>`
        el.innerHTML = `<section class="runtime-app reading-app ${id}-app${tapToRefresh ? ' w-weread' : ''}">${header}<p class="reading-status app-detail" role="status"></p><div class="reading-content"></div></section>`
        const surface = el.querySelector('.reading-app')
        const status = el.querySelector('.reading-status')
        const content = el.querySelector('.reading-content')
        if (id === 'weread') content.classList.add('weread-copy')
        let viewport, pagination, previous, next, pageNumber
        let page = 0
        let pages = 1
        let pageWidth = 0
        let released = false
        if (tapToRefresh) {
          viewport = node('div', '', 'weread-page-viewport')
          content.replaceWith(viewport)
          viewport.append(content)
          pagination = node('nav', '', 'weread-pagination')
          pagination.hidden = true
          pagination.setAttribute('aria-label', 'Reading pages')
          previous = node('button', 'Previous', 'button-pill button-secondary')
          next = node('button', 'Next', 'button-pill button-secondary')
          previous.type = next.type = 'button'
          previous.setAttribute('aria-label', 'Previous reading page')
          next.setAttribute('aria-label', 'Next reading page')
          pageNumber = node('span', '', 'weread-page-number')
          pageNumber.setAttribute('role', 'status')
          pageNumber.setAttribute('aria-live', 'polite')
          pagination.append(previous, pageNumber, next)
          surface.append(pagination)
        }
        const showPage = index => {
          if (released) return
          page = Math.max(0, Math.min(pages - 1, index))
          content.style.transform = `translateX(${-page * pageWidth}px)`
          const focused = document.activeElement
          previous.disabled = page === 0
          next.disabled = page === pages - 1
          if ((focused === previous && previous.disabled) || (focused === next && next.disabled)) surface.focus({ preventScroll: true })
          pageNumber.textContent = `Page ${page + 1} of ${pages}`
        }
        const revealReadingFocus = focused => {
          if (released || pages === 1 || !pageWidth || !focused?.closest('.weread-text, .weread-foot') || !content.contains(focused)) return
          const bounds = viewport.getBoundingClientRect()
          const rects = [...focused.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
          if (rects.some(rect => rect.left < bounds.right && rect.right > bounds.left && rect.top < bounds.bottom && rect.bottom > bounds.top)) return
          if (rects.length) showPage(Math.floor((rects[0].left - content.getBoundingClientRect().left + 1) / pageWidth))
        }
        const refreshButton = el.querySelector('.reading-refresh')
        let pending = false
        let readingKey
        let observer
        ctx.trackCleanup(() => { released = true })
        const fit = () => {
          if (released || !tapToRefresh || !viewport.clientWidth || !viewport.clientHeight) return
          surface.classList.remove('weread-paginated')
          pagination.hidden = true
          content.style.transform = ''
          root.odkWeReadTypography.fit(surface, content, content.querySelector('.weread-text'), content.querySelector('.weread-foot'), { expanded: true })
          if (content.scrollHeight > viewport.clientHeight + 1) {
            pagination.hidden = false
            surface.classList.add('weread-paginated')
            pageWidth = viewport.clientWidth
            content.style.columnWidth = `${pageWidth}px`
            pages = Math.max(1, Math.round(content.scrollWidth / pageWidth))
          } else pages = 1
          showPage(page)
          revealReadingFocus(document.activeElement)
        }
        if (tapToRefresh && typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(fit)
          observer.observe(viewport)
          ctx.trackCleanup(() => observer.disconnect())
        }
        const fitAfterFonts = () => { fit() }
        if (tapToRefresh && document.fonts) {
          document.fonts.ready.then(fitAfterFonts).catch(() => {})
          document.fonts.addEventListener('loadingdone', fitAfterFonts)
          ctx.trackCleanup(() => document.fonts.removeEventListener('loadingdone', fitAfterFonts))
        }
        const refresh = async (force = false) => {
          if (released || pending) return
          pending = true
          if (refreshButton) refreshButton.disabled = true
          surface.setAttribute('aria-busy', 'true')
          const previousStatus = status.textContent
          status.classList.toggle('sr-only', tapToRefresh && !!content.querySelector('.weread-text'))
          status.textContent = 'Refreshing'
          try {
            const snapshot = await load(force)
            if (released) return
            const oldText = content.textContent
            const highlight = snapshot?.highlight
            const nextKey = tapToRefresh ? JSON.stringify([snapshot?.status, highlight?.markText, highlight?.title, highlight?.author, highlight?.createTime, highlight?.cover]) : undefined
            if (!tapToRefresh || nextKey !== readingKey) {
              render(content, status, snapshot)
              readingKey = nextKey
            } else status.textContent = previousStatus
            if (observer) {
              observer.disconnect()
              observer.observe(viewport)
              const foot = content.querySelector('.weread-foot')
              if (foot) observer.observe(foot)
            }
            if (tapToRefresh && oldText !== content.textContent) page = 0
            if (tapToRefresh) status.textContent = status.textContent.replaceAll('select Refresh', 'click the reading').replaceAll('Select Refresh', 'Click the reading')
          } catch {
            if (!released) status.textContent = tapToRefresh ? 'Source unavailable. Click the reading to try again.' : 'Source unavailable. Select Refresh to try again.'
          } finally {
            pending = false
            if (!released) {
              if (refreshButton) refreshButton.disabled = false
              status.classList.remove('sr-only')
              surface.setAttribute('aria-busy', 'false')
              fit()
            }
          }
        }
        if (tapToRefresh) {
          surface.tabIndex = 0
          surface.setAttribute('role', 'region')
          surface.setAttribute('aria-label', 'WeRead. Click or press Enter to refresh.')
          surface.setAttribute('aria-keyshortcuts', 'Enter Space PageDown PageUp Home End')
          previous.addEventListener('click', event => { event.stopPropagation(); showPage(page - 1) })
          next.addEventListener('click', event => { event.stopPropagation(); showPage(page + 1) })
          surface.addEventListener('focusin', event => revealReadingFocus(event.target))
          surface.addEventListener('load', fit, true)
          let theme = document.documentElement?.dataset.theme
          ctx.onTick(() => {
            const current = document.documentElement?.dataset.theme
            if (current !== theme) { theme = current; fit() }
          })
          surface.addEventListener('click', event => {
            if (event?.target?.closest('.weread-pagination')) return
            if (root.getSelection?.()?.isCollapsed === false) return
            refresh()
          })
          surface.addEventListener('keydown', event => {
            const navigation = { PageDown: page + 1, PageUp: page - 1, Home: 0, End: pages - 1 }
            if (event.key in navigation && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
              event.preventDefault()
              event.stopPropagation()
              showPage(navigation[event.key])
              return
            }
            if (event.target !== surface || event.repeat || !['Enter', ' '].includes(event.key)) return
            event.preventDefault()
            event.stopPropagation()
            refresh()
          })
        } else refreshButton.addEventListener('click', () => refresh(true))
        refresh(true)
        if (!tapToRefresh) {
          let ticks = 0
          ctx.onTick(() => { if (++ticks % 30 === 0) refresh() })
        }
      },
    })
  }

  function node(tag, text, className = '') {
    const el = document.createElement(tag)
    el.className = className
    el.textContent = text
    return el
  }
  const value = (reading, unit = '') => Number.isFinite(reading) ? `${reading}${unit}` : '--'
  function readingStatus(snapshot, available, source) {
    if (snapshot?.status === 'unconfigured') return `Connect ${source}, then select Refresh.`
    if (snapshot?.status === 'needs-auth') return `Renew ${source} authorization, then select Refresh.`
    if (snapshot?.status === 'live' && available) return ''
    if (available) return 'Showing the previous reading. Select Refresh to try again.'
    return 'Reading unavailable or incomplete. Select Refresh to try again.'
  }
  function values(entries, className = 'reading-values') {
    const list = document.createElement('dl')
    list.className = className
    for (const [label, reading] of entries) {
      const row = document.createElement('div')
      row.append(node('dt', label), node('dd', reading))
      list.append(row)
    }
    return list
  }

  const forecastDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  function weatherForecast(snapshot) {
    if (!['live', 'stale'].includes(snapshot?.status) || !Array.isArray(snapshot.forecast)) return null
    const list = node('ul', '', 'weather-forecast-days')
    for (const day of snapshot.forecast.slice(0, 3)) {
      if (typeof day?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)
        || typeof day.condition !== 'string' || !Number.isFinite(day.low) || !Number.isFinite(day.high)) continue
      const date = new Date(`${day.date}T00:00:00Z`)
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day.date) continue
      const time = node('time', forecastDate.format(date))
      time.dateTime = day.date
      const row = node('li', '', 'weather-forecast-day')
      row.append(time, node('span', day.condition, 'weather-forecast-condition'),
        node('span', `Low ${day.low}° · High ${day.high}°`, 'weather-forecast-range'))
      list.append(row)
    }
    if (!list.children.length) return null
    const forecast = node('section', '', 'weather-forecast')
    forecast.append(node('h3', snapshot.status === 'stale' ? 'Previous forecast' : 'Daily forecast'), list)
    return forecast
  }

  register('weather', 'Weather', force => root.odkPlatform.getWeatherStatus({ force }), (content, status, snapshot) => {
    const current = snapshot?.current
    status.textContent = readingStatus(snapshot, Number.isFinite(current?.temperature), 'the weather source')
    const hero = node('section', '', 'weather-hero')
    hero.append(node('h3', snapshot?.place || 'Location not configured', 'weather-place'),
      node('p', value(current?.temperature, current?.unit || ''), 'weather-reading'),
      node('p', current?.condition || 'No weather reading', 'weather-condition'))
    const range = values([['Low', value(snapshot?.daily?.low, '°')], ['High', value(snapshot?.daily?.high, '°')]], 'reading-values weather-range')
    content.replaceChildren(hero, weatherForecast(snapshot) || range)
  })

  register('hydra', 'Hydra plants', () => root.odkPlatform.getHydraStatus(), (content, status, snapshot) => {
    status.textContent = !snapshot?.configured ? 'Not configured' : !snapshot.connected ? 'Waiting for sensors' : snapshot.mainOnline === false ? 'Offline. Waiting for the controller.' : snapshot.env?.stale ? 'Stale environment readings' : ''
    const env = snapshot?.env
    const controllerOnline = snapshot?.configured === true && snapshot.connected === true && snapshot.mainOnline !== false
    const plants = (Array.isArray(snapshot?.nodes) ? snapshot.nodes : []).map(plant => {
      if (plant.online === false) return [`Plant ${plant.id}`, 'Offline']
      const nodeStale = !controllerOnline || plant.stale
      const moisture = value(plant.soilPercent, '%')
      const soilStale = moisture !== '--' && (nodeStale || plant.soilStale)
      return [`Plant ${plant.id}`, `${soilStale ? 'Stale: ' : ''}${moisture}${plant.pump && !nodeStale ? ' · Watering' : ''}`]
    })
    const environment = values([['Temperature', value(env?.tempC, '°C')], ['Humidity', value(env?.humidity, '%')],
      ['Pressure', value(env?.pressureHpa, ' hPa')], ['Light', value(env?.lux, ' lx')]], 'reading-values environment-readings')
    content.replaceChildren(values(plants, 'reading-values plant-readings'), environment)
  })

  register('weread', 'WeRead', () => root.odkPlatform.getWeReadHighlight(), (content, status, snapshot) => {
    const highlight = snapshot?.highlight
    const available = typeof highlight?.markText === 'string' && highlight.markText.trim().length > 0
    status.textContent = readingStatus(snapshot, available, 'WeRead')
    if (!available) { content.replaceChildren(node('p', 'No highlights available', 'app-detail')); return }
    const quote = node('blockquote', highlight.markText || '', 'reading-excerpt weread-text')
    quote.tabIndex = 0
    quote.setAttribute('role', 'region')
    quote.setAttribute('aria-label', 'Highlight excerpt')
    const title = node('h3', String(highlight.title || 'WeRead').replace(/^[\s《〈【『]+|[\s》〉】』]+$/g, '').trim() || 'WeRead', 'reading-book-title weread-title')
    const author = node('p', highlight.author || '', 'weread-author')
    const metadata = document.createElement('div')
    metadata.className = 'reading-book-meta weread-meta'
    metadata.append(title, author)
    if (highlight.createTime) {
      const date = new Date(highlight.createTime < 1e12 ? highlight.createTime * 1000 : highlight.createTime)
      if (Number.isFinite(date.getTime())) {
        const time = node('time', new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date), 'weread-date')
        time.dateTime = date.toISOString()
        metadata.append(time)
      }
    }
    const book = document.createElement('footer')
    book.className = 'reading-book weread-foot'
    book.tabIndex = 0
    book.setAttribute('aria-label', 'Book details')
    book.append(metadata)
    const wrap = node('div', '', 'weread-cover-wrap')
    wrap.hidden = typeof highlight.cover !== 'string' || !highlight.cover.startsWith('data:image/')
    book.append(wrap)
    if (!wrap.hidden) {
      const cover = document.createElement('img')
      cover.className = 'reading-book-cover weread-cover'
      cover.alt = ''
      cover.addEventListener('error', () => { wrap.hidden = true }, { once: true })
      cover.src = highlight.cover
      wrap.append(cover)
    }
    content.replaceChildren(quote, book)
  })

})(typeof window !== 'undefined' ? window : globalThis)
