(() => {
  function mount(root, { label, formatValue = String, formatAxisValue }) {
    if (!root || typeof label !== 'string' || !label.trim() || typeof formatValue !== 'function'
        || (formatAxisValue !== undefined && typeof formatAxisValue !== 'function')) {
      throw new TypeError('A trend requires a root, label and value formatter')
    }

    const plot = document.createElement('div')
    plot.className = 'odk-trend-plot'
    plot.setAttribute('aria-hidden', 'true')
    const latest = document.createElement('div')
    latest.className = 'odk-trend-latest'
    latest.setAttribute('role', 'status')
    root.append(plot, latest)

    let chart
    let data
    let drawnData
    let drawnTheme
    let disposed = false

    function announce(text) {
      if (latest.textContent !== text) latest.textContent = text
    }

    function removePlot() {
      chart?.destroy()
      chart = undefined
      drawnData = undefined
      drawnTheme = undefined
      plot.replaceChildren()
      plot.hidden = true
    }

    function render() {
      if (disposed || !data || data[0].length < 2 || typeof window.uPlot !== 'function') return
      const width = root.clientWidth
      if (width < 32) return
      const height = Math.max(112, Math.min(220, Math.round(width * 0.36)))
      const style = window.getComputedStyle(root)
      const accent = style.getPropertyValue('--odk-primary').trim()
        || style.getPropertyValue('--primary').trim() || '#597eb6'
      const ink = style.getPropertyValue('--odk-secondary-strong').trim()
        || style.getPropertyValue('--muted-foreground').trim() || '#747985'
      const grid = style.getPropertyValue('--odk-stroke').trim()
        || style.getPropertyValue('--border').trim() || '#c1c5cf'
      const strokeWidth = Number(style.getPropertyValue('--odk-graphic-stroke-width')) || 2
      const theme = [accent, ink, grid, strokeWidth].join('|')

      try {
        if (theme !== drawnTheme) removePlot()
        if (!chart) {
          plot.hidden = false
          chart = new window.uPlot({
            width,
            height,
            legend: { show: false },
            cursor: { show: false },
            scales: { x: { time: true } },
            hooks: { draw: [({ bbox, ctx }) => {
              const ratio = window.uPlot.pxRatio
              window.odkAppearanceGraphics?.setRegion(ctx.canvas, {
                x: bbox.left / ratio, y: bbox.top / ratio, width: bbox.width / ratio, height: bbox.height / ratio,
              })
            }] },
            series: [{}, { label, stroke: accent, width: strokeWidth, points: { show: false } }],
            axes: [
              { stroke: ink, grid: { stroke: grid }, ticks: { stroke: grid }, size: 26 },
              {
                stroke: ink, grid: { stroke: grid }, ticks: { stroke: grid }, size: 52,
                ...(formatAxisValue ? { values: (_chart, values) => values.map(value => formatAxisValue(value)) } : {}),
              },
            ],
          }, data, plot)
        } else {
          if (drawnData !== data) chart.setData(data)
          if (chart.width !== width || chart.height !== height) chart.setSize({ width, height })
        }
        drawnData = data
        drawnTheme = theme
      } catch {
        removePlot()
      }
    }

    function clear() {
      if (disposed) return
      data = undefined
      removePlot()
      announce(`${label}: unavailable`)
    }

    function set(points) {
      if (disposed) return false
      if (!Array.isArray(points) || points.length === 0) {
        clear()
        return false
      }

      const seconds = []
      const values = []
      let previous = -Infinity
      for (const point of points) {
        const at = point?.at
        const value = point?.value
        const second = at / 1000
        if (!Number.isFinite(at) || Math.abs(at) > 8.64e15 || second <= previous || !Number.isFinite(value)) {
          clear()
          return false
        }
        seconds.push(second)
        values.push(value)
        previous = second
      }
      const point = points[points.length - 1]
      let formatted = String(values[values.length - 1])
      try {
        formatted = String(formatValue(values[values.length - 1]))
      } catch {
        // Keep the numeric value accessible if the formatter fails.
      }
      announce(`${label}: ${formatted} · ${new Date(point.at).toLocaleString()}`)
      data = [seconds, values]
      if (seconds.length === 1) removePlot()
      render()
      return true
    }

    const resizeObserver = typeof window.ResizeObserver === 'function'
      ? new window.ResizeObserver(render) : undefined
    if (resizeObserver) resizeObserver.observe(root)
    else window.addEventListener('resize', render)
    const themeObserver = typeof window.MutationObserver === 'function'
      ? new window.MutationObserver(render) : undefined
    const themeOptions = { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] }
    themeObserver?.observe(document.documentElement, themeOptions)
    if (root !== document.documentElement) themeObserver?.observe(root, themeOptions)

    function dispose() {
      if (disposed) return
      clear()
      disposed = true
      resizeObserver?.disconnect()
      if (!resizeObserver) window.removeEventListener('resize', render)
      themeObserver?.disconnect()
      plot.remove()
      latest.remove()
    }

    clear()
    return { set, clear, dispose }
  }

  window.odkTrend = { mount }
})()
