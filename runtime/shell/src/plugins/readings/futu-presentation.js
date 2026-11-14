;(function (root, create) {
  const value = create()
  if (typeof module === 'object' && module.exports) module.exports = value
  else root.odkFutuPresentation = value.projectFutuPresentation
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict'

function finiteNumber(raw) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

function direction(value) {
  if (value === null) return null
  return value > 0 ? 'up' : value < 0 ? 'down' : 'flat'
}

function summarize(snapshot) {
  if (!Array.isArray(snapshot?.positions)) return null
  const positions = snapshot.positions.filter(position => typeof position?.code === 'string' && position.code.trim())
  const currencies = new Set(Object.keys(snapshot.totals?.dayByCcy || {}))
  for (const position of positions) {
    if (typeof position.currency === 'string' && position.currency) currencies.add(position.currency)
  }
  const hasHoldings = positions.length > 0
  const mixedCurrencies = hasHoldings && currencies.size > 1
  const todayRatio = hasHoldings && !mixedCurrencies ? finiteNumber(snapshot.totals?.plRatio) : null
  return { positions, todayRatio, summary: { todayDirection: direction(todayRatio), hasHoldings, mixedCurrencies } }
}

// This pure projection is shared by built-in displays and the host-owned display bridge.
function projectFutuPresentation(reading) {
  if (reading?.summary && Array.isArray(reading.positions) && !reading.snapshot) return reading
  const state = reading?.state || 'unavailable'
  const result = { state, ...(typeof reading?.service === 'string' ? { service: reading.service } : {}),
    ...(Number.isFinite(reading?.updatedAt) ? { updatedAt: reading.updatedAt } : {}) }
  if (state !== 'live' && state !== 'unavailable') return result
  const portfolio = summarize(reading?.snapshot)
  if (!portfolio) return result
  const positions = portfolio.positions.map(({ code, name, price, dayRatio }) => {
    const quote = finiteNumber(price)
    const ratio = finiteNumber(dayRatio)
    return {
      code, ...(typeof name === 'string' ? { name } : {}), price: quote > 0 ? quote : null,
      dayRatio: ratio, todayDirection: direction(ratio),
    }
  })
  return { ...result, summary: portfolio.summary, todayRatio: portfolio.todayRatio, positions }
}

  return { finiteNumber, summarize, projectFutuPresentation }
})
