# Android host runbook

Android runs the shared Shell renderer in a system WebView. It is another Shell Host, not a fork. The build stages the renderer from `runtime/shell/src`. The APK contains build outputs from that shared source. [ADR-0037](ARCHITECTURE.md#adr-0037) owns the decision, and [ODK_LINK](ODK_LINK.md#personal-agent-link) owns the link the phone reads.

The desk owns generation. The phone holds no generator and no fixture, so every word the Personal Agent shows came from the desk.

## Toolchain

| Piece | Version | Location |
| --- | --- | --- |
| JDK | Temurin 17.0.20.1 | `$HOME/.local/share/jdks/temurin-17` |
| Android SDK | platform 34, build-tools 34.0.0, platform-tools 37.0.1 | `/opt/homebrew/share/android-commandlinetools` |
| Gradle | 9.8.1 (wrapper) | `runtime/android` |
| Android Gradle plugin | 9.4.1 | `runtime/android/gradle/libs.versions.toml` |

AGP 9 supplies Kotlin: it brings `kotlin-gradle-plugin` 2.2.10. Do not apply a Kotlin plugin, and do not add a Kotlin version to the catalog.

Export both paths before a build:

```sh
export JAVA_HOME="$HOME/.local/share/jdks/temurin-17/Contents/Home"
```

`runtime/android/local.properties` names the SDK. Do not commit it.

## Build

1. Run `pnpm install` in `runtime/shell` once. The shell document loads markdown-it and highlight.js from that install.
2. Run `pnpm styles` in `runtime/shell` after a renderer style change. The committed `uno.css` is otherwise current.
3. Run `./gradlew assembleDebug` in `runtime/android`.

The `stageRenderer` task copies `runtime/shell/src/renderer/**`, `runtime/shell/src/plugin-host.js`, and the two libraries into a generated asset tree. The tree mirrors the Shell root: `web` holds `src`, and `node_modules` sits beside it. Nothing lands in version control. The staging excludes `renderer/themes/liquid-glass-sdk.js`, which the Shell generates at build time. The task fails with an explicit message when a precondition is missing.

## Provision the phone

Provisioning is out of band, as [ADR-0006](ARCHITECTURE.md#adr-0006) requires. The phone holds its own copy of the link configuration in its private files directory.

1. Write `odk-link.json`:

```json
{"host":"<desk lan address>","port":8765,"reportToken":"<report token>","controlCredential":"<control credential>"}
```

2. Push it, then copy it into the app's private storage:

```sh
adb -s <serial> push odk-link.json /data/local/tmp/odk-link.json
adb -s <serial> shell "run-as com.odk.shell sh -c 'cat /data/local/tmp/odk-link.json > files/odk-link.json'"
```

The report token reads the Personal Agent. The control credential is separate and optional; without it the phone reads the desk and refuses to submit. `run-as` needs a debug or a debuggable build.

Without a configuration file the phone reports `Personal Agent link unavailable`. It dials the desk itself, so the desk gains no inbound port and the phone opens no listener.

## Install and run

```sh
adb -s <serial> install -r app/build/outputs/apk/debug/app-debug.apk
adb -s <serial> shell am start -n com.odk.shell/.ShellActivity
```

One APK serves arm64-v8a and x86_64: the host ships no native library. `minSdk` is 26.

A debug build enables WebView remote debugging. Verification reads the rendered document through the Chrome DevTools Protocol over `adb forward`. The harness selects the `com.odk.shell` process and exact local document. It removes only its own ADB forward.

## Default Home app

`ShellActivity` declares a `MAIN` intent filter with `HOME` and `DEFAULT` categories, in addition to its `LAUNCHER` filter. The declaration makes the Shell a candidate in system Home Settings. It grants no network, bridge, or device authority. [ADR-0037](ARCHITECTURE.md#adr-0037) owns the role.

The operator sets the default Home app on the device. Use the system Home Settings screen or the HOME resolver. The host cannot set itself as the default. On a release older than Android 10, use the Home Settings screen; `cmd package set-home-activity` and `RoleManager` are not available there.

The activity uses `singleTask`, so a later HOME press reuses the running instance through `onNewIntent`. Both `onCreate` and `onNewIntent` set the control's visibility from the current intent's `HOME` category. When the Shell starts through HOME, it shows a host-owned `Home settings` control. The control opens `Settings.ACTION_HOME_SETTINGS` so the owner can restore another Home app. It is not renderer content, and an ordinary launcher start does not draw it. Back still reaches the renderer as Escape, and direct touch and keyboard input remain available without the desk link.

## Host bridge

The renderer reads `window.odkPersonalAgent` through an asynchronous message shim. Android uses `WebViewCompat.addWebMessageListener` for the exact local asset origin. Native code checks the current WebView, `isMainFrame`, the source origin and the current document URL. Body fields cannot grant these permissions. App frames and external documents cannot submit owner requests.

The host refuses external main-page resources and navigation. Status delivery and asynchronous replies also check the document epoch and Shell URL. An old callback cannot deliver into a new document.

The shim forwards the exact optional `replyTo` tuple. CM5 owns validation, session routing, receipt state and public conversation history. Android holds no model or local agent fallback. It does not migrate or invent central history.

Android is text-only. It declares `supportsVoiceInput: false`, and the shared renderer disables its microphone control. The host adds no recording permission or audio capture. Suggestion actions remain unavailable. These limitations do not disable typed input.

The link bounds raw record bytes before decoding and refuses malformed UTF-8. The Personal Agent control role signs the original command bytes. See [the link contract](ODK_LINK.md#submitting-an-owner-turn).

## Development state

The desk marks a frame that its development frame source produced. The phone shows `Development state from the desk` as its own chrome in the corner. The renderer never draws that mark, and a page screenshot cannot contain it.

Select the state on the desk.
Use the same absolute selection file path for the desk service and the parity gate.
Set `ODK_LINK_TOKEN` and `ODK_LINK_CONTROL_CREDENTIAL` in the service environment.

```sh
cd runtime/shell
export ODK_LINK_PERSONAL_AGENT_SELECTED="$HOME/.local/state/odk-dev/selected"
mkdir -p -m 700 "$(dirname "$ODK_LINK_PERSONAL_AGENT_SELECTED")"
ODK_LINK_PERSONAL_AGENT_DRIVER=$PWD/tests/fixtures/personal-agent-v1.json \
ODK_LINK_SOCKET="$HOME/.local/state/odk-dev/service.sock" \
node scripts/odk-link-service.js
```

The socket directory must be owner-only. Write a fixture key into the selection file, for example `idle-reply`, and the desk publishes it within about 500 ms.

## Verification

Run the unit tests:

```sh
cd runtime/android && ./gradlew :app:testDebugUnitTest
```

They read the shared fixture `runtime/shell/tests/fixtures/personal-agent-v1.json`, so a desk contract change fails on the phone.

Use `--device` or set `ANDROID_SERIAL` for each Android check.
Supply the selection file with `--selected` or set `ODK_LINK_PERSONAL_AGENT_SELECTED` in the gate environment.
Command arguments take precedence.
Run the parity gate for each viewport.

```sh
cd runtime/shell
pnpm parity:android -- --viewport=redroid --device="$ANDROID_SERIAL" --selected="$HOME/.local/state/odk-dev/selected"
pnpm parity:android -- --viewport=sony --device="$ANDROID_SERIAL" --selected="$HOME/.local/state/odk-dev/selected"
```

The gate sets the display size and density before it starts the app.
Each host must give two consecutive identical readings within ten seconds.
The gate compares the layout, text, visibility and controls for each state.
It checks the exact number of messages and child agents.
It saves screenshots and a report in a new temporary directory.
Use `--report` to select a directory.
The report identifies both engines. The check fails if the Android engine predates Chrome 111.

The check uses the default Agent name and the Instrument theme without changing saved preferences.
It restores the previous display settings and the selection file after a comparison or a test failure.
It keeps a new selection if the operator changes the file during the comparison.
Check the display settings and the selection file manually if the device disconnects or the process stops unexpectedly.

Run the composition check:

```sh
cd runtime/shell && pnpm composition:android -- --device="$ANDROID_SERIAL"
```

The check connects the phone to a closed port.
The composer must show the connection notice and the `Check status` button.
The host must show no messages or notifications.
The check restores the previous configuration from temporary storage in the app.

Prove the APK carries the shared renderer:

```sh
cd runtime/android && node scripts/check-staged-renderer.mjs
```

It compares the staged asset tree with `runtime/shell/src`. It fails on any difference, any missing file, and any staged file the shared renderer does not have.

Prove the APK answers the HOME intent:

```sh
cd runtime/android && node scripts/check-home-declaration.mjs
```

It reads the merged manifest and the APK badging. It fails when the `MAIN` intent filter does not carry `HOME` and `DEFAULT`, when the `LAUNCHER` filter is missing, or when the launchable activity changes. A negative control refuses a LAUNCHER-only manifest, so the check cannot pass without the declaration.

The two device gates need a connected phone, so they are not part of `pnpm geometry`. Run them with the script names above.

## Device limits

- The reference test device is the redroid Android 14 image at `10.10.0.195:5555` with WebView 125. It is the fidelity target.
- Measured on 2026-11-06, the connected Sony SO-02J runs Android 6.0.1 (API 23) with system WebView `com.google.android.webview` 51.0.2704.81. It is a production build (`ro.debuggable=0`, `dm-verity=enforcing`, OEM unlock `0`); `adb root` is refused. `/data/adb` exists but denies shell access, and a control probe with a fabricated path returns `No such file`, so the directory is real, not a traversal artifact. That directory indicates a systemless root was installed at some point. The current adb shell has no usable `su` in `PATH`, `/system`, `/vendor`, or `/sbin`; no `magisk`, `resetprop`, `ksud`, or `apd` command; no running root daemon; and no third-party root manager app. It cannot write `/system` (read-only) or `/data/adb` (permission denied). Root is therefore unavailable to the host tooling, even though the device was modified. The current `minSdk` is 26. An `adb install` of the debug APK fails with `INSTALL_FAILED_OLDER_SDK` and leaves the device unchanged. The WebView predates the secure `addWebMessageListener` bridge and the renderer's JavaScript. A WebView at the Chrome 111 baseline has no official build for API 23, so rendering on this device needs an owner-performed ROM change and a factory reset, or a renderer transpile that breaks the shared single-source gate. Both are separate, destructive device changes. The earlier note claiming Android 8.0 and Chrome 67 was wrong.
- The phone reads a desk that carries the Personal Agent link. A desk on an older revision refuses the token or closes the link. Deploy the desk revision before you expect phone data.
- Android draws overlay scrollbars and a desktop host reserves a classic scrollbar gutter. The compact layout's scroll containers therefore give the phone about 15 px more content width. The gate accounts for that metric; it is not a renderer difference.
- Hover and pointer media features differ by nature. The renderer uses them for hover affordances only, and no geometry depends on them.

## Not covered

- Voice capture. The microphone control reports the outcome it received and this host captures no audio.
- Live desk verification on CM5. Deployment and activation need separate authorization.
- Frame delivery to the connected Sony SO-02J. Its API 23, Chrome 51 WebView, and unavailable root shell fail the `minSdk` 26 install gate and the renderer engine baseline. Rendering there needs an owner-performed, destructive device change.
