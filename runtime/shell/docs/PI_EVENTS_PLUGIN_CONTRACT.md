# Agent session events

The [service declaration](../src/plugins/data-sources.js) registers `odk.source.pi-events` on `shell-service`.
The kind is `service`.
It provides `odk:source/pi-events/v1` and requires [`odk:source/link/v1`](ODK_LINK_PLUGIN_CONTRACT.md).
The permissions are `source.pi-events` and `ipc`.

## Request and response

The `odk-pi-session-events` handler passes only `cwd`, `sessionId` and `hostedPi` to the source.
Non-string directory and session values become empty strings.
Only the boolean value `true` selects Hosted Pi.

The [source](../src/pi-session-events-source.js) first requests the session events from Link.
The source calls `readLocal(request)` only for `session-log-missing`, `odk-link-unconfigured` or `odk-link-unavailable`.
Other Link results remain authoritative.
Cancellation prevents a new local read.
The callable source exposes `stop()` to drain active requests.
Stopped requests return `ok: false` with reason `pi-source-stopped`.

## Native consumer

The [session view](../internal/desk/sessions.go) reads events while the selected session is open.
A successful response requires an `events` array.
Each event has a nonempty `kind` and a string `text`.
The view identifies truncated responses and folds reasoning by default.
A response for a previous selection cannot update the current session.

[Replacement tests](../tests/pi-plugin-parity.test.js) verify the service methods.
[Source tests](../tests/pi-source-lifecycle.test.js) verify cancellation.
[Desk tests](../internal/desk/surface_test.go) check delayed event delivery.
