#!/usr/bin/env node
// The Android composition check.
//
// It points the phone at a desk that cannot answer, and asserts what the Shell
// then says: composition completes, the Agent names the real condition, and the
// host invents nothing. That is the honest unavailable path, which the parity
// gate cannot cover because every parity state comes from a live desk.
//
// The configuration stays in app-private storage during backup and restoration.
//
// Usage: node tests/personal-agent-device-composition.mjs [--device=<adb serial>]
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

import { androidDevice } from './helpers/android-acceptance.mjs'
import { connectShell, launchShell } from '../scripts/lib/android-webview-cdp.mjs'

const run = promisify(execFile)
const args = new Map(process.argv.slice(2).filter((value) => value.startsWith('--')).map((value) => {
  const [key, ...rest] = value.replace(/^--/, '').split('=')
  return [key, rest.join('=')]
}))
const device = androidDevice(args)
const CONFIG = 'files/odk-link.json'
const backup = CONFIG + '.' + randomUUID()
const DEAD_DESK = JSON.stringify({ host: '127.0.0.1', port: 9, reportToken: 'composition-check' })

const adb = async (...list) => (await run('adb', ['-s', device, ...list], { maxBuffer: 32 * 1024 * 1024 })).stdout

// Only fixed commands and the disposable filename enter this app-private shell.
async function runAs(command) {
  return adb('shell', `run-as com.odk.shell sh -c '${command.replaceAll("'", "'\\''")}'`)
}

async function waitForDevtools(deadline) {
  while (Date.now() < deadline) {
    if ((await adb('shell', 'cat', '/proc/net/unix')).includes('webview_devtools_remote_')) return
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error('the WebView devtools socket never appeared')
}

const findings = []
const previous = (await runAs(`if [ -e ${CONFIG} ]; then cp ${CONFIG} ${backup} && echo saved; else echo absent; fi`)).trim()
if (!['saved', 'absent'].includes(previous)) throw Error('Cannot confirm the Android configuration backup')

try {
  await runAs(`printf %s '${DEAD_DESK}' > ${CONFIG}`)
  await launchShell(device)
  await waitForDevtools(Date.now() + 20000)
  const shell = await connectShell(device)
  try {
    await new Promise((resolve) => setTimeout(resolve, 12000))
    const reading = JSON.parse(await shell.evaluate(`JSON.stringify({
      composed: {
        statusBar: !!document.getElementById('status-bar'),
        desk: !!document.getElementById('home-desk'),
        agentPanel: !!document.querySelector('#personal-agent .agent-panel'),
        composer: !!document.querySelector('.agent-composer'),
        conversation: !!document.querySelector('.agent-conversation'),
      },
      unavailable: (() => {
        const notice = document.querySelector('.agent-input-notice')
        const action = notice?.querySelector('button')
        const visibility = { checkOpacity: true, checkVisibilityCSS: true }
        return notice?.checkVisibility(visibility) && action?.checkVisibility(visibility) && !action.disabled &&
          notice.querySelector('span')?.textContent === 'Connection unavailable. Your draft is kept.' &&
          action.textContent === 'Check status'
      })(),
      empty: document.querySelector('.agent-empty') ? document.querySelector('.agent-empty').textContent : '',
      messages: document.querySelectorAll('.agent-message').length,
      notifications: document.querySelectorAll('.agent-notification').length,
    })`))

    for (const [name, present] of Object.entries(reading.composed)) {
      if (!present) findings.push('composition is missing ' + name)
    }
    if (!reading.unavailable) findings.push('the disconnected composer did not offer a status check')
    if (reading.messages !== 0) findings.push('the host showed ' + reading.messages + ' message(s) that no desk produced')
    if (reading.notifications !== 0) findings.push('the host showed ' + reading.notifications + ' notification(s) that no desk produced')
    if (!reading.empty) findings.push('the conversation does not state its empty condition')
  } finally {
    await shell.close()
  }
} finally {
  // Restore what the device had, whatever happened above.
  await runAs(previous === 'saved' ? `mv ${backup} ${CONFIG}` : `rm -f ${CONFIG}`)
  await launchShell(device)
}

for (const finding of findings) console.log('FAIL ' + finding)
console.log('DEVICE_COMPOSITION findings=' + findings.length + ' restored=' + (previous === 'saved'))
process.exit(findings.length === 0 ? 0 : 1)
