const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const renderer = path.join(__dirname, '../src/renderer')
const css = fs.readFileSync(path.join(renderer, 'shell.css'), 'utf8')

for (const probe of ['odk-scroll-probe.cjs', 'odk-weread-probe-main.cjs']) {
  test(`${probe} loads its own renderer or the selected release and fails on a missing renderer`, async () => {
    const source = fs.readFileSync(path.join(__dirname, probe), 'utf8')
    const selected = path.resolve(__dirname, '../../release with spaces')
    for (const [root, missing] of [[undefined, false], [selected, false], [selected, true]]) {
      const loaded = [], exits = []
      const app = { whenReady: async () => {}, exit: code => exits.push(code) }
      class BrowserWindow {
        async loadFile(file) {
          loaded.push(file)
          if (missing) throw Error('Missing renderer')
        }
        webContents = { executeJavaScript: async () => ({}) }
      }
      await vm.runInNewContext(source, {
        __dirname, process: { env: { ODK_SHELL_ROOT: root }, cwd: () => path.resolve(__dirname, '../../other') },
        require: name => name === 'electron' ? { app, BrowserWindow } : require(name),
        setTimeout: callback => callback(), console: { log() {}, error() {} },
      })
      assert.deepEqual(loaded, [path.join(root || path.dirname(__dirname), 'src/renderer/index.html')])
      assert.deepEqual(exits, [missing ? 1 : 0])
    }
  })
}

test('Pi summary scales with the tile and compact numerals have no competing shrink override', () => {
  assert.match(css, /\.pi-widget-summary \{[^}]*font-size: clamp\(14px, 5cqi, 20px\)/)
  assert.doesNotMatch(css, /font-size: clamp\(48px, 24cqi, 96px\)/)
})

test('WeRead fits the excerpt to available height with a readable floor', () => {
  const source = fs.readFileSync(path.join(renderer, 'plugins/weread/typography.js'), 'utf8')
  assert.match(source, /size > 14 && text.scrollHeight > height/)
})
