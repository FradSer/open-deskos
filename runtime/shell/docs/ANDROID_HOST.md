# Android host runbook

Android runs the shared MyGo desk with the system appearance by default.
Open `Appearance` to select `Pixel` or another theme.
The Shell saves the choice in `files/odk/appearance.json` inside the app.

[ADR-0037](ARCHITECTURE.md#adr-0037) defines this host.
The [Personal Agent link](ODK_LINK.md#personal-agent-link) carries the public conversation from the desk.
The phone accepts typed input. It has no local model, Node service or microphone permission.

## Toolchain

Use JDK 17, Android SDK platforms 36 and 37, build tools 36.0.0 and NDK 30.0.16248370.
The app uses API 37 for both `compileSdk` and `targetSdk`.
The MyGo library compiles against API 36.
Set `JAVA_HOME` and `ANDROID_HOME` to the local installations.
If `runtime/android/local.properties` exists, check its `sdk.dir` against this SDK.
Set `ANDROID_NDK_HOME` only if this NDK is outside the SDK directory.
The Android Gradle plugin selects the same NDK for the Go compiler and the APK.
Use the Go version and MyGo module in [go.mod](../go.mod).
Use Node 24 or later for the package checks.
Use Android platform tools for device checks.

The [Gradle wrapper](../../android/gradle/wrapper/gradle-wrapper.properties) and [version catalog](../../android/gradle/libs.versions.toml) select the build plugins.
The first build downloads missing dependencies.

## Build and check

Run these commands from the repository root.

```sh
cd runtime/android
./gradlew :app:testDebugUnitTest :app:assembleDebug :app:lintDebug
node --test scripts/check-android.test.mjs
node scripts/check-home-declaration.mjs
cd ../shell
go test ./internal/mobile
node --test tests/android-acceptance.test.js tests/personal-agent-driver.test.js tests/odk-link-personal-agent.test.js
```

On Windows, use `gradlew.bat` for the Gradle command.

Gradle copies the MyGo Android library from the Go module cache to a writable build directory.
The `buildDesk` task compiles [the Android entry point](../cmd/odk-shell/main_android.go) for `arm64-v8a` and `x86_64`.
The APK contains `libmygoapp.so` for both architectures.
It includes the [Shell notices](../assets/) under `assets/notices/`.
The package check verifies both libraries, 16 KiB alignment, the merged manifest and the launcher alias in the packaged manifest.
The mobile Go test uses an in-memory MyGo surface.
These checks do not establish device acceptance.

## Install and run

Use a device with Android API 26 or later and a supported architecture.
The Sony SO-02J with API 23 cannot install this APK.
Obtain authorization before installation or activation.
Set `ANDROID_SERIAL` to the selected device.
Run these commands from `runtime/android`.

```sh
adb -s "$ANDROID_SERIAL" install -r app/build/outputs/apk/debug/app-debug.apk
adb -s "$ANDROID_SERIAL" shell am start -n com.odk.shell/.ShellActivity
```

Updates require the same signing key as the installed app.
Keep the existing app and its private files if Android refuses the update.

## Provision the phone

Use a trusted network. The report token and owner text cross the link in plaintext.
Follow [ADR-0006](ARCHITECTURE.md#adr-0006) when you provision credentials.
Keep the configuration outside the repository.
Set `ODK_PHONE_CONFIG` to a local file with this structure.

```json
{"host":"<desk address>","port":8765,"reportToken":"<report token>","controlCredential":"<control credential>"}
```

Omit `controlCredential` for read-only access.
For an authorized debug build, copy the file directly to private app storage.

```sh
adb -s "$ANDROID_SERIAL" shell -T "run-as com.odk.shell sh -c 'umask 077 && mkdir -p files && cat > files/odk-link.tmp && mv files/odk-link.tmp files/odk-link.json'" < "$ODK_PHONE_CONFIG"
```

Send the app to the background. Open it again.
The host reads `files/odk-link.json` when the activity resumes without a link.
It closes the connection when the activity stops.
Without a valid configuration, the Personal Agent shows the unavailable state.

## Local network access

On Android 17 and later, the [local network permission](https://developer.android.com/privacy-and-security/local-network-permission) controls the direct connection to the configured desk.
Without a valid configuration, the Shell does not request access.

Select `Connect` to request access.
If Android does not show a prompt, check the app permissions in Android Settings.
Return to the Shell after you grant access.
The host checks the permission each time the activity resumes.
It connects automatically if the app already has access or Android uses API 26 through 36.

You can use Home and edit a draft without access.
A status check cannot request access.
The Shell does not send a draft when the link opens.
Android can stop the app process when you revoke access.
The Shell loses unsent text when that process stops.

## Default Home app

The [activity alias](https://developer.android.com/guide/topics/manifest/activity-alias-element) `com.odk.shell.ShellActivity` keeps the launcher entry and the `HOME` role.
The alias opens `dev.mygo.MyGoActivity` as a single task.
Choose the default Home app in Android Settings.

Press Home to open the Shell.
Select `Home settings` to restore a different Home app.
The control follows the current intent, including a new intent in an existing task.
A normal launcher start hides the control.
Back closes the active dialog or returns to the desk.

## Host controls

The [Android application](../../android/app/src/main/kotlin/com/odk/shell/DeskApplication.kt) registers a MyGo plugin.
The [mobile adapter](../internal/mobile/session.go) accepts status requests, connection requests and typed owner turns.
The plugin checks the Home intent before it opens system settings.
A status change from an old connection cannot replace a newer status.

The [control protocol](ODK_LINK.md#submitting-an-owner-turn) preserves the optional reply reference and the original owner text.
A missing or malformed receipt leaves delivery unconfirmed.
The phone never retries the owner turn automatically.
Suggestion actions and voice input stay unavailable on this host.

## Development state

Use a separate development desk with authorized test credentials.
Set `ODK_LINK_TOKEN_FILE` and, for text submission, `ODK_LINK_CONTROL_CREDENTIAL_FILE` to absolute paths.
Run the fixture source from `runtime/shell`.

```sh
export ODK_LINK_PERSONAL_AGENT_SELECTED="$HOME/.local/state/odk-dev/selected"
mkdir -p -m 700 "$(dirname "$ODK_LINK_PERSONAL_AGENT_SELECTED")"
ODK_LINK_PERSONAL_AGENT_DRIVER="$PWD/tests/fixtures/personal-agent-v1.json" \
ODK_LINK_SOCKET="$HOME/.local/state/odk-dev/service.sock" \
node scripts/odk-link-service.js
```

Write a [fixture key](../tests/fixtures/personal-agent-v1.json) to the selection file.
Check that the phone shows `Development` with the selected state.
No fixture enters the APK.

## Device verification

Open the installed Shell on the selected device.
Close all dialogs.
Run this check from `runtime/android`.

```sh
node scripts/check-native-device.mjs --device="$ANDROID_SERIAL"
```

The check reads the installed version, foreground activity and accessibility tree.
It reports only the serial, package and version.
It does not modify display settings, app data or ADB forwards.

Complete the [Android scenarios](../tests/features/android-host.feature) on that device.
Check touch and keyboard input with the desk link disconnected.
Test a new installation on Android 17.
Repeat the test after you update the app from the API 36 build.
Check denial, grant and revocation with a configured desk.
Check foreground recovery after each permission change.
Record whether Android restarted the process.
Make sure that a new connection does not send unsent text.
Select `Pixel`.
Restart the Shell.
Make sure that the Shell still uses `Pixel`.
Check `Instrument`, `Border Beam` and `Liquid Glass`.
Return to `System`.
Check `Home settings` after both launch paths.
Use the development desk to verify disconnection, retained drafts, reply references and read-only refusal.
Record the Android device results separately from desktop and live CM5 acceptance.
