# Personal Agent on Android

## Scope

Use the shared [MyGo desk](../../runtime/shell/internal/desk/) and [conversation](../../runtime/shell/internal/agentui/) on a phone or tablet.
The [Android host](../../runtime/android/) supplies storage, the system Home role and the outbound network connection.
[ADR-0037](../../runtime/shell/docs/ARCHITECTURE.md#adr-0037) defines this boundary.

## Owner experience

Open Personal Agent directly on a narrow display.
Use the toolbar to switch between Personal Agent and the desk.
Use the same conversation controls on a wide display.
Keep the composer available when the keyboard opens.
Follow the Android appearance until the owner selects a theme.
Retain the selected theme after a restart.
Keep system bar icons legible in both light and dark modes.

The owner can read the public history, send text and reply to an available task.
The resident Agent on the desk runs the models and tools.
It supplies the Overview and notifications over [Open DeskOS Link](../../runtime/shell/docs/ODK_LINK.md#personal-agent-link).
Keep the report token in private storage.
Never expose the token to a view or diagnostic report.
The link does not authorize control of Hosted Pi.

Show the last public conversation during a connection failure.
Keep an unsent draft when the owner checks connection status.
Do not replay a submitted request after reconnect.
Hide unavailable desktop commands, microphone controls and private proposal operations.
Keep local timer and calendar functions available.

## Navigation

The owner can use the application as the system Home app or launch it normally.
The host displays Home settings when applicable.
A nested surface receives Back before the desk.
Android handles Back at the root of a regular application.
Do not change the default launcher during an automated check.

## Acceptance

Use the [Android scenarios](../../runtime/shell/tests/features/android-host.feature) and [runbook](../../runtime/shell/docs/ANDROID_HOST.md).
Verify the Go view, link projection and packaged native libraries independently.
Exercise touch, keyboard, Back, the Home intent and theme changes on Android.
Check restart, disconnection and recovery.
Record the OS version, architecture and kind of device.
A desktop fixture or Android emulator cannot establish physical device or live service acceptance.
