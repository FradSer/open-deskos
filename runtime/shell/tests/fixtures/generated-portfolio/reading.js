const portfolio = (() => {
  const labels = new Map([['up', 'Up'], ['down', 'Down'], ['flat', 'Flat']])
  const unavailableStates = new Set(['empty', 'stale', 'unavailable', 'unauthorized', 'unconfigured', 'malformed', 'error'])

  function normalizeSummary(result) {
    if (!result?.ok) return { state: result?.error === 'data-not-granted' ? 'unauthorized' : 'unavailable' }
    const reading = result.reading
    if (reading?.state !== 'live') return { state: unavailableStates.has(reading?.state) ? reading.state : 'malformed' }

    const value = reading.value
    if (typeof value?.hasHoldings !== 'boolean' || typeof value.mixedCurrencies !== 'boolean'
        || Object.keys(value).some(key => !['todayDirection', 'hasHoldings', 'mixedCurrencies'].includes(key))) return { state: 'malformed' }
    const direction = value.todayDirection ?? null
    if ((direction !== null && (!labels.has(direction) || !value.hasHoldings || value.mixedCurrencies))
        || (value.mixedCurrencies && !value.hasHoldings)) return { state: 'malformed' }
    return {
      state: 'live',
      measuredAt: reading.measuredAt ?? reading.updatedAt,
      direction,
      values: {
        direction: labels.get(direction) ?? (value.hasHoldings ? 'Unavailable' : 'Empty'),
        detail: value.mixedCurrencies ? 'Mixed currencies' : value.hasHoldings ? 'Holdings present' : 'No holdings',
      },
    }
  }

  function observe(paint, { setBusy = () => {}, normalize = normalizeSummary } = {}) {
    let timer, closed = false, busy = false, previous
    async function check() {
      if (closed || busy) return
      clearTimeout(timer)
      busy = true
      setBusy(true)
      try {
        let result
        try { result = await window.odkPackageData?.read(portfolioReadingId) } catch { /* Treat bridge loss as unavailable. */ }
        if (closed) return
        const reading = normalize(result)
        const key = JSON.stringify(reading)
        if (key !== previous) {
          paint(reading)
          previous = key
        }
      } finally {
        busy = false
        if (!closed) {
          setBusy(false)
          timer = setTimeout(check, 3000)
        }
      }
    }
    addEventListener('pagehide', () => { closed = true; clearTimeout(timer) }, { once: true })
    void check()
    return check
  }

  return Object.freeze({ observe })
})()
