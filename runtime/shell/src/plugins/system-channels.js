'use strict'

const { randomUUID } = require('node:crypto')
const { canStopTurn, parseProposalSources, isGmailMessageId, projectConversationFrame } = require('../personal-agent-frame')
const { parseReplyTo } = require('../personal-agent-reply-reference')

const SYSTEM_PORTS = Object.freeze({
  personalAgent: 'odk:system/personal-agent/v1',
  remoteLink: 'odk:transport/remote-link/v1',
  appManager: 'odk:system/app-manager/v1',
  serviceNotifications: 'odk:system/service-notifications/v1',
})

function bind(ctx, channel, handler) {
  const ipc = ctx.capability('ipc')
  ipc.handle(channel, handler)
  ctx.onCleanup(() => ipc.removeHandler(channel))
}

function ownClient(ctx, client, smokeMode) {
  let stopped = false
  const stop = async () => {
    if (stopped) return
    await client.stop()
    stopped = true
  }
  ctx.onCleanup(stop)
  return { start: () => { if (!smokeMode) return client.start() }, stop }
}

function define({ id, name, kind = 'system', port, permission, broadcast = false, create }) {
  return {
    manifest: {
      schemaVersion: 1, id, name, version: '1.0.0', kind, host: 'shell-service',
      provides: [{ interface: port }], requires: [], permissions: ['ipc', permission, ...(broadcast ? ['broadcast'] : [])],
    },
    create,
  }
}

function createSystemChannelPlugins() {
  const frameProviders = new WeakMap()
  return [
    {
      manifest: {
        schemaVersion: 1, id: 'odk.system.personal-agent-diagnostics', name: 'Personal Agent lifecycle diagnosis',
        version: '1.0.0', kind: 'system', host: 'shell-service',
        provides: [{ interface: 'odk:plugin-runtime/personal-agent/v1' }],
        requires: [{ interface: SYSTEM_PORTS.personalAgent, optional: true }], permissions: [],
      },
      create(ctx) {
        return { ports: { 'odk:plugin-runtime/personal-agent/v1': { snapshot() {
          const unavailable = reason => [{ host: 'personal-agent', instance: 'resident', state: 'unavailable', reason, plugins: [] }]
          if (ctx.signal.aborted) return unavailable('stopped')
          const client = ctx.get(SYSTEM_PORTS.personalAgent)
          return typeof client?.diagnose === 'function' ? client.diagnose({ signal: ctx.signal }) : unavailable(client ? 'not-supported' : 'provider-unavailable')
        } } } }
      },
    },
    {
      manifest: {
        schemaVersion: 1, id: 'odk.system.remote-bridge-diagnostics', name: 'Remote Bridge lifecycle diagnosis',
        version: '1.0.0', kind: 'system', host: 'shell-service',
        provides: [{ interface: 'odk:plugin-runtime/remote-bridge/v1' }],
        requires: [{ interface: SYSTEM_PORTS.remoteLink, optional: true }], permissions: [],
      },
      create(ctx) {
        return { ports: { 'odk:plugin-runtime/remote-bridge/v1': { snapshot() {
          const unavailable = reason => [{ host: 'remote-bridge', instance: 'bridge', state: 'unavailable', reason, plugins: [] }]
          if (ctx.signal.aborted) return unavailable('stopped')
          const client = ctx.get(SYSTEM_PORTS.remoteLink)?.client
          return typeof client?.diagnose === 'function' ? client.diagnose({ signal: ctx.signal }) : unavailable(client ? 'not-supported' : 'provider-unavailable')
        } } } }
      },
    },
    {
      manifest: {
        schemaVersion: 1, id: 'odk.system.service-notifications', name: 'Service notification routing',
        version: '1.0.0', kind: 'system', host: 'shell-service',
        provides: [{ interface: SYSTEM_PORTS.serviceNotifications }],
        requires: [{ interface: SYSTEM_PORTS.personalAgent, optional: true }], permissions: ['broadcast'],
      },
      create(ctx) {
        return { ports: { [SYSTEM_PORTS.serviceNotifications]: {
          publish: readingIds => {
            if (ctx.signal.aborted) return
            ctx.capability('broadcast')('odk-data-changed', readingIds)
            return ctx.get(SYSTEM_PORTS.personalAgent)?.servicePush(readingIds)
          },
        } } }
      },
    },
    {
      manifest: {
        schemaVersion: 1, id: 'odk.system.frame-status', name: 'Initial frame status',
        version: '1.0.0', kind: 'system', host: 'shell-service', provides: [],
        requires: [SYSTEM_PORTS.personalAgent, SYSTEM_PORTS.remoteLink].map(interfaceName => ({ interface: interfaceName, optional: true })),
        permissions: ['shell.frames', 'broadcast'],
      },
      create(ctx) {
        const broadcast = ctx.capability('broadcast')
        const frames = ctx.capability('shell.frames')
        const provider = ctx.get(SYSTEM_PORTS.personalAgent)
        if (provider && frameProviders.get(frames) !== provider) broadcast('odk-personal-agent-status', { state: 'unavailable' })
        frameProviders.set(frames, provider)
        const publishBotStatus = () => broadcast('odk-personal-agent-status', projectConversationFrame(ctx.get(SYSTEM_PORTS.personalAgent)?.snapshot() || { state: 'unavailable' }))
        publishBotStatus()
        ctx.onCleanup(frames.subscribe(frame => {
          if (ctx.signal.aborted) return
          publishBotStatus()
          frame.send('odk-remote-link-state', ctx.get(SYSTEM_PORTS.remoteLink)?.status() || { state: 'disconnected', sequence: 0 })
        }))
        return {}
      },
    },
    define({
      id: 'odk.system.personal-agent', name: 'Personal Agent channel', port: SYSTEM_PORTS.personalAgent,
      permission: 'system.personal-agent', broadcast: true,
      create(ctx) {
        const config = ctx.capability('system.personal-agent')
        const broadcast = ctx.capability('broadcast')
        const client = config.create(config.options)
        const snapshot = () => projectConversationFrame(client.snapshot())
        const lifecycle = ownClient(ctx, client, config.smokeMode)
        let pendingToggle = null
        const withTransition = frame => pendingToggle ? { ...frame, state: pendingToggle.state, message: '' } : frame
        let configuration = null
        let lastBriefing = ''
        let lastHydra = 'null'
        ctx.onCleanup(client.subscribe(status => {
          if (status.state === 'unavailable') configuration = null
          if (status.briefing || status.hydra || lastHydra !== 'null') {
            const signature = JSON.stringify([status.briefing, status.hydra])
            if (signature !== lastBriefing) {
              lastBriefing = signature
              const ids = new Set((status.briefing?.items || []).flatMap(item => (item.sources || []).map(source => source.id)))
              if (status.hydra || lastHydra !== 'null') ids.add('odk.tile.hydra')
              lastHydra = JSON.stringify(status.hydra ?? null)
              if (ids.size) broadcast('odk-data-changed', [...ids])
            }
          }
          if (status.toggleRefusal) {
            const { toggleRefusal, ...frame } = status
            if (!pendingToggle?.requestId || pendingToggle.requestId !== toggleRefusal.requestId) return
            pendingToggle = null
            broadcast('odk-personal-agent-status', { ...projectConversationFrame(frame), voiceFailure: toggleRefusal.reason })
            return
          }
          if (pendingToggle?.state === 'starting' && status.state === 'idle') return
          if (pendingToggle?.state === 'sending' && status.state === 'recording') return
          pendingToggle = null
          broadcast('odk-personal-agent-status', projectConversationFrame(status))
        }))
        bind(ctx, 'odk-personal-agent-status', () => withTransition(snapshot()))
        bind(ctx, 'odk-personal-agent-consumer-ready', (event, id) => ({
          accepted: config.isClient?.(event) === true && client.consumerReady?.(id) === true,
        }))
        bind(ctx, 'odk-personal-agent-toggle', () => {
          const current = snapshot()
          if (configuration?.busy || pendingToggle || ['transcribing', 'thinking'].includes(current.state)) return { accepted: false }
          const requestId = randomUUID()
          const sent = client.toggle(requestId)
          if (sent) {
            pendingToggle = { requestId, state: current.state === 'recording' ? 'sending' : 'starting' }
            broadcast('odk-personal-agent-status', withTransition(current))
          } else broadcast('odk-personal-agent-status', { ...current, activated: true })
          return { accepted: sent }
        })
        bind(ctx, 'odk-personal-agent-cancel', event => {
          if (config.isClient?.(event) !== true) return { accepted: false }
          const current = snapshot()
          if (pendingToggle || current.state !== 'recording' || current.cancelInput !== true) return { accepted: false }
          const sent = client.cancelRecording()
          if (sent) {
            pendingToggle = { state: 'sending' }
            broadcast('odk-personal-agent-status', withTransition(current))
          }
          return { accepted: sent }
        })
        bind(ctx, 'odk-personal-agent-stop-turn', (event, ownerTurnId) => {
          if (ctx.signal.aborted || pendingToggle || config.isClient?.(event) !== true) return { sent: false }
          const current = client.snapshot()
          return { sent: canStopTurn(current) && ownerTurnId === current.ownerTurnId && client.stopTurn?.(ownerTurnId) === true }
        })
        bind(ctx, 'odk-personal-agent-bot', async (event, command) => {
          const current = () => !ctx.signal.aborted && config.isClient?.(event) === true
          if (!current() || !client.botCommand) return { ok: false, reason: 'unavailable' }
          const result = await client.botCommand(command)
          return current() ? result : { ok: false, reason: 'unknown' }
        })
        bind(ctx, 'odk-personal-agent-config', async (event, command) => {
          if (config.isClient?.(event) !== true) throw Error('Pi configuration requires a trusted Shell client')
          // A busy Pi login drops toggles without acknowledging them. Hold new
          // input until the active request and any login prompt finish.
          const current = { event, busy: true }
          configuration = current
          try {
            const result = await client.configure(command)
            if (ctx.signal.aborted || config.isClient?.(event) !== true || configuration !== current) return null
            current.busy = ['prompt', 'working'].includes(result?.login?.state)
            const url = result?.login?.event?.url
            if (typeof url === 'string' && url.length <= 2048) {
              try {
                const parsed = new URL(url)
                if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) current.url = url
              } catch { /* A malformed login URL never grants external navigation. */ }
            }
            return result
          } catch (error) {
            if (configuration === current) configuration = null
            throw error
          }
        })
        bind(ctx, 'odk-personal-agent-auth-open', async (event, url) => {
          if (ctx.signal.aborted || config.isClient?.(event) !== true || typeof url !== 'string'
            || configuration?.event !== event || configuration?.url !== url || !config.openExternal) return false
          try { await config.openExternal(url); return true } catch { return false }
        })
        bind(ctx, 'odk-personal-agent-gmail-open', async (event, proposalId, messageId) => {
          if (ctx.signal.aborted || config.isClient?.(event) !== true || !config.openExternal
            || typeof proposalId !== 'string' || !isGmailMessageId(messageId)) return false
          const status = client.snapshot()
          if (status.state === 'unavailable' || status.proposalCapabilities?.read === false) return false
          const proposal = status.proposals?.find(p => p?.id === proposalId)
          if (!proposal || proposal.status !== 'pending' || !proposal.offered || proposal.snoozedUntil > Date.now() || proposal.action !== null
            || (proposal.scheduleExpiresAt !== undefined && !(Date.parse(proposal.scheduleExpiresAt) > Date.now()))
            || parseProposalSources(proposal.sources)?.find(source => source.kind === 'gmail')?.messageId !== messageId) return false
          try { await config.openExternal(`https://mail.google.com/mail/#all/${messageId}`); return true } catch { return false }
        })
        bind(ctx, 'odk-personal-agent-text', async (_event, text, replyTo) => {
          if (configuration?.busy || pendingToggle) return { accepted: false, delivery: 'refused' }
          const reference = replyTo === undefined ? undefined : parseReplyTo(replyTo)
          if (reference === null) return { accepted: false }
          if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > 3000) return { accepted: false }
          if (client.sendTextReceipt) return client.sendTextReceipt(text, reference)
          return { accepted: await (reference ? client.sendText(text, reference) : client.sendText(text)) }
        })
        bind(ctx, 'odk-personal-agent-reply-action', async (event, id) => {
          if (configuration?.busy || pendingToggle) return { accepted: false, delivery: 'refused' }
          if (config.isClient?.(event) !== true || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return {accepted:false}
          return client.replyActionReceipt?.(id) ?? {accepted:false}
        })
        bind(ctx, 'odk-personal-agent-proposal', (_event, command) => {
          if (!command || !['proposal_list', 'proposal_presented', 'proposal_respond'].includes(command.type) || JSON.stringify(command).length > 4096) return { accepted: false }
          if (command.type === 'proposal_respond' && (typeof command.id !== 'string' || command.id.length !== 36
            || (['ride_estimate', 'ride_start'].includes(command.decision) ? command.confirmation !== undefined : !['accept', 'ignore', 'mute', 'done', 'snooze', 'useful', 'irrelevant', 'incorrect'].includes(command.decision))
            || (command.confirmation !== undefined && (typeof command.confirmation !== 'string' || command.confirmation.length > 2048)))) return { accepted: false }
          if (command.type === 'proposal_presented' && (!Array.isArray(command.ids) || command.ids.length > 64 || !command.ids.every(id => typeof id === 'string' && id.length === 36))) return { accepted: false }
          if (command.type === 'proposal_respond') {
            if (configuration?.busy || pendingToggle) return { accepted: false, delivery: 'refused' }
            if (client.proposalResponseReceipt) return client.proposalResponseReceipt(command)
          }
          return { accepted: client.proposalCommand(command) }
        })
        return { ports: { [SYSTEM_PORTS.personalAgent]: client }, ...lifecycle }
      },
    }),
    define({
      id: 'odk.transport.remote-link', name: 'Remote Link channel', kind: 'transport', port: SYSTEM_PORTS.remoteLink,
      permission: 'system.remote-link', broadcast: true,
      create(ctx) {
        const config = ctx.capability('system.remote-link')
        const broadcast = ctx.capability('broadcast')
        const client = config.create({ ...config.options, onRemoteMic: () => broadcast('odk-personal-agent-mic') })
        const lifecycle = ownClient(ctx, client, config.smokeMode)
        let sequence = 0
        ctx.onCleanup(client.onLinkState(state => {
          sequence++
          broadcast('odk-remote-link-state', { state, sequence })
        }))
        ctx.onCleanup(client.onNavigation(direction => broadcast('odk-remote-navigation', { direction })))
        ctx.onCleanup(client.onInput(input => broadcast('odk-remote-input', typeof input === 'string' ? { input } : input)))
        const status = () => ({ state: client.getLinkState(), sequence })
        bind(ctx, 'odk-remote-link-state', status)
        bind(ctx, 'odk-remote-publish-page-state', (_event, state) => client.publishPageState(state))
        return { ports: { [SYSTEM_PORTS.remoteLink]: { client, status } }, ...lifecycle }
      },
    }),
    define({
      id: 'odk.system.app-manager', name: 'Built-in App manager', port: SYSTEM_PORTS.appManager,
      permission: 'system.app-manager',
      create(ctx) {
        const manager = ctx.capability('system.app-manager').create()
        let ready = false
        const admit = callback => (...args) => {
          if (!ready || ctx.signal.aborted) throw Error('App Manager unavailable')
          return callback(...args)
        }
        bind(ctx, 'odk-app-manager-list', admit(() => manager.list()))
        bind(ctx, 'odk-app-manager-state', admit((_event, appId) => manager.get(appId)))
        bind(ctx, 'odk-app-manager-intent', admit((_event, intent) => manager.dispatch(intent)))
        return { ports: { [SYSTEM_PORTS.appManager]: manager },
          handoff: { schema: 'odk:system/app-manager-state/v1', capture: () => manager.captureState(), restore: state => manager.restoreState(state) },
          start() { ready = true }, stop() { ready = false },
        }
      },
    }),
  ]
}

module.exports = { createSystemChannelPlugins, SYSTEM_PORTS }
