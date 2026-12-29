#!/usr/bin/env node
// An operator opens the installed desk first. Never print dumpsys or owner text.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'

function adb(args) {
  const command = spawnSync('adb', args, { encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
  if (command.status !== 0) throw new Error('ADB failed. Check the selected device and its authorization.')
  return command.stdout
}

export function checkNativeDevice(serial, run = adb) {
  assert.ok(typeof serial === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,255}$/i.test(serial),
    'Select a device serial with --device=<serial> or ANDROID_SERIAL.')
  const read = (...args) => run(['-s', serial, ...args])
  const pkg = read('shell', 'dumpsys', 'package', 'com.odk.shell')
  const version = pkg.match(/\bversionName=([0-9][\w.+-]*)/)?.[1]
  const versionCode = Number(pkg.match(/\bversionCode=(\d+)/)?.[1])
  const targetSdk = Number(pkg.match(/\btargetSdk=(\d+)/)?.[1])
  assert.ok(version && versionCode >= 3 && targetSdk >= 37, 'Install the Android 17 Shell build first.')
  const activity = read('shell', 'dumpsys', 'activity', 'activities')
  assert.ok(/(?:topResumedActivity|mResumedActivity|ResumedActivity)[^\n]*\bcom\.odk\.shell\/(?:dev\.mygo\.MyGoActivity|(?:com\.odk\.shell)?\.ShellActivity)\b/.test(activity),
    'Open the selected Shell in the foreground.')
  const tree = read('shell', '-tt', 'uiautomator', 'dump', '/dev/tty')
  const nodes = (tree.match(/<node\b[^>]*>/g) || []).filter(tag => tag.includes('package="com.odk.shell"'))
  const labeled = label => nodes.some(node => node.includes(`text="${label}"`) || node.includes(`content-desc="${label}"`))
  assert.ok(!nodes.some(node => node.includes('class="android.webkit.WebView"')), 'Unexpected browser content')
  assert.ok(labeled('Appearance') && ['Show desk', 'Show Personal Agent', 'Personal Agent'].some(labeled),
    'The native desk toolbar is unavailable. Close any dialog and try again.')
  return { serial, package: 'com.odk.shell', version, versionCode }
}

if (import.meta.main ?? (existsSync(process.argv[1] || '') && import.meta.filename === realpathSync(process.argv[1]))) {
  const args = process.argv.slice(2)
  const target = args.length === 0 ? process.env.ANDROID_SERIAL :
    args.length === 1 && args[0].startsWith('--device=') ? args[0].slice('--device='.length) : ''
  try {
    console.log(JSON.stringify(checkNativeDevice(target)))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
