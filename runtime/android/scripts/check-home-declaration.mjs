#!/usr/bin/env node
// Check the merged manifest, then verify the launcher and native payload in the APK.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'

const id = 'com.odk.shell'
const component = id + '.ShellActivity'

export function checkPackage({ manifest, badging, xml, entries }) {
  assert.ok(manifest.includes('android:allowBackup="false"'), 'application backup must stay disabled')
  const tags = manifest.match(/<activity-alias\s[\s\S]*?<\/activity-alias>/g) || []
  const alias = tags.find(tag => tag.includes(`android:name="${component}"`))
  assert.ok(alias?.includes('android:targetActivity="dev.mygo.MyGoActivity"') &&
    alias.includes('android:exported="true"'), 'the public launcher must target MyGoActivity')
  const filters = alias.match(/<intent-filter\b[^>]*>[\s\S]*?<\/intent-filter>/g) || []
  const resolves = (...categories) => filters.some(filter => filter.includes('android.intent.action.MAIN') &&
    categories.every(name => filter.includes(`"android.intent.category.${name}"`)))
  assert.equal(manifest.match(/"android\.intent\.category\.HOME"/g)?.length, 1, 'expected one HOME declaration')
  assert.ok(resolves('HOME', 'DEFAULT') && resolves('LAUNCHER'), 'missing default HOME or LAUNCHER intent')
  assert.ok(badging.includes(`package: name='${id}'`), 'unexpected APK application ID')
  assert.ok(badging.includes("targetSdkVersion:'37'"), 'unexpected Android target SDK')
  assert.ok(badging.includes("uses-permission: name='android.permission.ACCESS_LOCAL_NETWORK'"),
    'missing Android local network permission')
  // aapt badging omits activity aliases. Read the binary manifest to verify the exported entry.
  const packaged = xml.match(/^( +)E: activity-alias\b[\s\S]*?(?=^\1E: |(?![\s\S]))/m)?.[0] || ''
  assert.ok(packaged.includes(`="${component}"`) && packaged.includes('="dev.mygo.MyGoActivity"') &&
    /android:exported[^\n]*0xffffffff/.test(packaged), 'unexpected APK alias')
  const intents = packaged.split('E: intent-filter').slice(1).filter(intent => intent.includes('android.intent.action.MAIN'))
  assert.ok(intents.some(intent => intent.includes('android.intent.category.HOME') && intent.includes('android.intent.category.DEFAULT')) &&
    intents.some(intent => intent.includes('android.intent.category.LAUNCHER')), 'missing APK launcher or HOME filter')
  for (const abi of ['arm64-v8a', 'x86_64']) {
    assert.ok(entries.includes(`lib/${abi}/libmygoapp.so`), `missing ${abi} Shell library`)
  }
  for (const notice of ['GO-LICENSES.txt', 'TABLER-LICENSE.txt', 'PIXELARTICONS-NOTICE.md',
    'fonts/OFL-LICENSE.txt', 'fonts/NOTO-SANS-SC-NOTICE.md', 'fonts/ZPIX-NOTICE.md',
    'onee/LICENSE-AGPL-3.0.txt', 'onee/NOTICE.md']) {
    assert.ok(entries.includes(`assets/notices/${notice}`), `missing ${notice}`)
  }
  assert.ok(!entries.some(name => /^assets\/(?:web|host|node_modules)\//.test(name)), 'unexpected desktop assets')
}

if (import.meta.main ?? (existsSync(process.argv[1] || '') && import.meta.filename === realpathSync(process.argv[1]))) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  assert.ok(sdk, 'Set ANDROID_HOME to the installed Android SDK.')
  const buildTools = path.join(sdk, 'build-tools')
  const version = readdirSync(buildTools).filter(v => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
  assert.ok(version, 'Install Android SDK build tools.')
  const exe = name => process.platform === 'win32' ? name + '.exe' : name
  const aapt = path.join(buildTools, version, exe('aapt'))
  const jar = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', exe('jar')) : exe('jar')
  const build = path.resolve(import.meta.dirname, '../app/build')
  const apk = path.join(build, 'outputs/apk/debug/app-debug.apk')
  const options = { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }
  checkPackage({
    manifest: readFileSync(path.join(build, 'intermediates/merged_manifests/debug/processDebugManifest/AndroidManifest.xml'), 'utf8'),
    badging: execFileSync(aapt, ['dump', 'badging', apk], options),
    xml: execFileSync(aapt, ['dump', 'xmltree', apk, 'AndroidManifest.xml'], options),
    entries: execFileSync(jar, ['tf', apk], options).split(/\r?\n/),
  })
  execFileSync(path.join(buildTools, version, exe('zipalign')), ['-c', '-P', '16', '4', apk], options)
  console.log('Android native APK and HOME declaration passed')
}
