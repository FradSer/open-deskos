'use strict'

// Independent source implementation for controlled compatibility checks.
// Only the public reading projection is shared with the consumer.
const { createWereadReadings, getWereadHealth } = require('../../../src/plugins/readings/weread')
const path = require('node:path')

function source(options) {
  const { apiKey = process.env.WEREAD_API_KEY, fetchImpl = fetch, now = Date.now,
    random = Math.random, cacheFile, fsImpl = require('node:fs'), signal } = options
  const lifetime = new AbortController()
  const active = new Set()
  const cancel = () => lifetime.abort()
  if (signal?.aborted) cancel()
  else signal?.addEventListener('abort', cancel, { once: true })
  function track(pending) {
    active.add(pending)
    const release = () => active.delete(pending)
    void pending.then(release, release)
    return pending
  }
  let entries = []
  let synced = 0
  const synchronized = new Map()
  let previous = -1
  const books = []
  const visited = new Set()
  const covers = new Map()
  let current = { status: apiKey ? 'loading' : 'unconfigured', highlight: null, updatedAt: null }

  function choose() {
    if (!entries.length) return null
    const titles = [...new Set(entries.map(entry => entry.title))]
    if (titles.every(title => visited.has(title))) visited.clear()
    const remaining = titles.filter(title => !visited.has(title))
    const cooled = remaining.filter(title => !books.includes(title))
    const candidates = cooled.length ? cooled : remaining
    const title = candidates[Math.floor(random() * candidates.length)]
    let indices = entries.flatMap((entry, index) =>
      entry.title === title && index !== previous ? [index] : [])
    if (!indices.length) indices = entries.flatMap((entry, index) => entry.title === title ? [index] : [])
    previous = indices[Math.floor(random() * indices.length)]
    const entry = entries[previous]
    visited.add(title)
    const recent = books.indexOf(entry.title)
    if (recent >= 0) books.splice(recent, 1)
    books.push(entry.title)
    if (books.length > 4) books.shift()
    return entry
  }

  if (cacheFile) {
    try {
      const saved = JSON.parse(fsImpl.readFileSync(cacheFile, 'utf8'))
      if (saved.version === 2 && Array.isArray(saved.highlights)) {
        entries = saved.highlights.filter(entry => entry?.markText && entry?.title)
        synced = Number(saved.syncedAt) || 0
        for (const [id, time] of Object.entries(saved.bookSync || {})) if (Number.isFinite(time)) synchronized.set(id, time)
        if (entries.length) current = { status: 'live', highlight: choose(), updatedAt: now() }
      }
    } catch { /* Cache failure leaves the next refresh responsible for synchronization. */ }
  }

  function request(body) { return track(requestCurrent(body)) }
  async function requestCurrent(body) {
    lifetime.signal.throwIfAborted()
    const response = await fetchImpl('https://i.weread.qq.com/api/agent/gateway', {
      method: 'POST', signal: lifetime.signal, headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, skill_version: '1.0.5' }),
    })
    lifetime.signal.throwIfAborted()
    if (!response.ok) throw Error(`WeRead request failed (${response.status})`)
    const value = await response.json()
    lifetime.signal.throwIfAborted()
    if (value.errcode) throw Error(value.errmsg || `WeRead error (${value.errcode})`)
    return value
  }

  function cover(url) { return track(coverCurrent(url)) }
  async function coverCurrent(url) {
    if (lifetime.signal.aborted) return ''
    if (!url) return ''
    if (covers.has(url)) return covers.get(url)
    try {
      const response = await fetchImpl(url, { signal: lifetime.signal })
      if (lifetime.signal.aborted) return ''
      let type = (response.headers?.get?.('content-type') || 'image/jpeg').split(';')[0].trim()
      if (response.ok && (type.startsWith('image/') || type === 'application/octet-stream')) {
        const bytes = Buffer.from(await response.arrayBuffer())
        if (lifetime.signal.aborted) return ''
        if (bytes.length && bytes.length <= 1024 * 1024) {
          if (type === 'application/octet-stream') {
            const header = bytes.subarray(0, 12).toString('hex')
            type = header.startsWith('ffd8ff') ? 'image/jpeg'
              : header.startsWith('89504e470d0a1a0a') ? 'image/png'
                : /^(474946383761|474946383961)/.test(header) ? 'image/gif'
                  : header.startsWith('52494646') && header.slice(16) === '57454250' ? 'image/webp' : ''
            if (!type) return ''
          }
          const value = `data:${type};base64,${bytes.toString('base64')}`
          if (covers.size >= 40) covers.clear()
          covers.set(url, value)
          return value
        }
      }
    } catch { /* Hidden covers remain eligible for retry. */ }
    return ''
  }

  async function refreshCurrent() {
    if (lifetime.signal.aborted) return current
    if (!apiKey) {
      const retained = entries[previous]
      if (retained && current.highlight) {
        const image = await cover(retained.cover)
        if (!lifetime.signal.aborted) current = { ...current, highlight: { ...current.highlight, cover: image } }
      }
      return current
    }
    const time = now()
    try {
      if (!entries.length || time - synced >= 30 * 60 * 1000) {
        const notebooks = await request({ api_name: '/user/notebooks', count: 100 })
        const library = (notebooks.books || []).filter(book => book.bookId && book.noteCount).slice(0, 100)
        const [latest, ...remaining] = library
        const selected = latest ? [latest, ...remaining.sort((a, b) => (synchronized.get(String(a.bookId)) || 0) - (synchronized.get(String(b.bookId)) || 0)).slice(0, 15)] : []
        const groups = new Array(selected.length)
        let cursor = 0
        let failed = false
        await Promise.all(Array.from({ length: Math.min(4, selected.length) }, async () => {
          while (cursor < selected.length && !failed) {
            const index = cursor++
            const book = selected[index]
            try {
              const notes = await request({ api_name: '/book/bookmarklist', bookId: book.bookId })
              groups[index] = (notes.updated || []).flatMap(note => {
                if (note.type !== 1 || !note.markText || /^\[插[图画]\]$/.test(note.markText.trim())) return []
                return [{ ...note, title: book.book?.title || '微信读书',
                  author: book.book?.author || book.book?.writer || '', cover: book.book?.cover || book.book?.coverUrl || '' }]
              }).sort((a, b) => (b.createTime || 0) - (a.createTime || 0))
            } catch (error) { failed = true; throw error }
          }
        }))
        if (lifetime.signal.aborted) return current
        const titles = new Set(library.map(book => book.book?.title || '微信读书'))
        const refreshed = new Set(selected.map(book => book.book?.title || '微信读书'))
        groups.push(...Object.values(Object.groupBy(entries.filter(entry => titles.has(entry.title) && !refreshed.has(entry.title)), entry => entry.title)))
        const retained = []
        for (let rank = 0; retained.length < 200 && groups.some(group => rank < group.length); rank++) {
          for (const group of groups) {
            if (group[rank]) retained.push(group[rank])
            if (retained.length === 200) break
          }
        }
        entries = retained.sort((a, b) => (b.createTime || 0) - (a.createTime || 0))
        synced = time
        const ids = new Set(library.map(book => String(book.bookId)))
        for (const id of synchronized.keys()) if (!ids.has(id)) synchronized.delete(id)
        for (const book of selected) synchronized.set(String(book.bookId), time)
        previous = -1
        const retainedBooks = new Set(entries.map(entry => entry.title))
        for (const title of visited) if (!retainedBooks.has(title)) visited.delete(title)
        covers.clear()
        if (cacheFile && entries.length) {
          try {
            fsImpl.mkdirSync(path.dirname(cacheFile), { recursive: true })
            fsImpl.writeFileSync(cacheFile, JSON.stringify({ version: 2, syncedAt: synced, bookSync: Object.fromEntries(synchronized), highlights: entries }), { mode: 0o600 })
          } catch { /* Cache writes must not prevent live readings. */ }
        }
      }
      const selected = choose()
      const highlight = selected ? { ...selected, cover: await cover(selected.cover) } : null
      if (lifetime.signal.aborted) return current
      current = { status: highlight ? 'live' : 'empty', highlight, updatedAt: time }
    } catch (error) {
      if (lifetime.signal.aborted) return current
      current = { status: 'error', highlight: null, updatedAt: time, error: error.message }
    }
    return current
  }
  function refresh() { return track(refreshCurrent()) }
  async function stop() {
    cancel()
    signal?.removeEventListener('abort', cancel)
    await Promise.allSettled([...active])
  }
  return { refresh, snapshot: () => current, stop }
}

exports.create = context => {
  const provider = source({ ...context.capability('source.weread').options, signal: context.signal })
  context.onCleanup(() => provider.stop())
  const ipc = context.capability('ipc')
  ipc.handle('odk-weread-highlight', async () => { await provider.refresh(); return provider.snapshot() })
  context.onCleanup(() => ipc.removeHandler('odk-weread-highlight'))
  return { ports: {
    'odk:source/weread/v1': provider,
    'odk:desk-reading/weread/v1': createWereadReadings(provider),
    'odk:plugin-health/odk.source.weread/v1': { snapshot: () => getWereadHealth(provider) },
  } }
}
