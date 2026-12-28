# Android Shell Host

Android runs the [native Shell](../shell/README.md) through MyGo. The APK contains the shared Go desk and its assets.
The Android host manages the foreground link, launcher intents and access to system Home Settings.
The resident Personal Agent on the desk supplies conversation data.

Use the [Android host runbook](../shell/docs/ANDROID_HOST.md) for the toolchain, build and device checks.
See [ADR-0037](../shell/docs/ARCHITECTURE.md#adr-0037) for the host boundary.
