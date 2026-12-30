const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { androidPath } = require('./helpers/repo-root')

function source(file) {
  return fs.readFileSync(androidPath('app/src/main/' + file, __dirname), 'utf8')
}

test('Android preserves the existing launcher and data boundary on its native MyGo host', () => {
  const manifest = source('AndroidManifest.xml')
  const activity = manifest.match(/<activity\s[^>]*android:name="dev\.mygo\.MyGoActivity"[^>]*>/)?.[0]
  assert.ok(activity, 'the native host must be the Android activity')
  assert.match(activity, /android:launchMode="singleTask"/)
  assert.match(activity, /android:exported="false"/)
  const alias = manifest.match(/<activity-alias\s[\s\S]*?<\/activity-alias>/)?.[0]
  assert.match(alias, /android:name="\.ShellActivity"/)
  assert.match(alias, /android:targetActivity="dev\.mygo\.MyGoActivity"/)
  assert.match(alias, /android:exported="true"/)
  assert.match(alias, /android\.intent\.category\.HOME/)
  assert.match(alias, /android\.intent\.category\.LAUNCHER/)
  assert.match(manifest, /android:dataExtractionRules="@xml\/private_files"/)
  const rules = source('res/xml/private_files.xml')
  for (const section of ['cloud-backup', 'device-transfer']) {
    const policy = rules.split(`<${section}>`)[1]?.split(`</${section}>`)[0]
    assert.match(policy, /<exclude domain="file" path="\."/)
  }
  assert.match(manifest, /android:allowBackup="false"/)
  assert.match(manifest, /<uses-permission\s+android:name="android\.permission\.ACCESS_LOCAL_NETWORK"/)
  assert.doesNotMatch(manifest, /android\.permission\.(?:RECORD_AUDIO|CAMERA|READ_EXTERNAL_STORAGE|POST_NOTIFICATIONS)/)
})

test('the Android host confines transport and Home settings to a native plugin', () => {
  const app = source('kotlin/com/odk/shell/DeskApplication.kt')
  assert.match(app, /PluginHost\.register\("odk"/)
  assert.match(app, /PluginHost\.onIntent/)
  assert.match(app, /Intent\.CATEGORY_HOME/)
  assert.match(app, /Settings\.ACTION_HOME_SETTINGS/)
  assert.match(app, /File\(filesDir, "odk-link\.json"\)/)
  assert.match(app, /onActivityStopped/)
  assert.doesNotMatch(app, /android\.webkit|addJavascriptInterface|evaluateJavascript/)
})
