const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { projectFutuPresentation } = require('../src/plugins/readings/futu')
const root = path.resolve(__dirname, '..')
app.commandLine.appendSwitch('ozone-platform', 'headless')
app.disableHardwareAcceleration()
// The host decides where a temporary directory lives, so this gate runs on the
// reference host and on a Windows host alike.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-futu-style-'))
app.setPath('userData', userData)
// A Windows host can still hold a lock on a profile directory at exit, and a
// failed cleanup must not become a dialog on the owner's screen: the run has
// already reported by then.
app.on('will-quit', () => { try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* the temporary profile outlives the run */ } })
const timer = setTimeout(() => app.exit(1), 30000)

// Use synthetic prices and daily returns that exercise the narrow Cell.
const POSITIONS = [{ code: 'US.TQQQ', price: 1234.56, dayRatio: -0.1236 }, { code: 'US.TSLA', price: 369.48, dayRatio: -0.0071 }, { code: 'US.VOO', price: 26.75, dayRatio: -0.0169 }]
// The narrow cell is the one a 1280x776 handheld computes and the wide cell is the
// one a 1920x1280 reference host computes. Nothing in the tile may know which is
// which: the layout follows the cell it is rendered in.
const sample = (state, positions = POSITIONS) => projectFutuPresentation({
  state, updatedAt: Date.now(), snapshot: { totals: { plRatio: -0.0153 }, positions },
})
const NARROW_CELL = 186
const WIDE_CELL = 340
const THEMES = ['instrument', 'pixel', 'border-beam', 'liquid-glass']

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1280, height: 776, webPreferences: { offscreen: true, backgroundThrottling: false } })
  await win.loadFile(path.join(root, 'src/renderer/index.html'))
  const result = await win.webContents.executeJavaScript(`(async () => {
    const ellipsized = (node) => node.scrollWidth > node.clientWidth + 1
    const rowsFor = host => [...host.querySelectorAll('.futu-holding:not([hidden])')]
    const fullyDrawn = row => {
      const bounds = row.getBoundingClientRect()
      return !ellipsized(row) && [...row.children].every(node => {
        const box = node.getBoundingClientRect()
        return !ellipsized(node) && node.offsetWidth > 0 && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1
      })
    }
    const cleanups = new WeakMap()
    const release = host => {
      for (const cleanup of cleanups.get(host)) cleanup()
      host.remove()
    }
    const mount = async (theme, cell, reading) => {
      document.documentElement.dataset.theme = theme
      await new Promise(resolve => setTimeout(resolve, 120))
      const host = document.createElement('div')
      host.className = 'widget widget-display-only w-futu'
      host.style.cssText = 'position:fixed;left:0;top:0;width:' + cell + 'px;height:' + cell + 'px;--cell-dim:' + cell + 'px;'
      document.body.append(host)
      window.odkPlatform = { getFutuHoldings: async () => reading }
      const callbacks = []
      cleanups.set(host, callbacks)
      window.odkPlugins.get('odk.tile.futu').mount(host, { onTick() {}, trackCleanup: action => callbacks.push(action) })
      await new Promise(resolve => setTimeout(resolve, 140))
      return host
    }
    const live = ${JSON.stringify(sample('live'))}
    const stale = ${JSON.stringify(sample('unavailable'))}

    // The existing contract: colors, one inset, containment, pixel spacing, and the
    // stale presentation, across sizes and states.
    const contract = []
    for (const theme of ${JSON.stringify(THEMES)}) {
      for (const size of [220, 360]) {
        for (const [kind, reading] of [['live', live], ['stale', stale]]) {
          const host = await mount(theme, size, reading)
          const value = host.querySelector('.futu-ratio')
          const pill = host.querySelector('.futu-pill')
          const note = host.querySelector('.futu-note')
          // A stale reading is deliberately neutral, whatever its direction: cached
          // holdings must not look live.
          const expected = getComputedStyle(host).getPropertyValue(reading.state === 'live' ? (reading.summary.todayDirection === 'up' ? '--odk-accent-green' : '--odk-accent-red') : '--odk-secondary-strong').trim()
          const probe = document.createElement('span'); probe.style.color = expected; host.append(probe)
          const color = getComputedStyle(probe).color; probe.remove()
          const captionProbe = document.createElement('span'); captionProbe.style.color = 'var(--odk-secondary-strong)'; host.append(captionProbe)
          const captionColor = getComputedStyle(captionProbe).color; captionProbe.remove()
          const rows = rowsFor(host)
          const list = host.querySelector('.futu-holdings')
          contract.push({
            theme, size, kind,
            completeRows: rows.length > 0 && (size !== 360 || rows.length === 3)
              && rows.every(row => row.querySelector('.futu-price').textContent && row.querySelector('.futu-pill').textContent.endsWith('%')),
            noClippedRow: rows.every(fullyDrawn) && list.scrollHeight <= list.clientHeight + 1,
            exactReturn: value.textContent === '-1.53%',
            singleInset: getComputedStyle(host.querySelector('.futu-body')).paddingLeft === '0px',
            readingColor: getComputedStyle(value).color === color,
            rowColor: getComputedStyle(pill).color === color,
            transparent: getComputedStyle(pill).backgroundColor === 'rgba(0, 0, 0, 0)',
            readable: parseFloat(getComputedStyle(note).fontSize) >= 18 && parseFloat(getComputedStyle(host.querySelector('.futu-name')).fontSize) >= (size === 360 ? 20 : 16) && parseFloat(getComputedStyle(pill).fontSize) >= (size === 360 ? 20 : 14) && getComputedStyle(note).color === captionColor,
            contained: !ellipsized(value) && host.scrollHeight <= host.clientHeight + 1,
            pixelSpacing: theme !== 'pixel' || getComputedStyle(value).letterSpacing === 'normal',
            staleLabelled: kind !== 'stale' || /Stale/.test(note.textContent),
          })
          release(host)
        }
      }
    }

    // Every Cell keeps complete symbols, prices, and daily returns.
    const geometry = []
    for (const theme of ${JSON.stringify(THEMES)}) {
      for (const [name, cell] of [['tiny', 150], ['narrow', ${NARROW_CELL}], ['wide', ${WIDE_CELL}]]) {
        const host = await mount(theme, cell, live)
        const rows = rowsFor(host)
        const row = rows[0]
        const list = host.querySelector('.futu-holdings')
        geometry.push({
          theme, name, cell,
          rowsContained: rows.every(fullyDrawn),
          moreInApp: rows.length === 3 || host.querySelector('.futu-note').textContent === 'More in App',
          visible: rows.length,
          holdingsFont: parseFloat(getComputedStyle(row).fontSize),
          primaryFont: parseFloat(getComputedStyle(host.querySelector('.futu-ratio')).fontSize),
          heightFits: host.scrollHeight <= host.clientHeight + 1 && list.scrollHeight <= list.clientHeight + 1,
          symbolText: row.querySelector('.futu-sym').textContent,
          priceText: row.querySelector('.futu-price').textContent,
          changeText: row.querySelector('.futu-pill').textContent,
          label: row.getAttribute('aria-label') || '',
        })
        release(host)
      }
    }

    const retained = await mount('pixel', 235, live)
    const switched = []
    for (const theme of ['instrument', 'pixel', 'liquid-glass']) {
      await window.odkTheme.set(theme)
      await document.fonts.ready
      await new Promise(resolve => setTimeout(resolve, 80))
      const list = retained.querySelector('.futu-holdings')
      switched.push({
        theme, complete: rowsFor(retained).every(fullyDrawn),
        primaryFits: !ellipsized(retained.querySelector('.futu-ratio')),
        contained: list.scrollHeight <= list.clientHeight + 1,
      })
    }
    release(retained)

    // Every reachable caption in the narrow cell renders whole.
    const captions = []
    for (const [state, reading] of Object.entries({
      live, empty: ${JSON.stringify(sample('live', []))},
      unconfigured: { state: 'unconfigured' }, needsAuth: { state: 'needs-auth' },
      unavailable: { state: 'unavailable' }, syncing: { state: 'syncing' },
    })) {
      const host = await mount('pixel', ${NARROW_CELL}, reading)
      const note = host.querySelector('.futu-note')
      captions.push({ state, text: note.textContent, ellipsized: ellipsized(note), font: parseFloat(getComputedStyle(note).fontSize) })
      release(host)
    }
    return { contract, geometry, captions, switched }
  })()`)
  for (const row of result.contract) {
    for (const key of ['completeRows', 'exactReturn', 'noClippedRow', 'singleInset', 'readingColor', 'rowColor', 'transparent', 'readable', 'contained', 'pixelSpacing', 'staleLabelled']) assert.equal(row[key], true, JSON.stringify({ ...row, failed: key }))
  }
  for (const row of result.geometry) {
    const where = JSON.stringify(row)
    assert.equal(row.rowsContained, true, where)
    assert.equal(row.moreInApp, true, where)
    assert.ok(row.visible > 0, where)
    assert.equal(row.heightFits, true, where)
    assert.equal(row.symbolText, 'TQQQ', where)
    assert.equal(row.priceText, '1234.56', where)
    assert.equal(row.changeText, '-12.36%', where)
    assert.equal(row.label, 'TQQQ, price 1234.56, today -12.36%', where)
    assert.ok(row.holdingsFont >= (row.name === 'wide' ? 20 : 14) && row.holdingsFont <= 24, where)
    if (row.cell >= NARROW_CELL) assert.ok(row.primaryFont >= 36 && row.primaryFont >= row.holdingsFont * 1.8, 'Aggregate remains primary: ' + where)
  }
  for (const theme of result.switched) {
    assert.ok(theme.complete && theme.contained && theme.primaryFits, JSON.stringify(theme))
  }
  for (const caption of result.captions) {
    const where = JSON.stringify(caption)
    assert.equal(caption.ellipsized, false, where)
    assert.equal(caption.font, 18, where)
    assert.ok(caption.text.length > 0, where)
  }
  console.log('FUTU_STYLE_PASS ' + result.contract.length + ' contract cases, ' + result.geometry.length + ' geometry cases, ' + result.captions.length + ' captions')
  win.destroy()
}).then(() => { clearTimeout(timer); app.exit(0) }).catch(error => { console.error(error); app.exit(1) })
