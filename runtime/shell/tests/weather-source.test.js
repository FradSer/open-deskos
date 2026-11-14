'use strict'

const baseTest = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const FEATURE = fs.readFileSync(path.join(__dirname, 'features', 'weather-widget.feature'), 'utf8')
for (const implementation of [
  { name: 'default', module: require('../src/weather-source') },
  { name: 'independent', module: require('./fixtures/weather-replacement/source.cjs') },
]) {
  const test = (name, ...args) => baseTest(`${implementation.name}: ${name}`, ...args)
  const { createWeatherSource, describeWeatherCode, WEATHER_STATES, placeColumns, PLACE_COLUMNS } = implementation.module
  const { posixOnlyReason } = require('./not-ported')

  function payload(overrides = {}) {
    return {
      current_units: { temperature_2m: '°C' },
      current: { temperature_2m: 24.8, weather_code: 2, time: '2026-09-18T02:00' },
      daily: { temperature_2m_max: [27.4], temperature_2m_min: [21.2] },
      ...overrides,
    }
  }

  function response(body, { ok = true, status = 200 } = {}) {
    return {
      ok,
      status,
      headers: { get: () => 'application/json' },
      json: async () => body,
      text: async () => JSON.stringify(body),
    }
  }

  function temporaryCache(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-weather-'))
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
    return path.join(directory, 'weather.json')
  }

  test('BDD feature states the provider, cache, and honest-state contract', () => {
    assert.match(FEATURE, /Feature: Weather instrument on the Home grid/)
    assert.match(FEATURE, /a Stale notice appears instead of a success badge/)
    assert.match(FEATURE, /no refresh time is displayed in any state/)
    assert.match(FEATURE, /its copy says the location is not set in the desk's own voice/)
    assert.match(FEATURE, /the snapshot carries the setting name for the Agent to act on/)
    assert.match(FEATURE, /it does not claim the source is unavailable/)
    assert.match(FEATURE, /the place is bounded and whitespace collapsed before it reaches the renderer/)
    assert.match(FEATURE, /concurrent refreshes share one in-flight request/)
    assert.match(FEATURE, /no state renders a temperature it cannot substantiate/)
    assert.match(FEATURE, /the device-location provider is never called/)
    assert.match(FEATURE, /it calls the device-location provider once with a bounded timeout/)
    assert.match(FEATURE, /the place label falls back to the coordinate rule/)
    assert.match(FEATURE, /keeps a truthful unavailable state with a reason/)
    assert.match(FEATURE, /the provider is not called again/)
    assert.match(FEATURE, /the snapshot names configured or device as the location origin/)
  })

  test('a configured location never calls the device-location provider', async (t) => {
    let deviceCalls = 0
    const source = createWeatherSource({
      latitude: 22.5431,
      longitude: 114.0579,
      place: 'Shenzhen',
      cacheFile: temporaryCache(t),
      locationProvider: { resolve: async () => { deviceCalls += 1; return { status: 'located', latitude: 1, longitude: 2, place: 'Elsewhere', source: 'device' } } },
      fetchImpl: async () => response(payload()),
    })
    const snapshot = await source.refresh()
    assert.equal(deviceCalls, 0, 'a configured host must make no location-service request')
    assert.equal(snapshot.status, 'live')
    assert.equal(snapshot.place, 'Shenzhen')
    assert.equal(snapshot.locationSource, 'configured')
  })

  for (const firstFails of [false, true]) test(`relocation rejects the previous request's ${firstFails ? 'failure' : 'reading'} and caches only its own coordinates`, async t => {
    const cacheFile = temporaryCache(t)
    const waiting = []
    let located = 0
    let published = 0
    let secondLocated
    const locationChanged = new Promise(resolve => { secondLocated = resolve })
    const started = []
    const requests = [0, 1].map(index => new Promise(resolve => { started[index] = resolve }))
    const source = createWeatherSource({ cacheFile, onUpdate: () => { published++ },
      locationProvider: { resolve: async () => {
        const second = located++ > 0
        if (second) secondLocated()
        return { status: 'located', latitude: second ? 3 : 1, longitude: second ? 4 : 2, place: second ? 'Second' : 'First' }
      } },
      fetchImpl: url => new Promise((resolve, reject) => {
        waiting.push({ url: new URL(url), resolve, reject })
        started[waiting.length - 1]()
      }),
    })
    t.after(async () => {
      const stopped = source.stop()
      for (const request of waiting) request.reject(Error('Fixture cleanup'))
      await stopped
    })
    const first = source.refresh({ force: true })
    await requests[0]
    assert.equal(waiting.length, 1)
    const second = source.refresh({ force: true })
    await locationChanged
    assert.equal(waiting.length, 1, 'Changed location waits for active provider work')
    if (firstFails) waiting[0].reject(Error('Old location failed'))
    else waiting[0].resolve(response(payload()))
    const discarded = await first
    assert.equal(discarded.current, null, 'Superseded location must not publish a reading')
    assert.equal(discarded.error, null, 'Superseded failure must not describe the new location')
    assert.equal(published, 0)
    assert.equal(fs.existsSync(cacheFile), false)
    await requests[1]
    assert.equal(waiting.length, 2)
    assert.equal(waiting[1].url.searchParams.get('latitude'), '3')
    assert.equal(waiting[1].url.searchParams.get('longitude'), '4')
    waiting[1].resolve(response(payload({ current: { temperature_2m: 9, weather_code: 0 } })))
    const reading = await second
    assert.equal(reading.place, 'Second')
    assert.equal(reading.current.temperature, 9)
    assert.equal(published, 1)
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
    assert.deepEqual(cached.location, { latitude: 3, longitude: 4 })
    assert.equal(cached.reading.place, 'Second')
    assert.equal(cached.reading.current.temperature, 9)
  })

  test('relocation ignores an older lookup completing after the latest lookup', async t => {
    const lookups = []
    const urls = []
    const source = createWeatherSource({ locationProvider: { resolve: () => new Promise(resolve => lookups.push(resolve)) },
      fetchImpl: async url => { urls.push(new URL(url)); return response(payload()) },
    })
    t.after(() => source.stop())
    const old = source.refresh({ force: true })
    const latest = source.refresh({ force: true })
    assert.equal(lookups.length, 2)
    lookups[1]({ status: 'located', latitude: 3, longitude: 4, place: 'Second' })
    assert.equal((await latest).place, 'Second')
    lookups[0]({ status: 'located', latitude: 1, longitude: 2, place: 'First' })
    assert.equal((await old).place, 'Second')
    assert.equal(source.snapshot().place, 'Second')
    assert.equal(urls.length, 1, 'Superseded lookup cannot start another provider request')
    assert.equal(urls[0].searchParams.get('latitude'), '3')
  })

  test('concurrent device lookups still share a live reading', async t => {
    let release
    let calls = 0
    const found = new Promise(resolve => { release = resolve })
    const source = createWeatherSource({ locationProvider: { resolve: () => found },
      fetchImpl: async () => { calls++; return response(payload()) },
    })
    t.after(() => source.stop())
    const refreshes = [source.refresh(), source.refresh(), source.refresh()]
    release({ status: 'located', latitude: 1, longitude: 2, place: 'First' })
    const readings = await Promise.all(refreshes)
    assert.equal(calls, 1)
    assert.ok(readings.every(reading => reading.status === 'live' && reading.place === 'First'))
  })

  test('a later ordinary device lookup cannot suppress an explicitly forced refresh', async t => {
    let calls = 0
    const source = createWeatherSource({ now: () => 1000,
      locationProvider: { resolve: async () => ({ status: 'located', latitude: 1, longitude: 2, place: 'First' }) },
      fetchImpl: async () => response(payload({ current: { temperature_2m: ++calls === 1 ? 25 : 9, weather_code: 0 } })),
    })
    t.after(() => source.stop())
    await source.refresh({ force: true })
    const [forced] = await Promise.all([source.refresh({ force: true }), source.refresh()])
    assert.equal(calls, 2)
    assert.equal(forced.current.temperature, 9)
  })

  test('relocation cancellation drains the old request without starting the queued location', async t => {
    let calls = 0
    let locations = 0
    let release
    let started
    const requested = new Promise(resolve => { started = resolve })
    const source = createWeatherSource({ locationProvider: { resolve: async () => ({ status: 'located',
      latitude: ++locations, longitude: 2, place: locations === 1 ? 'First' : 'Second' }) },
      fetchImpl: () => {
        calls++
        started()
        return new Promise(resolve => { release = resolve })
      },
    })
    t.after(async () => { const stopped = source.stop(); release?.(response(payload())); await stopped })
    const first = source.refresh({ force: true })
    await requested
    const second = source.refresh({ force: true })
    const stopped = source.stop()
    release(response(payload()))
    await Promise.all([first, second, stopped])
    assert.equal(calls, 1)
    assert.equal(source.snapshot().current, null)
  })

  test('relocation invalidates freshness but retains the previous reading while the new location loads', async t => {
    let place = 'First'
    let release
    let started
    const requested = new Promise(resolve => { started = resolve })
    const source = createWeatherSource({ now: () => 1000,
      locationProvider: { resolve: async () => ({ status: 'located', latitude: place === 'First' ? 1 : 3, longitude: 2, place }) },
      fetchImpl: url => {
        if (new URL(url).searchParams.get('latitude') === '1') return Promise.resolve(response(payload()))
        started()
        return new Promise(resolve => { release = resolve })
      },
    })
    t.after(async () => { const stopped = source.stop(); release?.(response(payload())); await stopped })
    await source.refresh({ force: true })
    place = 'Second'
    const retained = await source.refresh()
    assert.equal(retained.status, 'stale', 'Freshness belongs to the reading location')
    assert.equal(retained.place, 'First', 'Retained value keeps its original label')
    await requested
    release(response(payload({ current: { temperature_2m: 9, weather_code: 0 } })))
    assert.equal((await source.refresh({ force: true })).place, 'Second')
    assert.equal(source.snapshot().current.temperature, 9)
  })

  test('a location configured through the environment wins over the device-location provider', async (t) => {
    const previous = { lat: process.env.ODK_WEATHER_LAT, lon: process.env.ODK_WEATHER_LON, place: process.env.ODK_WEATHER_PLACE }
    process.env.ODK_WEATHER_LAT = '22.5431'
    process.env.ODK_WEATHER_LON = '114.0579'
    process.env.ODK_WEATHER_PLACE = 'Shenzhen'
    try {
      let deviceCalls = 0
      const source = createWeatherSource({
        cacheFile: temporaryCache(t),
        locationProvider: { resolve: async () => { deviceCalls += 1; return { status: 'located', latitude: 1, longitude: 2, place: 'Elsewhere', source: 'device' } } },
        fetchImpl: async () => response(payload()),
      })
      const snapshot = await source.refresh()
      assert.equal(deviceCalls, 0)
      assert.equal(snapshot.place, 'Shenzhen')
      assert.equal(snapshot.locationSource, 'configured')
    } finally {
      if (previous.lat === undefined) delete process.env.ODK_WEATHER_LAT; else process.env.ODK_WEATHER_LAT = previous.lat
      if (previous.lon === undefined) delete process.env.ODK_WEATHER_LON; else process.env.ODK_WEATHER_LON = previous.lon
      if (previous.place === undefined) delete process.env.ODK_WEATHER_PLACE; else process.env.ODK_WEATHER_PLACE = previous.place
    }
  })

  test('without a configured location the source asks the device once and uses its city', async (t) => {
    const calls = { location: 0, weather: 0 }
    const weatherUrls = []
    const source = createWeatherSource({
      locationUrl: 'https://geo.example.test/lookup',
      cacheFile: temporaryCache(t),
      fetchImpl: async (url) => {
        if (String(url).startsWith('https://geo.example.test')) {
          calls.location += 1
          return response({ success: true, latitude: 30.5928, longitude: 114.3055, city: 'Wuhan' })
        }
        calls.weather += 1
        weatherUrls.push(String(url))
        return response(payload())
      },
    })
    const snapshot = await source.refresh()
    assert.equal(calls.location, 1, 'the provider is called exactly once')
    assert.equal(calls.weather, 1)
    assert.equal(snapshot.status, 'live')
    assert.equal(snapshot.place, 'Wuhan', 'the provider city labels the place')
    assert.equal(snapshot.locationSource, 'device')
    assert.match(weatherUrls[0], /latitude=30\.5928/)
    assert.match(weatherUrls[0], /longitude=114\.3055/)
  })

  test('a location answer without a city falls back to the coordinate rule', async (t) => {
    const source = createWeatherSource({
      locationUrl: 'https://geo.example.test/lookup',
      cacheFile: temporaryCache(t),
      fetchImpl: async (url) => (String(url).startsWith('https://geo.example.test')
        ? response({ success: true, latitude: 30.5928, longitude: 114.3055 })
        : response(payload())),
    })
    const snapshot = await source.refresh()
    assert.equal(snapshot.status, 'live')
    assert.equal(snapshot.place, '30.59, 114.31', 'no city means the coordinates carry the label')
    assert.equal(snapshot.locationSource, 'device')
  })

  test('an unavailable location keeps a truthful state and never guesses a city', async (t) => {
    const failures = {
      'network error': async () => { throw new Error('socket hang up') },
      'nonsense answer': async () => response({ success: true, latitude: 'north', longitude: 'west', city: 'Guessed' }),
      'http error': async () => response({ success: true }, { ok: false, status: 503 }),
    }
    for (const [name, locationFetch] of Object.entries(failures)) {
      const source = createWeatherSource({
        locationUrl: 'https://geo.example.test/lookup',
        cacheFile: temporaryCache(t),
        fetchImpl: async (url) => (String(url).startsWith('https://geo.example.test') ? locationFetch() : response(payload())),
      })
      const snapshot = await source.refresh()
      assert.equal(snapshot.status, 'unavailable', `${name} must not read as live`)
      assert.equal(snapshot.current, null)
      assert.equal(snapshot.place, null, `${name} must not carry a guessed city`)
      assert.equal(snapshot.locationSource, null)
      assert.match(snapshot.error, /location/i, `${name} must carry a reason`)
    }
  })

  test('a cached location newer than the refresh interval is not looked up again', async (t) => {
    const calls = { location: 0, weather: 0 }
    let now = 1_000_000
    const source = createWeatherSource({
      locationUrl: 'https://geo.example.test/lookup',
      locationRefreshMs: 3_600_000,
      now: () => now,
      cacheFile: temporaryCache(t),
      fetchImpl: async (url) => {
        if (String(url).startsWith('https://geo.example.test')) { calls.location += 1; return response({ success: true, latitude: 30.5928, longitude: 114.3055, city: 'Wuhan' }) }
        calls.weather += 1
        return response(payload())
      },
    })
    await source.refresh()
    now += 60_000
    const second = await source.refresh({ force: true })
    assert.equal(calls.location, 1, 'a fresh cached location is reused without a provider request')
    assert.equal(calls.weather, 2, 'forcing the weather refresh must not also force a location lookup')
    assert.equal(second.locationSource, 'device')
    assert.equal(second.place, 'Wuhan')
  })

  test('unconfigured but pinned to no location reports no location origin', async () => {
    const source = createWeatherSource({ latitude: null, longitude: null })
    const snapshot = await source.refresh()
    assert.equal(snapshot.status, 'unconfigured')
    assert.equal(snapshot.locationSource, null)
  })

  test('maps WMO codes to the provider vocabulary the tile renders', () => {
    assert.deepEqual(describeWeatherCode(0), { condition: 'Clear sky', sky: 'sun' })
    assert.deepEqual(describeWeatherCode(2), { condition: 'Partly cloudy', sky: 'cloud' })
    assert.deepEqual(describeWeatherCode(3), { condition: 'Overcast', sky: 'cloud' })
    assert.deepEqual(describeWeatherCode(45), { condition: 'Fog', sky: 'cloud' })
    assert.deepEqual(describeWeatherCode(61), { condition: 'Slight rain', sky: 'rain' })
    assert.deepEqual(describeWeatherCode(75), { condition: 'Heavy snow', sky: 'snow' })
    assert.deepEqual(describeWeatherCode(95), { condition: 'Thunderstorm', sky: 'thunder' })
    assert.deepEqual(describeWeatherCode(1234), { condition: 'Unknown', sky: 'cloud' })
  })

  test('an unconfigured location performs no request and reports what to set', async () => {
    let calls = 0
    const source = createWeatherSource({ latitude: null, longitude: null, fetchImpl: async () => { calls += 1; return response(payload()) } })
    const snapshot = await source.refresh()
    assert.equal(calls, 0)
    assert.equal(snapshot.status, 'unconfigured')
    assert.equal(snapshot.current, null)
    assert.match(snapshot.hint, /ODK_WEATHER_LAT/)
  })

  test('a configured location yields a rounded reading with its own place name', async (t) => {
    const requests = []
    const source = createWeatherSource({
      latitude: 22.5431,
      longitude: 114.0579,
      place: 'Shenzhen',
      cacheFile: temporaryCache(t),
      fetchImpl: async (url) => { requests.push(String(url)); return response(payload()) },
    })
    const snapshot = await source.refresh()
    assert.equal(snapshot.status, 'live')
    assert.equal(snapshot.place, 'Shenzhen')
    assert.deepEqual(snapshot.current, { temperature: 25, unit: '°C', condition: 'Partly cloudy', sky: 'cloud', code: 2 })
    assert.deepEqual(snapshot.daily, { high: 27, low: 21 })
    assert.deepEqual(snapshot.hint, null)
    assert.equal(requests.length, 1)
    assert.match(requests[0], /latitude=22\.5431/)
    assert.match(requests[0], /longitude=114\.0579/)
    assert.match(requests[0], /timezone=auto/)
  })

  test('a reading younger than the interval is served from memory', async (t) => {
    let calls = 0
    let now = 1_000_000
    const source = createWeatherSource({
      latitude: 1, longitude: 2, place: 'Place', refreshMs: 60_000, now: () => now,
      cacheFile: temporaryCache(t),
      fetchImpl: async () => { calls += 1; return response(payload()) },
    })
    await source.refresh()
    now += 30_000
    await source.refresh()
    assert.equal(calls, 1)
    now += 31_000
    await source.refresh()
    assert.equal(calls, 2)
  })

  test('concurrent refreshes share one in-flight request', async (t) => {
    let calls = 0
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const source = createWeatherSource({
      latitude: 1, longitude: 2, place: 'Place', cacheFile: temporaryCache(t),
      fetchImpl: async () => { calls += 1; await gate; return response(payload()) },
    })
    const refreshes = [source.refresh(), source.refresh(), source.refresh()]
    release()
    const snapshots = await Promise.all(refreshes)
    assert.equal(calls, 1)
    assert.ok(snapshots.every((snapshot) => snapshot.status === 'live'))
  })

  test('a reading on disk is published at once while the provider read continues', async (t) => {
    const cacheFile = temporaryCache(t)
    let calls = 0
    const first = createWeatherSource({ latitude: 1, longitude: 2, place: 'Place', cacheFile, fetchImpl: async () => { calls += 1; return response(payload()) } })
    await first.refresh()
    const restarted = createWeatherSource({
      latitude: 1, longitude: 2, place: 'Place', cacheFile,
      fetchImpl: async () => { calls += 1; return response(payload({ current: { temperature_2m: 31, weather_code: 0 } })) },
    })
    const immediate = await restarted.refresh()
    assert.equal(immediate.status, 'stale', 'the cached reading is the first answer')
    assert.equal(immediate.current.temperature, 25)
    const refreshed = await restarted.refresh({ force: true })
    assert.equal(refreshed.status, 'live')
    assert.equal(refreshed.current.temperature, 31)
    assert.equal(calls, 2, 'the background read and the forced read share one request')
  })

  test('a provider failure keeps the cached reading and marks it stale', { skip: posixOnlyReason('posix-modes') }, async (t) => {
    const cacheFile = temporaryCache(t)
    let fail = false
    const source = createWeatherSource({
      latitude: 1, longitude: 2, place: 'Place', cacheFile,
      fetchImpl: async () => {
        if (fail) throw new Error('network down')
        return response(payload())
      },
    })
    const first = await source.refresh()
    assert.equal(first.status, 'live')
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
    assert.equal(cached.reading.current.temperature, 25)
    assert.equal(fs.statSync(cacheFile).mode & 0o777, 0o600)

    fail = true
    const second = await source.refresh({ force: true })
    assert.equal(second.status, 'stale')
    assert.deepEqual(second.current, first.current)
    assert.equal(second.updatedAt, first.updatedAt)
  })

  test('a restarted process serves the cached reading before any request', async (t) => {
    const cacheFile = temporaryCache(t)
    const first = createWeatherSource({ latitude: 1, longitude: 2, place: 'Place', cacheFile, fetchImpl: async () => response(payload()) })
    await first.refresh()
    const restarted = createWeatherSource({ latitude: 1, longitude: 2, place: 'Place', cacheFile, fetchImpl: async () => { throw new Error('offline') } })
    const snapshot = restarted.snapshot()
    assert.equal(snapshot.status, 'stale')
    assert.equal(snapshot.current.temperature, 25)
  })

  test('a failure with no cache is unavailable and names the provider, not the weather', async (t) => {
    const source = createWeatherSource({
      latitude: 1, longitude: 2, place: 'Place', cacheFile: temporaryCache(t),
      fetchImpl: async () => { throw new Error('socket hang up') },
    })
    const snapshot = await source.refresh()
    assert.equal(snapshot.status, 'unavailable')
    assert.equal(snapshot.current, null)
    assert.match(snapshot.error, /socket hang up/)
    assert.equal(snapshot.place, 'Place')
  })

  test('malformed, out-of-range, and non-OK payloads are rejected instead of rendered', async (t) => {
    const cases = {
      'http error': async () => response(payload(), { ok: false, status: 503 }),
      'not json': async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, json: async () => { throw new Error('invalid json') } }),
      'missing current': async () => response(payload({ current: undefined })),
      'missing daily': async () => response(payload({ daily: {} })),
      'non-numeric temperature': async () => response(payload({ current: { temperature_2m: 'warm', weather_code: 2 } })),
      'absurd temperature': async () => response(payload({ current: { temperature_2m: 9999, weather_code: 2 } })),
    }
    for (const [name, fetchImpl] of Object.entries(cases)) {
      const source = createWeatherSource({ latitude: 1, longitude: 2, place: 'Place', cacheFile: temporaryCache(t), fetchImpl })
      const snapshot = await source.refresh()
      assert.equal(snapshot.status, 'unavailable', `${name} must not read as live`)
      assert.equal(snapshot.current, null, `${name} must not render a temperature`)
    }
  })

  test('a slow provider is aborted at the deadline instead of hanging the desk', async (t) => {
    let aborted = false
    const source = createWeatherSource({
      latitude: 1, longitude: 2, place: 'Place', cacheFile: temporaryCache(t), timeoutMs: 30,
      fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) })
      }),
    })
    const snapshot = await source.refresh()
    assert.equal(aborted, true)
    assert.equal(snapshot.status, 'unavailable')
  })

  test('the place label is bounded, collapsed, and never carries control characters', async (t) => {
    const cases = [
      ['Shenzhen', 'Shenzhen'],
      ['  Shenzhen   Bay  ', 'Shenzhen Bay'],
      ['Shenzhen\u0007\nBay', 'Shenzhen Bay'],
      ['深圳', '深圳'],
      ['San Francisco', 'San Francisco'],
      ['深圳市南山区粤海街道', '深圳市南山区粤海街道'],
      ['a'.repeat(21), null],
      ['深'.repeat(11), null],
      ['深圳市南山区粤海街道科技园南区', null],
      ['a'.repeat(120), null],
      ['深'.repeat(40), null],
    ]
    for (const [configured, expected] of cases) {
      const source = createWeatherSource({ latitude: 22.5431, longitude: 114.0579, place: configured, cacheFile: temporaryCache(t), fetchImpl: async () => response(payload()) })
      const snapshot = await source.refresh()
      if (expected === null) assert.equal(snapshot.place, '22.54, 114.06', `${configured.slice(0, 12)}… must fall back to coordinates`)
      else assert.equal(snapshot.place, expected)
      assert.ok(placeColumns(snapshot.place) <= PLACE_COLUMNS, `published place ${snapshot.place} exceeds the tile bound`)
    }
  })

  test('a cached place is bounded when it is loaded again', async (t) => {
    const cacheFile = temporaryCache(t)
    fs.writeFileSync(cacheFile, JSON.stringify({ version: 2, location: { latitude: 22.5431, longitude: 114.0579 }, reading: {
      place: 'x'.repeat(200),
      current: { temperature: 20, unit: '°C', code: 2, condition: 'Partly cloudy', sky: 'sun-cloud' },
      daily: { high: 24, low: 18 },
      updatedAt: 1,
    } }), { mode: 0o600 })
    const source = createWeatherSource({ latitude: 22.5431, longitude: 114.0579, place: 'Shenzhen', cacheFile })
    const snapshot = source.snapshot()
    assert.equal(snapshot.status, 'stale')
    assert.ok(placeColumns(snapshot.place) <= PLACE_COLUMNS, `cached place must be bounded, got ${snapshot.place}`)
  })

  test('the tile never shows Live without a reading', () => {
    const tile = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'plugins', 'weather.js'), 'utf8')
    assert.match(tile, /reported === 'live' && !reading \? 'unavailable' : reported/,
      'a live snapshot without a current reading must fall back to unavailable')
    assert.match(tile, /const reading = snapshot\?\.current \|\| null/)
  })

  test('a missing reading still names the instrument unit', async (t) => {
    const unavailable = createWeatherSource({ latitude: 1, longitude: 2, place: 'Place', cacheFile: temporaryCache(t), fetchImpl: async () => { throw new Error('offline') } })
    assert.equal((await unavailable.refresh()).unit, '°C')
    assert.equal((await createWeatherSource({ latitude: null, longitude: null }).refresh()).unit, '°C')
    const live = createWeatherSource({ latitude: 1, longitude: 2, place: 'Place', cacheFile: temporaryCache(t), fetchImpl: async () => response(payload()) })
    assert.equal((await live.refresh()).unit, '°C')
  })

  test('every state the source can publish is one the tile can render', () => {
    assert.deepEqual([...WEATHER_STATES].sort(), ['live', 'stale', 'unavailable', 'unconfigured'])
  })

  test('changing configured city rejects the previous city cache and bypasses the IP location', async (t) => {
    const cacheFile = temporaryCache(t)
    await createWeatherSource({ latitude: 25.03, longitude: 121.56, place: 'Taipei', cacheFile, fetchImpl: async () => response(payload()) }).refresh()
    let locationCalls = 0, requestUrl
    const wuhan = createWeatherSource({ latitude: 30.58333, longitude: 114.26667, place: 'Wuhan', cacheFile,
      locationProvider: { resolve: async () => { locationCalls++; return { status: 'located', latitude: 25.03, longitude: 121.56, place: 'Taipei' } } },
      fetchImpl: async url => { requestUrl = new URL(url); throw new Error('offline') } })
    assert.equal(wuhan.snapshot().current, null)
    const result = await wuhan.refresh()
    assert.equal(locationCalls, 0)
    assert.equal(requestUrl.searchParams.get('latitude'), '30.58333')
    assert.equal(requestUrl.searchParams.get('longitude'), '114.26667')
    assert.equal(result.place, 'Wuhan')
    assert.equal(result.status, 'unavailable')
    assert.equal(result.current, null)
  })

  test('stopping Weather cancels an active provider and suppresses late publication', async () => {
    let resolveFetch
    let started
    const entered = new Promise(resolve => { started = resolve })
    let signal
    let writes = 0
    let updates = 0
    const source = createWeatherSource({ latitude: 1, longitude: 2, cacheFile: '/fixture/weather.json',
      fsImpl: { readFileSync() { throw Error('no cache') }, mkdirSync() {}, writeFileSync() { writes++ } },
      onUpdate() { updates++ }, fetchImpl: (_url, options) => { signal = options.signal; started(); return new Promise(resolve => { resolveFetch = resolve }) },
    })
    const initial = source.snapshot()
    const refresh = source.refresh()
    await entered
    assert.equal(typeof source.stop, 'function')
    const stop = source.stop()
    assert.equal(signal.aborted, true)
    resolveFetch(response(payload()))
    await Promise.all([refresh, stop])
    assert.deepEqual(source.snapshot(), initial)
    assert.equal(writes, 0)
    assert.equal(updates, 0)
    assert.deepEqual(await source.refresh({ force: true }), initial)
  })

  test('stopping Weather cancels owned device location and never starts a weather request', async () => {
    let resolveFetch
    let started
    const entered = new Promise(resolve => { started = resolve })
    let signal
    let calls = 0
    const source = createWeatherSource({
      fetchImpl: (_url, options) => { calls++; signal = options.signal; started(); return new Promise(resolve => { resolveFetch = resolve }) },
    })
    const initial = source.snapshot()
    const refresh = source.refresh()
    await entered
    assert.equal(typeof source.stop, 'function')
    const stop = source.stop()
    assert.equal(signal.aborted, true)
    resolveFetch(response({ success: true, latitude: 1, longitude: 2, city: 'Place' }))
    await Promise.all([refresh, stop])
    assert.equal(calls, 1)
    assert.deepEqual(source.snapshot(), initial)
  })

  test('stopping Weather before the refresh continuation prevents provider acquisition', async () => {
    let calls = 0
    const source = createWeatherSource({ latitude: 1, longitude: 2,
      fetchImpl: async () => { calls++; return response(payload()) },
    })
    const refresh = source.refresh({ force: true })
    await source.stop()
    await refresh
    assert.equal(calls, 0)
  })
}

baseTest('default Weather captures at most three dated forecasts and keeps the v2 cache compatible', async t => {
  const { createWeatherSource } = require('../src/weather-source')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-forecast-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const cacheFile = path.join(directory, 'weather.json')
  const options = { latitude: 1, longitude: 2, cacheFile }
  fs.writeFileSync(cacheFile, JSON.stringify({ version: 2, location: { latitude: 1, longitude: 2 },
    reading: { current: { temperature: 25, unit: '°C' }, daily: { low: 21, high: 27 } } }))
  assert.deepEqual(createWeatherSource(options).snapshot().daily, { low: 21, high: 27 })
  assert.equal(createWeatherSource(options).snapshot().forecast, undefined)
  let body = {
    current: { temperature_2m: 24.8, weather_code: 2 }, current_units: { temperature_2m: '°C' },
    daily: { time: ['2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10'], weather_code: [2, 61, 0, 0],
      temperature_2m_max: [27.4, 23, 25, 28], temperature_2m_min: [21.2, 18, 19, 20] },
  }
  let offline = false
  const source = createWeatherSource({ ...options, fetchImpl: async url => {
    assert.equal(new URL(url).searchParams.get('forecast_days'), '3')
    assert.equal(new URL(url).searchParams.get('daily'), 'temperature_2m_max,temperature_2m_min,weather_code')
    if (offline) throw Error('fixture offline')
    return { ok: true, json: async () => body }
  } })
  const live = await source.refresh({ force: true })
  assert.equal(live.status, 'live')
  assert.deepEqual(live.daily, { low: 21, high: 27 })
  assert.deepEqual(live.forecast.map(({ date, condition, low, high }) => [date, condition, low, high]), [
    ['2026-11-07', 'Partly cloudy', 21, 27], ['2026-11-08', 'Slight rain', 18, 23], ['2026-11-09', 'Clear sky', 19, 25],
  ])
  offline = true
  const stale = await source.refresh({ force: true })
  assert.equal(stale.status, 'stale')
  assert.deepEqual(stale.forecast, live.forecast)
  assert.deepEqual(createWeatherSource(options).snapshot().forecast, live.forecast)
  offline = false
  body = { ...body, daily: { ...body.daily, time: ['2026-11-07', '2026-02-30', '2026-11-09'], temperature_2m_min: [21.2, 18, 99] } }
  const partial = await source.refresh({ force: true })
  assert.equal(partial.status, 'live')
  assert.deepEqual(partial.forecast.map(({ date }) => date), ['2026-11-07'])
})
