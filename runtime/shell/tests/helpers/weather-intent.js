'use strict'

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { createInterface } = require('node:readline')
const { createRequire } = require('node:module')
const { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { integrationPath, integrationURL } = require('./repo-root')
const { createPersonalAgentClient } = require('../../src/personal-agent-client')
const { personalAgentService } = require('./personal-agent-service')
const { randomUUID } = require('node:crypto')
const { createShellOdkData } = require('../../src/odk-data')
const { listenOdkData } = require('../../src/odk-data-control')
const { createWeatherSource } = require('../../src/weather-source')

const readingId = 'odk.tile.weather'
const defaultOwnerText = 'Save this as my custom Intent. Whenever the Weather Widget current temperature is below 30 °C, suggest that I bring a light jacket for my next walk. Use only the current temperature from the Weather Widget. Make it a suggestion only.'
const ideaText = '我在想，当天最低气温低于 22 °C 时，晚间散步带件薄外套。请用一句话概括这个想法。'
const timeZone = 'Asia/Shanghai'
const walkNote = 'walk_weather'
const walkEnabled = '晚间散步计划开启'
const walkPaused = '晚间散步计划已暂停'
const unrelatedNote = 'unrelated_weather_test'
const unrelatedValue = '偏好在上午整理桌面'
const pluginIds = new Set(['odk.source.weather', 'odk.system.data', 'odk.transport.data', 'odk.system.personal-agent'])

async function until(check, message, timeout = 10000) {
  const deadline = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 100))
  } while (Date.now() < deadline)
  assert.fail(typeof message === 'function' ? message() : message)
}

async function verifyWeatherIntent({ pinIdea = false, useInterval = false, useMem0 = false } = {}) {
  const started = performance.now()
  const report = (phase, detail = {}) => console.log('WEATHER_INTENT_E2E_PHASE ' + JSON.stringify({
    phase, elapsedMs: Math.round(performance.now() - started), ...detail,
  }))
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-wi-')))
  const state = join(root, 'state')
  const endpoint = join(root, 'data.sock')
  const personalConfig = join(root, 'personal.json')
  const memoryFile = join(root, 'memory.json')
  const stateDir = join(state, 'odk-personal-agent')
  const agentState = join(stateDir, 'personal-agent')
  const env = { ...process.env, XDG_RUNTIME_DIR: root, XDG_STATE_HOME: state, ODK_DATA_SOCKET: endpoint,
    ODK_PERSONAL_AGENT_CONFIG: personalConfig, ODK_CONFIG_DIR: root, ODK_DISABLED_PLUGINS: 'odk.personal-agent.home' }
  delete env.ODK_PROACTIVE_CONFIG
  delete env.ODK_PRIVATE_RECOMMENDATIONS_FILE
  delete env.ODK_TASK_TARGETS_FILE
  const client = createPersonalAgentClient({ socketPath: join(root, 'odk-personal-agent', 'agent.sock'), reconnectDelayMs: 100 })
  let weatherSource
  const channel = personalAgentService(client, { pluginIds, capabilities: {
    'source.weather': { create: options => { weatherSource = createWeatherSource(options); return weatherSource }, options: {
      latitude: 31.23, longitude: 121.47, place: 'Shanghai', cacheFile: join(root, 'weather.json'),
      onUpdate: () => client.servicePush([readingId]),
    } },
    'desk.data': { create: createShellOdkData, smokeMode: false },
    'desk.link': { listen: listenOdkData, smokeMode: false, enabled: true, options: { endpoint, stateDir: root },
      report: message => process.stderr.write(message + '\n') },
  } })
  let resident, exited, exit, output, unsubscribe, ownerTurn, submittedText
  const generationReceipts = []
  try {
    const profile = { profile: 'personal', agentPlugins: { enabled: ['intent'] } }
    if (useMem0) {
      assert.ok(env.ODK_PERSONAL_AGENT_MEM0_CONFIG, 'Select a real isolated Mem0 backend')
      if (env.ODK_INTENT_E2E_MEM0_CACHE) {
        const mem0 = join(agentState, 'mem0')
        await mkdir(mem0, { recursive: true, mode: 0o700 })
        await cp(env.ODK_INTENT_E2E_MEM0_CACHE, join(mem0, 'embedding-cache'), { recursive: true, verbatimSymlinks: true })
      }
    } else {
      profile.memoryFile = memoryFile
      await writeFile(memoryFile, '{}', { mode: 0o600 })
    }
    await writeFile(personalConfig, JSON.stringify(profile), { mode: 0o600 })
    await channel.start()
    await until(() => lstat(endpoint).then(stat => stat.isSocket(), error => {
      if (error.code !== 'ENOENT') throw error
      return false
    }), 'The Data Link did not start')
    const { odkDataRequest } = await import(integrationURL('personal-agent/src/odk-data.mjs'))
    const { createIntentStore, ROUTINE_FILENAME } = await import(integrationURL('personal-agent/src/recommendations/index.mjs'))
    const { parse: parseYaml } = createRequire(integrationPath('personal-agent/package.json'))('yaml')
    const selected = (await odkDataRequest('list', { env })).readings.find(row => row.id === readingId)
    assert.equal(selected?.label, 'Weather')
    function freshWeatherAfter(previous, timeout) {
      let retryAt = 0
      return until(async () => {
        if (Date.now() < retryAt) return false
        await weatherSource.refresh({ force: true })
        retryAt = Date.now() + 2500
        const { reading } = await odkDataRequest('read', { id: readingId, env })
        return reading.state === 'live' && Date.parse(reading.value.asOf) > previous && reading
      }, 'Open-Meteo did not provide a fresh live reading in the test window', timeout)
    }
    const { reading: initial } = await odkDataRequest('read', { id: readingId, env })
    const reading = initial.state === 'live' ? initial : await freshWeatherAfter(0, 30000)
    const field = pinIdea ? 'lowC' : 'temperatureC'
    const threshold = pinIdea ? 22 : 30
    let evidence = reading.value
    assert(Number.isFinite(evidence[field]) && evidence[field] < threshold, 'The test condition must match a real reading')
    assert(Number.isFinite(Date.parse(evidence.asOf)))
    report('weather-ready', { field, value: evidence[field], measuredAt: evidence.asOf })
    const agentRoot = integrationPath('personal-agent')
    const entry = join(agentRoot, 'src', 'main.mjs')
    resident = spawn(process.execPath, [entry],
      { cwd: agentRoot, env, stdio: ['ignore', 'pipe', 'inherit'] })
    exit = once(resident, 'exit').then(result => { exited = result }, error => { exited = [String(error)] })
    output = createInterface({ input: resident.stdout })
    output.on('line', line => {
      if (!line.startsWith('{') || line.length > 8192) return
      let receipt
      try { receipt = JSON.parse(line) } catch { return }
      if (receipt.event !== 'proactive_generation' || receipt.phase !== 'generated' || !Array.isArray(receipt.topics)
        || typeof receipt.model !== 'string' || !Number.isSafeInteger(receipt.candidates)) return
      generationReceipts.push(receipt)
      if (generationReceipts.length > 16) generationReceipts.shift()
    })
    report('resident-launched')
    const intentStore = () => createIntentStore(join(agentState, ROUTINE_FILENAME))
    const wait = (check, message, timeout) => until(() => {
      assert.equal(exited, undefined, 'Resident exited during Weather Intent acceptance')
      assert.notEqual(ownerTurn?.state, 'error', 'The submitted Weather Intent conversation turn ended in error')
      return check()
    }, message, timeout)
    await wait(() => channel.snapshot().textInput === true && channel.snapshot().state === 'idle',
      () => 'Personal Agent did not become ready for text: ' + (channel.snapshot().message || channel.snapshot().state), 25000)
    assert.equal((await channel.call('consumer-ready', randomUUID())).accepted, true)
    const { selected: model } = await channel.call('config', { action: 'list' })
    assert.ok(typeof model?.provider === 'string' && model.provider && typeof model.id === 'string' && model.id,
      'The resident did not report a selected model')
    const selectedModel = model.provider + '/' + model.id
    if (env.ODK_PERSONAL_AGENT_MODEL) assert.equal(selectedModel, env.ODK_PERSONAL_AGENT_MODEL, 'Resident did not select the configured model')
    report('resident-ready', { selectedModel })
    assert.deepEqual(intentStore().list(), [])
    assert.equal((channel.snapshot().proposals ?? []).length, 0)
    unsubscribe = channel.subscribe(({ ownerTurnId, state, transcript }) => {
      if (!ownerTurnId || transcript !== submittedText || (ownerTurn && ownerTurn.id !== ownerTurnId) || ownerTurn?.state === state) return
      ownerTurn = { id: ownerTurnId, state }
      report('owner-turn', { state })
    })
    async function submit(text) {
      submittedText = text
      ownerTurn = undefined
      report('service-submit')
      assert.equal((await channel.call('text', text)).accepted, true)
    }
    async function remember(name, value) {
      await submit(`记住 ${name}：${value}`)
      const reply = await wait(() => ownerTurn?.state === 'idle' && channel.snapshot().message?.trim(),
        'The model did not complete the exact note command', 180000)
      assert.match(reply, /已保存|已记住|已记录|已更新|saved|remembered|updated/i, 'The model must confirm that the note was saved')
    }
    const idea = useMem0
      ? `我有个想法：名为 ${walkNote} 的命名笔记表示晚间散步计划开启，而且 Weather Widget 当日最低气温低于 22 °C 时，就建议我散步带件薄外套。先简述想法，先别保存成规则。`
      : ideaText
    if (useMem0) {
      await remember(walkNote, walkEnabled)
      report('named-note-command-completed')
    }
    let ownerText = defaultOwnerText, dueAt, at, schedule
    if (pinIdea) {
      await submit(idea)
      await wait(() => ownerTurn?.state === 'idle' && channel.snapshot().message?.trim(),
        'The model did not complete the idea discussion', 180000)
      assert.deepEqual(intentStore().list(), [])
      assert.equal((channel.snapshot().proposals ?? []).length, 0)
      await assert.rejects(lstat(intentStore().file), { code: 'ENOENT' })
      report('idea-discussed', { text: idea, routineExists: false })
      dueAt = Math.ceil((Date.now() + (useMem0 ? 120000 : 180000)) / 60000) * 60000
      const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      at = time.format(dueAt)
      if (useInterval) {
        schedule = { days: 'daily', start: at, end: time.format(dueAt + (useMem0 ? 12 : 6) * 60000), everyMinutes: 1 }
        assert(schedule.start < schedule.end, 'Start the interval acceptance before local midnight')
      }
      const timing = schedule ? `${schedule.start} 到 ${schedule.end} 每 1 分钟` : at
      ownerText = `把刚才的想法保存成 ROUTINE 关注规则。每天上海时间 ${timing} 检查 Weather Widget 的当日最低气温，低于 22 °C 就在 Personal Agent 对话列表里建议我晚间散步带一件薄外套。只使用 Weather Widget 的当日最低气温，只给一个只读建议。`
      if (useMem0) {
        ownerText = `把刚才的想法保存成 ROUTINE 关注规则。每天上海时间 ${timing} 检查。当 Weather Widget 的当日最低气温低于 22 °C，并且名为 ${walkNote} 的命名笔记内容为「${walkEnabled}」时，才建议晚间散步带一件薄外套。把 ${walkNote} 保存为这条规则的命名笔记引用，检查时读取当前值。只用 Weather Widget 的当日最低气温和这一条命名笔记，只给一个只读建议。`
      }
    }
    await submit(ownerText)
    const intent = await wait(() => {
      if (ownerTurn?.state !== 'idle') return false
      const saved = intentStore().list()
      assert.equal(saved.length, 1, 'The completed Weather Intent turn did not save exactly one Intent: ' + (channel.snapshot().message || 'No owner response'))
      return saved[0]
    }, () => 'The Weather Intent turn did not complete: ' + (ownerTurn?.state ?? 'not observed'), 240000)
    report('intent-saved', { revision: intent.revision })
    assert.equal(intent.ownerText, ownerText)
    assert.equal(intent.revision, 1)
    assert.equal(intent.enabled, true)
    assert.equal(intent.ride, undefined)
    assert.deepEqual(intent.memoryKeys, useMem0 ? [walkNote] : [])
    assert.deepEqual(intent.observations, [{ readingId, fields: [field] }])
    const document = parseYaml(await readFile(intentStore().file, 'utf8'))
    assert.equal(document.version, 2)
    assert.equal(document.entries.length, 1)
    const [routine] = document.entries
    assert.equal(routine.id, intent.id)
    assert.equal(routine.ownerText, ownerText)
    if (schedule) assert.deepEqual(routine.when, { type: 'interval-window', timeZone, ...schedule })
    else if (pinIdea) assert.deepEqual(routine.when, { type: 'daily-window', at, timeZone, windowMinutes: 10 })
    else assert.equal(routine.when.type, 'context')
    assert.deepEqual(routine.if.inputs, intent.observations.map(input => ({ type: 'odk-data', ...input })))
    assert.equal(routine.then.type, 'suggestion')
    assert.deepEqual(routine.if.memoryKeys, useMem0 ? [walkNote] : [])
    if (!useMem0) assert.deepEqual(JSON.parse(await readFile(memoryFile, 'utf8')), {})
    report('routine-yaml-verified', { file: ROUTINE_FILENAME })

    const proposals = () => (channel.snapshot().proposals ?? []).filter(p => p.status === 'pending' && p.ruleId === 'intent-' + intent.id)
    if (pinIdea) {
      const refreshed = await freshWeatherAfter(Date.parse(reading.value.asOf), Math.max(1000, dueAt - Date.now() - 1000))
      evidence = refreshed.value
      assert(Number.isFinite(evidence[field]) && evidence[field] < threshold, 'The live Weather Widget must still match the saved condition')
      assert(Date.parse(evidence.asOf) > Date.parse(reading.value.asOf), 'Refresh must obtain a later provider observation')
      assert(Date.now() < dueAt, 'The routine must be pinned before the scheduled check')
      assert.equal(proposals().length, 0, 'The routine must wait for its scheduled check')
      report('routine-pinned-before-due', { text: ownerText, when: routine.when, dueAt: new Date(dueAt).toISOString(),
        value: evidence[field], measuredAt: evidence.asOf })
    }
    const current = await wait(() => {
      const proposal = proposals()[0]
      assert.ok(proposal || !channel.snapshot().proposalError, 'Weather Intent generation failed: ' + channel.snapshot().proposalError)
      if (pinIdea && Date.now() < dueAt) assert.equal(proposal, undefined, 'The model suggestion arrived before the saved time')
      return proposal
    },
      () => 'No suggestion reached the Shell: ' + (channel.snapshot().proposalError || channel.snapshot().message || channel.snapshot().state),
      180000 + (pinIdea ? Math.max(0, dueAt - Date.now()) : 0))
    report('suggestion-published')
    const generation = await wait(() => generationReceipts.find(receipt => receipt.topics.includes(current.ruleId) && receipt.candidates > 0),
      'The resident did not report successful model generation for this Intent')
    assert.equal(generation.model, selectedModel, 'The Intent suggestion must use the resident selected model')
    if (pinIdea) {
      assert.equal(generation.trigger, 'intent_due')
      assert(Date.parse(generation.at) >= dueAt, 'The scheduled model generation must run at or after the saved time')
      assert.equal(typeof current.nextStep, 'string')
      assert(current.nextStep.trim().length > 0)
    }
    report('generation-verified', { model: generation.model, trigger: generation.trigger, at: generation.at })
    assert.equal(current.action, null)
    assert.equal(current.confirmation, '')
    function nodes(node) {
      if (!node) return []
      return [node, ...(node.children ?? node.props?.children ?? []).flatMap(nodes)]
    }
    const elements = nodes(current.ui)
    if (useMem0) {
      assert.equal(elements.filter(node => node.type === 'OwnerStep').length, 1, 'OpenUI must contain exactly one read-only next step')
      assert.equal(elements.some(node => node.type === 'ApprovedAction'), false)
    }
    assert.equal(current.evidence.length, 1)
    const { id: evidenceId, ...source } = current.evidence[0]
    assert.match(evidenceId, /^e\d+$/)
    assert.deepEqual(source, { readingId, field, value: evidence[field], state: 'live', measuredAt: evidence.asOf, ruleId: current.ruleId })
    const { advice } = current
    assert.ok(advice.trim())
    assert.equal(current.offered, true)
    assert.equal((await channel.call('proposal', { type: 'proposal_presented', ids: [current.id] })).accepted, true)
    const readings = elements.filter(node => ['Reading', 'Metric'].includes(node.type)).map(node => node.props)
    assert.match(pinIdea ? [advice, current.nextStep].join(' ') : advice, /jacket|外套/i)
    const temperatureReadings = readings.filter(({ label, value }) => /temperature|气温|温度/i.test(label) && /\d/.test(value))
    for (const { label, value } of temperatureReadings) {
      assert.match(`${label} ${value}`, /°\s*C|℃|摄氏度/i, 'A temperature reading must show degrees Celsius')
    }
    assert.equal(proposals().length, 1)
    report('proposal-verified', { transport: 'private-ndjson' })
    const checkpoint = join(stateDir, 'proactive', 'state.json')
    if (useMem0) {
      const refreshed = await freshWeatherAfter(Date.parse(current.evidence[0].measuredAt), 30000)
      const freshWeather = await wait(() => proposals().find(p => p.id === current.id
        && p.evidence[0]?.measuredAt === refreshed.value.asOf)?.evidence[0],
      'The same suggestion did not receive refreshed live weather evidence')
      await remember(unrelatedNote, unrelatedValue)
      assert.deepEqual(proposals().map(p => p.id), [current.id], 'An unrelated note cannot invalidate the recommendation')
      report('unrelated-note-preserved-card')
      await remember(walkNote, walkPaused)
      await wait(async () => {
        const state = JSON.parse(await readFile(checkpoint, 'utf8'))
        return state.proposals.find(p => p.id === current.id)?.status === 'expired'
      }, 'Changing the referenced note did not expire the saved proposal')
      await wait(() => !proposals().some(p => p.id === current.id), 'Expired proposal remained active')
      assert.equal(proposals().length, 0)
      assert.deepEqual(intentStore().list(), [intent], 'The rule must remain enabled at the same revision')
      assert(Date.now() < dueAt + 12 * 60000, 'The saved schedule was still open')
      assert(Date.now() - Date.parse(freshWeather.measuredAt) < 300000, 'The weather evidence must still be fresh')
      report('referenced-note-expired-card', { status: 'expired', stillEnabled: true, removedFromPending: true })
      resident.kill('SIGTERM')
      await exit
      assert.deepEqual(exited, [0, null], 'Close the resident before opening its native Qdrant store')
      const { createMem0Backend } = await import(integrationURL('personal-agent/src/mem0.mjs'))
      const { createMemoryStore } = await import(integrationURL('personal-agent/src/memory.mjs'))
      const backend = createMem0Backend({ stateDir, env })
      try {
        const notes = createMemoryStore({ stateDir, scope: backend.scope(stateDir, 'notes') })
        assert.deepEqual((await notes.readNamed([walkNote, unrelatedNote])).notes,
          { [walkNote]: walkPaused, [unrelatedNote]: unrelatedValue })
      } finally { await backend.close() }
      report('native-mem0-restart-verified')
      console.log('WEATHER_MEM0_ROUTINE_E2E_PASS ' + JSON.stringify({ arch: process.arch, provider: 'Open-Meteo',
        selectedModel, generationModel: generation.model, trigger: generation.trigger, generatedAt: generation.at,
        dueAt: new Date(dueAt).toISOString(), field, weatherValue: evidence[field], measuredAt: evidence.asOf,
        conversationSave: true, routineRevision: intent.revision, namedNotes: routine.if.memoryKeys, nextStep: current.nextStep,
        openUI: true, nextStepCount: 1, readOnly: true, nativeMem0: true,
        unrelatedNotePreservedProposal: true, expiredAfterReferencedNoteWrite: true, removedFromPending: true,
        routineStillEnabled: true, refreshedWeatherEvidenceAt: freshWeather.measuredAt, transport: 'private-ndjson' }))
      return
    }
    if (schedule) {
      const nextAt = dueAt + schedule.everyMinutes * 60000
      const [hour, minute] = at.split(':').map(Number)
      const nextMinute = String(hour * 60 + minute + schedule.everyMinutes).padStart(4, '0')
      const slot = await wait(async () => {
        if (Date.now() < nextAt) return false
        const claim = JSON.parse(await readFile(checkpoint, 'utf8')).intentClaims.find(item => item.intentId === intent.id)
        return claim?.checkSlot?.slice(11) >= nextMinute && claim.checkSlot
      }, 'The next interval slot was not recorded', Math.max(0, nextAt - Date.now()) + 30000)
      assert.deepEqual(proposals().map(p => p.id), [current.id])
      report('next-slot-deduplicated', { slot, sameProposal: true })
    }
    const matchingProposals = proposals().length
    const result = await channel.call('proposal', { type: 'proposal_respond', id: current.id, decision: 'mute' })
    assert.equal(result.accepted, true)
    await wait(() => intentStore().list().find(saved => saved.id === intent.id)?.enabled === false,
      'Pause reminder did not persist the exact Intent disabled')
    await wait(() => proposals().length === 0, 'The paused Intent retained a pending suggestion')
    report('reminder-paused')
    console.log('WEATHER_INTENT_E2E_PASS ' + JSON.stringify({ arch: process.arch, provider: 'Open-Meteo', readingId,
      field, value: evidence[field], measuredAt: evidence.asOf, conversationSave: true,
      ...(pinIdea ? { discussionBeforeSave: true, savedSchedule: routine.when, dueAt: new Date(dueAt).toISOString(),
        generatedAt: generation.at, trigger: generation.trigger, advice, nextStep: current.nextStep,
        ...(schedule ? { nextSlotDeduplicated: true } : {}) } : {}),
      persistedRevision: intent.revision, matchingProposals, readOnly: true, backendEvidenceVerified: true, reminderPaused: true,
      selectedModel, generationModel: generation.model, routineFile: ROUTINE_FILENAME, memorySeparate: true, temperatureReadings, transport: 'private-ndjson' }))
  } finally {
    unsubscribe?.()
    output?.close()
    if (resident && !exited) resident.kill('SIGTERM')
    try {
      if (exit) await exit
      await channel.close()
    } finally { await rm(root, { recursive: true, force: true }) }
  }
}

module.exports = { verifyWeatherIntent }
