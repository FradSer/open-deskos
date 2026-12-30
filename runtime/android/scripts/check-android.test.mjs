import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { checkNativeDevice } from './check-native-device.mjs'
import { checkPackage } from './check-home-declaration.mjs'

const alias = 'com.odk.shell.ShellActivity'
const target = 'dev.mygo.MyGoActivity'
const apk = {
  manifest: `<manifest package="com.odk.shell"><application android:allowBackup="false">
    <activity android:name="${target}" android:exported="false" android:launchMode="singleTask"/>
    <activity-alias android:name="${alias}" android:targetActivity="${target}" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.HOME"/>
        <category android:name="android.intent.category.DEFAULT"/></intent-filter>
      <intent-filter><action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity-alias></application></manifest>`,
  badging: "package: name='com.odk.shell'\ntargetSdkVersion:'37'\nuses-permission: name='android.permission.ACCESS_LOCAL_NETWORK'",
  xml: `  E: activity-alias (line=41)
    A: android:name(0x01010003)="${alias}"
    A: android:exported(0x01010010)=(type 0x12)0xffffffff
    A: android:targetActivity(0x01010202)="${target}"
    E: intent-filter (line=45)
      A: android:name(0x01010003)="android.intent.action.MAIN"
      A: android:name(0x01010003)="android.intent.category.LAUNCHER"
    E: intent-filter (line=50)
      A: android:name(0x01010003)="android.intent.action.MAIN"
      A: android:name(0x01010003)="android.intent.category.HOME"
      A: android:name(0x01010003)="android.intent.category.DEFAULT"
  E: receiver (line=56)`,
  entries: ['classes.dex', 'lib/arm64-v8a/libmygoapp.so', 'lib/x86_64/libmygoapp.so',
    'assets/notices/GO-LICENSES.txt', 'assets/notices/TABLER-LICENSE.txt',
    'assets/notices/PIXELARTICONS-NOTICE.md', 'assets/notices/fonts/OFL-LICENSE.txt',
    'assets/notices/fonts/NOTO-SANS-SC-NOTICE.md', 'assets/notices/fonts/ZPIX-NOTICE.md',
    'assets/notices/onee/LICENSE-AGPL-3.0.txt', 'assets/notices/onee/NOTICE.md'],
}

test('APK gate checks both native libraries, package identity, backup policy and launcher', () => {
  checkPackage(apk)
  for (const field of ['HOME', 'DEFAULT', 'LAUNCHER', alias, 'allowBackup="false"', 'targetActivity="' + target + '"']) {
    assert.throws(() => checkPackage({ ...apk, manifest: apk.manifest.replace(field, '') }), field)
  }
  for (const field of ['com.odk.shell', "targetSdkVersion:'37'", 'android.permission.ACCESS_LOCAL_NETWORK']) {
    assert.throws(() => checkPackage({ ...apk, badging: apk.badging.replace(field, '') }), field)
  }
  for (const field of ['HOME', 'DEFAULT', 'LAUNCHER', alias, target, '0xffffffff']) {
    assert.throws(() => checkPackage({ ...apk, xml: apk.xml.replace(field, '') }), field)
  }
  for (const entries of [...apk.entries.slice(1).map(file => apk.entries.filter(f => f !== file)),
    [...apk.entries, 'assets/web/index.html'], [...apk.entries, 'assets/host/bridge.js']]) {
    assert.throws(() => checkPackage({ ...apk, entries }))
  }
})

const fixture = {
  'shell dumpsys package com.odk.shell': 'versionName=0.1.0\n versionCode=3 minSdk=26 targetSdk=37',
  'shell dumpsys activity activities': 'topResumedActivity=ActivityRecord{2dfc u0 com.odk.shell/dev.mygo.MyGoActivity t142}',
  'shell -tt uiautomator dump /dev/tty': '<hierarchy><node package="com.odk.shell" class="android.widget.Button" content-desc="Appearance"/>' +
    '<node package="com.odk.shell" class="android.widget.Button" text="Show desk"/>' +
    '<node package="com.odk.shell" class="android.widget.TextView" text="private conversation"/></hierarchy>',
}
function read(serial, responses = fixture) {
  return checkNativeDevice(serial, args => {
    assert.deepEqual(args.slice(0, 2), ['-s', 'test-phone'])
    const key = args.slice(2).join(' ')
    assert.ok(Object.hasOwn(responses, key), 'unexpected ADB command')
    return responses[key]
  })
}

test('the read-only device check selects one foreground application and reports no owner content', () => {
  assert.deepEqual(read('test-phone'), { serial: 'test-phone', package: 'com.odk.shell', version: '0.1.0', versionCode: 3 })
  for (const serial of ['', undefined, '-a', 'phone\nother']) {
    assert.throws(() => checkNativeDevice(serial, () => assert.fail('must not start ADB')), /serial/i)
  }
})

test('a different activity, browser tree or missing toolbar cannot supply acceptance evidence', () => {
  for (const [value, replacement] of [
    ['com.odk.shell/dev.mygo.MyGoActivity', 'another.app/.Activity'],
    ['class="android.widget.TextView"', 'class="android.webkit.WebView"'],
    ['Appearance', ''], ['Show desk', ''], ['versionCode=3', 'versionCode=2'], ['targetSdk=37', 'targetSdk=36'],
  ]) {
    const responses = Object.fromEntries(Object.entries(fixture).map(([key, data]) => [key, data.replace(value, replacement)]))
    assert.throws(() => read('test-phone', responses), error => !String(error).includes('private conversation'))
  }
})

for (const [file, message] of [
  ['check-home-declaration.mjs', /Set ANDROID_HOME/],
  ['check-native-device.mjs', /Select a device serial/],
]) {
  test(`${file} checks CLI inputs without import.meta.main and stays inert on import`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'odk-android-check-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const script = join(dir, file)
    // Node 24.0 and 24.1 lack import.meta.main. Keep the shebang on the first line.
    const source = readFileSync(join(import.meta.dirname, file), 'utf8')
    writeFileSync(script, source.replace('\n', '\ndelete import.meta.main\n'))
    const result = spawnSync(process.execPath, [script], { env: {}, encoding: 'utf8', timeout: 5000 })
    assert.equal(result.status, 1, result.error?.message || result.stderr)
    assert.match(result.stderr, message)
    await import(pathToFileURL(script))
  })
}
