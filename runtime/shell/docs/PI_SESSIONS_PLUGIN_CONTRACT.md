# Agent Sessions source

The [service declaration](../src/plugins/data-sources.js) registers `odk.source.pi-sessions` on `shell-service`.
The kind is `service`.
The source requires [`odk:source/link/v1`](ODK_LINK_PLUGIN_CONTRACT.md).
Its permissions are `source.pi-sessions` and `ipc`.

| Port | Value |
| --- | --- |
| `odk:source/pi-sessions/v1` | A callable asynchronous scan with `stop()` |
| `odk:desk-reading/pi-sessions/v1` | An array with the `odk.app.pi-sessions` reading |

## Source selection

The [configured reader](../src/pi-sessions-source.js) uses the local gateway or the configured SSH collector.
The `source.pi-sessions` capability supplies `create()`, `configured()` and `options`.
The configured reader exposes `source` and `read({ signal })`.

A scan requests reporting machines and Hosted Pi sessions from Link.
An empty machine list selects the configured reader.
With reporting machines, the scan uses the Link snapshot.
A failed selected scan remains unavailable.
Hosted Pi sessions can supplement a successful scan only.

## Identity

A session key combines the agent name and the first available identifier from `nativeSessionId`, `uuid` and `sessionId`.
The default agent name is `pi`.
Sessions without an identifier remain separate.
Hosted Pi wins a matching identity, followed by the gateway.
Other duplicates use the newer update or start time.
For equal times, a row with activity takes precedence.
The first occurrence determines the output order.

## Consumers

`odk-pi-sessions` returns the complete scan to the [native views](PI_STATUS_SURFACE_PLUGIN_CONTRACT.md).
The [data reading](../src/plugins/readings/pi-sessions.js) contains activity counts, coverage and up to 20 entries in each session list.
Saved histories do not establish current activity.
A failed scan gives an unavailable reading with a null value.
The [event source](PI_EVENTS_PLUGIN_CONTRACT.md) owns individual event requests.

The source shares concurrent scans.
Shutdown cancels pending reads and waits for owned work.
[Source tests](../tests/pi-sessions-source.test.js) cover selection and merging.
[Replacement tests](../tests/pi-plugin-parity.test.js) cover service compatibility.
