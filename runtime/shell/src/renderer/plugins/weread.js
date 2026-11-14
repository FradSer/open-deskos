;
(function (root) {
  'use strict'

  root.odkPlugins.register({
    id: 'odk.tile.weread',
    manifest: { schemaVersion: 1, minCell: 186 },
    kind: 'tile',
    css: 'plugins/weread.css',
    app: 'WeRead',
    state: 'Loading',
    interaction: 'display-only',
    opensApp: 'weread',
    mount(el, ctx) {
      el.innerHTML = `
        <div class="widget-signal weread-body odk-col">
          <div class="weread-content">
            <div class="weread-copy">
              <p class="weread-text" role="region" aria-label="Highlight excerpt">Loading highlights…</p>
              <div class="weread-foot">
                <div class="weread-meta">
                  <strong class="weread-title">Loading</strong>
                  <span class="weread-author" hidden></span>
                  <span class="weread-date" hidden></span>
                </div>
                <div class="weread-cover-wrap" hidden>
                  <canvas class="weread-cover" data-odk-graphic="media"></canvas>
                </div>
              </div>
            </div>
          </div>
        </div>`
      const body = el.querySelector('.weread-body')
      const coverWrap = el.querySelector('.weread-cover-wrap')
      const cover = el.querySelector('.weread-cover')
      const copy = el.querySelector('.weread-copy')
      const textEl = () => el.querySelector('.weread-text')
      const footEl = () => el.querySelector('.weread-foot')
      let active = true
      let resizeObserver
      let fitFrame = null
      let currentImage = null
      let decoded = false
      let paintedWidth = 0
      const releaseImage = () => {
        decoded = false
        paintedWidth = 0
        if (!currentImage) return
        currentImage.onload = null
        currentImage.onerror = null
        currentImage.src = ''
        currentImage = null
      }
      ctx.trackCleanup(() => {
        active = false
        releaseImage()
        if (fitFrame !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(fitFrame)
          fitFrame = null
        }
        resizeObserver?.disconnect()
      })
      const stripBrackets = (value) => String(value || '').replace(/^[\s《〈【『]+|[\s》〉】』]+$/g, '').trim()
      const formatDate = (createTime) => {
        if (!createTime) return ''
        const ms = createTime < 1e12 ? createTime * 1000 : createTime
        const at = new Date(ms)
        if (Number.isNaN(at.getTime())) return ''
        const pad = (n) => String(n).padStart(2, '0')
        return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
      }
      const fitText = (text) => {
        if (!active) return
        const foot = footEl()
        if (!el || !copy || !text || !foot) return
        root.odkWeReadTypography.fit(el, copy, text, foot)
        text.tabIndex = text.scrollHeight > text.clientHeight + 1 ? 0 : -1
      }
      textEl().addEventListener('keydown', event => {
        if (!active) return
        const text = textEl()
        if (text.scrollHeight > text.clientHeight + 1 && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) {
          // Keep excerpt navigation inside its scroll region on every Host.
          event.stopPropagation()
          if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault()
            text.scrollTop = event.key === 'Home' ? 0 : text.scrollHeight
          }
        }
      })
      const scheduleFit = () => {
        if (!active) return
        const text = textEl()
        fitText(text)
        if (fitFrame === null && typeof requestAnimationFrame === 'function') {
          fitFrame = requestAnimationFrame(() => {
            fitFrame = null
            if (active) fitText(textEl())
          })
        }
      }
      const observeResize = () => {
        if (typeof ResizeObserver === 'undefined' || !el) return
        resizeObserver = new ResizeObserver(() => {
          if (!active) return
          paintCover()
          fitText(textEl())
        })
        resizeObserver.observe(el)
        resizeObserver.observe(coverWrap)
      }
      let currentCoverSrc = ''
      const paintCover = () => {
        if (!decoded) return
        const naturalW = currentImage.naturalWidth || 250
        const naturalH = currentImage.naturalHeight || 346
        const width = Math.max(1, Math.round(coverWrap.clientWidth || 168))
        if (width === paintedWidth) return
        paintedWidth = width
        cover.width = width
        cover.height = Math.max(1, Math.round(width * naturalH / naturalW))
        cover.style.aspectRatio = `${naturalW} / ${naturalH}`
        const paint = cover.getContext('2d')
        paint.imageSmoothingEnabled = true
        paint.imageSmoothingQuality = 'high'
        paint.drawImage(currentImage, 0, 0, cover.width, cover.height)
      }
      const drawCover = () => {
        releaseImage()
        if (!currentCoverSrc) {
          coverWrap.hidden = true
          fitText(textEl())
          return
        }
        const img = new Image()
        currentImage = img
        img.onload = () => {
          if (!active || currentImage !== img) return
          decoded = true
          coverWrap.hidden = false
          paintCover()
          fitText(textEl())
        }
        img.onerror = () => {
          if (!active || currentImage !== img) return
          releaseImage()
          coverWrap.hidden = true
          fitText(textEl())
        }
        img.src = currentCoverSrc
      }
      const render = (state) => {
        if (!active) return
        const title = el.querySelector('.weread-title')
        const text = textEl()
        const author = el.querySelector('.weread-author')
        const date = el.querySelector('.weread-date')
        if (!title || !text || !author || !date) return
        const highlight = state.highlight
        body.classList.toggle('weread-unconfigured', state.status === 'unconfigured')
        const newCover = highlight?.cover || ''
        if (newCover !== currentCoverSrc || (newCover && !currentImage)) {
          currentCoverSrc = newCover
          drawCover()
        }
        if (state.status === 'unconfigured') {
          title.textContent = 'Connect WeRead'
          author.textContent = ''
          date.textContent = ''
          text.textContent = 'Connect WeRead, then open to refresh.'
        } else if (highlight) {
          title.textContent = stripBrackets(highlight.title) || 'WeRead'
          author.textContent = highlight.author || ''
          date.textContent = formatDate(highlight.createTime)
          text.textContent = highlight.markText
        } else {
          title.textContent = state.status === 'error' ? 'Sync unavailable' : 'No highlights'
          author.textContent = ''
          date.textContent = ''
          text.textContent = state.status === 'error' ? 'Open WeRead and click the reading.' : 'Save a highlight in WeRead.'
        }
        title.title = title.textContent
        author.hidden = !author.textContent
        date.hidden = !date.textContent
        scheduleFit()
      }
      const refresh = () => {
        if (!active) return
        return root.odkPlatform?.getWeReadHighlight?.().then(render).catch(() => render({ status: 'error', error: 'Sync failed' }))
      }
      observeResize()
      refresh()
      let tickCount = 0
      ctx.onTick(() => {
        if (!active) return
        scheduleFit()
        tickCount = (tickCount + 1) % 60
        if (tickCount === 1) refresh()
      })
    },
  })
})(typeof window !== 'undefined' ? window : globalThis)
