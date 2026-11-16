const API_URL = 'https://i.weread.qq.com/api/agent/gateway'
const SKILL_VERSION = '1.0.5'
const RECENT_LIMIT = 200
const NOTEBOOK_LIMIT = 100
const BOOKMARK_CONCURRENCY = 4
const SYNC_BATCH_SIZE = 16
const RESYNC_MS = 30 * 60 * 1000
const LATEST_RESYNC_MS = 4 * 60 * 1000
const MAX_COVER_BYTES = 1024 * 1024
const CACHE_VERSION = 2

function createWeReadSource({
  fetchImpl = fetch,
  apiKey = process.env.WEREAD_API_KEY,
  now = () => Date.now(),
  random = Math.random,
  cacheFile,
  fsImpl = require('node:fs'),
  onLatestUpdate = () => {},
  signal,
} = {}) {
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
  let state = { status: apiKey ? 'loading' : 'unconfigured', highlight: null, updatedAt: null }
  let recents = []
  let lastSync = 0
  const bookSync = new Map()
  let syncInFlight
  let notifiedLatest
  let lastIndex = -1
  const recentBooks = []
  const shownBooks = new Set()
  const BOOK_COOLDOWN = 4
  const coverCache = new Map()

  loadCache()

  function loadCache() {
    if (!cacheFile) return
    try {
      const cached = JSON.parse(fsImpl.readFileSync(cacheFile, 'utf8'))
      if (cached.version !== CACHE_VERSION || !Array.isArray(cached.highlights)) return
      recents = cached.highlights.filter((entry) => entry?.markText && entry?.title)
      lastSync = Number(cached.syncedAt) || 0
      for (const [id, time] of Object.entries(cached.bookSync || {})) if (Number.isFinite(time)) bookSync.set(id, time)
      if (recents.length) state = { status: 'live', highlight: pickRandom(), updatedAt: now() }
    } catch {
      // A missing or corrupt cache is replaced by the next successful sync.
    }
  }

  function saveCache() {
    if (!cacheFile || !recents.length) return
    try {
      fsImpl.mkdirSync(require('node:path').dirname(cacheFile), { recursive: true })
      fsImpl.writeFileSync(cacheFile, JSON.stringify({ version: CACHE_VERSION, syncedAt: lastSync, bookSync: Object.fromEntries(bookSync), highlights: recents }), { mode: 0o600 })
    } catch {
      // Cache failure must not prevent live WeRead data from displaying.
    }
  }

  function pickRandom() {
    if (!recents.length) return null
    const titles = [...new Set(recents.map(entry => entry.title))]
    if (titles.every(title => shownBooks.has(title))) shownBooks.clear()
    const unseen = titles.filter(title => !shownBooks.has(title))
    const cooled = unseen.filter(title => !recentBooks.includes(title))
    const books = cooled.length ? cooled : unseen
    const title = books[Math.floor(random() * books.length)]
    const available = recents
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry, index }) => entry.title === title && index !== lastIndex)
    const pool = available.length ? available : recents.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.title === title)
    const selected = pool[Math.floor(random() * pool.length)]
    shownBooks.add(title)
    lastIndex = selected.index
    const bookIndex = recentBooks.indexOf(selected.entry.title)
    if (bookIndex !== -1) recentBooks.splice(bookIndex, 1)
    recentBooks.push(selected.entry.title)
    if (recentBooks.length > BOOK_COOLDOWN) recentBooks.shift()
    return selected.entry
  }

  function request(body) {
    return track(requestCurrent(body))
  }

  async function requestCurrent(body) {
    lifetime.signal.throwIfAborted()
    const response = await fetchImpl(API_URL, {
      method: 'POST',
      signal: lifetime.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, skill_version: SKILL_VERSION }),
    })
    lifetime.signal.throwIfAborted()
    if (!response.ok) throw new Error(`WeRead request failed (${response.status})`)
    const payload = await response.json()
    lifetime.signal.throwIfAborted()
    if (payload.errcode) throw new Error(payload.errmsg || `WeRead error (${payload.errcode})`)
    return payload
  }

  function resolveCover(remoteUrl) {
    return track(resolveCoverCurrent(remoteUrl))
  }

  async function resolveCoverCurrent(remoteUrl) {
    if (lifetime.signal.aborted) return ''
    if (!remoteUrl) return ''
    if (coverCache.has(remoteUrl)) return coverCache.get(remoteUrl)
    try {
      const coverResponse = await fetchImpl(remoteUrl, { signal: lifetime.signal })
      if (lifetime.signal.aborted) return ''
      let contentType = (coverResponse.headers?.get?.('content-type') || 'image/jpeg').split(';')[0].trim()
      if (coverResponse.ok && (contentType.startsWith('image/') || contentType === 'application/octet-stream')) {
        const bytes = Buffer.from(await coverResponse.arrayBuffer())
        if (lifetime.signal.aborted) return ''
        if (bytes.length > 0 && bytes.length <= MAX_COVER_BYTES) {
          if (contentType === 'application/octet-stream') {
            const signature = bytes.subarray(0, 12).toString('hex')
            contentType = signature.startsWith('ffd8ff') ? 'image/jpeg'
              : signature.startsWith('89504e470d0a1a0a') ? 'image/png'
                : /^(474946383761|474946383961)/.test(signature) ? 'image/gif'
                  : signature.startsWith('52494646') && signature.slice(16) === '57454250' ? 'image/webp' : ''
            if (!contentType) return ''
          }
          const dataUrl = `data:${contentType};base64,${bytes.toString('base64')}`
          if (coverCache.size >= 40) coverCache.clear()
          coverCache.set(remoteUrl, dataUrl)
          return dataUrl
        }
      }
    } catch {
      // Fall through to hidden cover; the cached remote URL is kept for retry.
    }
    return ''
  }

  function syncRecents(nowMs, resyncMs) {
    if (recents.length > 0 && nowMs >= lastSync && nowMs - lastSync < resyncMs) return
    if (!syncInFlight) {
      syncInFlight = (async () => {
        const notebooks = await request({ api_name: '/user/notebooks', count: NOTEBOOK_LIMIT })
        const books = notebooks.books || []
        const library = books.filter((entry) => entry.bookId && entry.noteCount).slice(0, NOTEBOOK_LIMIT)
        const [latestBook, ...remainingBooks] = library
        const candidates = latestBook ? [latestBook, ...remainingBooks.sort((a, b) => (bookSync.get(String(a.bookId)) || 0) - (bookSync.get(String(b.bookId)) || 0)).slice(0, SYNC_BATCH_SIZE - 1)] : []
        const results = new Array(candidates.length)
        let next = 0
        let failed = false
        await Promise.all(Array.from({ length: Math.min(BOOKMARK_CONCURRENCY, candidates.length) }, async () => {
          while (next < candidates.length && !failed) {
            const index = next++
            const entry = candidates[index]
            try {
              const notes = await request({ api_name: '/book/bookmarklist', bookId: entry.bookId })
              results[index] = (notes.updated || [])
                .filter((note) => note.type === 1 && note.markText && !/^\[插[图画]\]$/.test(note.markText.trim()))
                .map((note) => ({ ...note, title: entry.book?.title || '微信读书', author: entry.book?.author || entry.book?.writer || '', cover: entry.book?.cover || entry.book?.coverUrl || '' }))
                .sort((a, b) => (b.createTime || 0) - (a.createTime || 0))
            } catch (error) { failed = true; throw error }
          }
        }))
        const titles = new Set(library.map(entry => entry.book?.title || '微信读书'))
        const refreshed = new Set(candidates.map(entry => entry.book?.title || '微信读书'))
        const retained = Object.values(Object.groupBy(recents.filter(entry => titles.has(entry.title) && !refreshed.has(entry.title)), entry => entry.title))
        const groups = [...results, ...retained]
        const highlights = []
        for (let offset = 0; highlights.length < RECENT_LIMIT && groups.some(group => offset < group.length); offset++) {
          for (const group of groups) {
            if (group[offset]) highlights.push(group[offset])
            if (highlights.length === RECENT_LIMIT) break
          }
        }
        lifetime.signal.throwIfAborted()
        const ids = new Set(library.map(entry => String(entry.bookId)))
        for (const id of bookSync.keys()) if (!ids.has(id)) bookSync.delete(id)
        for (const entry of candidates) bookSync.set(String(entry.bookId), nowMs)
        highlights.sort((a, b) => (b.createTime || 0) - (a.createTime || 0))
        recents = highlights.slice(0, RECENT_LIMIT)
        coverCache.clear()
        lastSync = nowMs
        lastIndex = -1
        const retainedBooks = new Set(recents.map(entry => entry.title))
        for (const title of shownBooks) if (!retainedBooks.has(title)) shownBooks.delete(title)
        saveCache()
      })().finally(() => { syncInFlight = undefined })
    }
    return syncInFlight
  }

  async function refreshCurrent() {
    if (lifetime.signal.aborted) return state
    if (!apiKey) {
      const entry = recents[lastIndex]
      if (entry && state.highlight) {
        const cover = await resolveCover(entry.cover)
        if (!lifetime.signal.aborted) state = { ...state, highlight: { ...state.highlight, cover } }
      }
      return state
    }
    const nowMs = now()
    try {
      await syncRecents(nowMs, RESYNC_MS)
      const entry = pickRandom()
      const highlight = entry ? { ...entry, cover: await resolveCover(entry.cover) } : null
      if (lifetime.signal.aborted) return state
      state = { status: highlight ? 'live' : 'empty', highlight, updatedAt: nowMs }
    } catch (error) {
      if (lifetime.signal.aborted) return state
      state = { status: 'error', highlight: null, updatedAt: nowMs, error: error.message }
    }
    const latest = recents[0]
    const latestKey = JSON.stringify([state.status, latest?.title, latest?.markText, latest?.range, latest?.createTime])
    if (notifiedLatest !== latestKey) {
      notifiedLatest = latestKey
      try { onLatestUpdate() } catch { /* Notification failure does not change the reading. */ }
    }
    return state
  }

  async function readLatestCurrent() {
    if (!apiKey) return { status: 'unconfigured', highlight: null, updatedAt: null }
    try {
      lifetime.signal.throwIfAborted()
      await syncRecents(now(), LATEST_RESYNC_MS)
      lifetime.signal.throwIfAborted()
      const highlight = recents[0] ?? null
      return { status: highlight ? 'live' : 'empty', highlight, updatedAt: lastSync }
    } catch {
      return { status: 'error', highlight: null, updatedAt: null }
    }
  }

  function refresh() {
    return track(refreshCurrent())
  }

  async function stop() {
    cancel()
    signal?.removeEventListener('abort', cancel)
    // A failed parallel bookmark request can leave siblings pending after refresh settles.
    await Promise.allSettled([...active])
  }

  return { refresh, snapshot: () => state, readLatest: () => track(readLatestCurrent()), stop }
}

module.exports = { createWeReadSource }
