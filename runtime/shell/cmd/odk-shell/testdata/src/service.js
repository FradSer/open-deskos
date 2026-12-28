'use strict'

// Exercise the production protocol and grants without a live catalog or host.
const { createServiceBridge } = require('../../../../src/service-bridge')
const { startUserAppSystem } = require('../../../../src/user-app-system')
const bridge = createServiceBridge()
const app = { id: 'test-card', kind: 'app', revision: 'a'.repeat(32), dataReads: ['desk.sample', 'desk.private'] }
const widget = { ...app, kind: 'widget', id: 'read-only' }
const catalog = [app, widget]
const html = `<body><p>Mounted package</p><input id="draft"><script>
const root = document.documentElement
root.style.borderRadius = 'var(--odk-radius-tile, 99px)'
let previous = ''
async function report() {
  const theme = root.dataset.theme
  if (previous === theme || innerWidth < 1) return
  const field = document.querySelector('#draft')
  if (!previous) field.value = 'unsent'
  previous = theme
  field.focus()
  const focused = document.activeElement === field
  const faces = theme === 'pixel' ? await document.fonts.load('16px Zpix') : []
  const allowed = await odkPackageData.read('desk.sample')
  const denied = await odkPackageData.read('desk.private')
  odkPackageData.publish({
    draft: field.value, theme, focused, inert: root.inert, scheme: getComputedStyle(root).colorScheme,
    radius: getComputedStyle(root).borderTopLeftRadius, font: getComputedStyle(root).fontFamily,
    pixelFont: faces.length === 1 && faces[0].status === 'loaded',
    allowed: allowed.reading?.value, denied: denied.error,
    isolated: self.origin === 'null' && !window.odkPlatform,
  })
}
new MutationObserver(report).observe(root, {attributes:true, attributeFilter:['data-theme']})
window.addEventListener('resize', report)
window.addEventListener('load', report)
</script></body>`

const methods = new Map()
let mounts = 0
let mounted
const ipc = {
  removeHandler: bridge.ipc.removeHandler,
  handle(name, fn) {
    methods.set(name, fn)
    bridge.ipc.handle(name, async (client, args) => {
      const result = await fn(client, args)
      if (name === 'odk-user-apps-mount' && result.ok) {
        mounts++
        mounted = args
      }
      if (name === 'odk-user-apps-unmount' && result.ok) {
        const late = await methods.get('odk-user-apps-read-data')(client, { ...mounted, readingId: 'desk.sample' })
        bridge.send('released', { mounts, late: late.error })
      }
      return result
    })
  },
}
startUserAppSystem({
  ipc, host: { stateDir: require('node:os').homedir() },
  onCleanup(stop) { bridge.signal.addEventListener('abort', stop) },
  store: {
    getContent: async id => {
      const entry = catalog.find(item => item.id === id)
      return { ok: Boolean(entry), app: entry, html }
    },
    withCurrentRevision: (id, revision, fn) => catalog.some(item => id === item.id && revision === item.revision) && fn(),
  },
  dataGrants: async () => catalog.map(item => ({ appId: item.id, revision: item.revision, readings: ['desk.sample'] })),
  odkData: { registry: {
    read: async id => ({ ok: true, reading: { state: 'live', value: id === 'desk.sample' ? 7 : 8 } }),
    publish(id, report) { bridge.send('report', report); return { ok: true } },
  } },
}).then(bridge.ready)
