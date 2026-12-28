# Open DeskOS Link source

The [source declaration](../src/plugins/data-sources.js) registers `odk.source.odk-link` as a `service` on `shell-service`.
The source provides `odk:source/link/v1`.
It requires no other port and uses the `source.odk-link` permission.
[Agent Sessions](PI_SESSIONS_PLUGIN_CONTRACT.md) and [session events](PI_EVENTS_PLUGIN_CONTRACT.md) share this port.

## Transport

The [Link client](../src/odk-link-client.js) uses a local socket or named pipe.
The Host owns endpoint selection and authentication.
The capability supplies `options`, `create(options)` and `createTransport(options)`.
The transport exposes `socketPath`, `request(record, options)` and `subscribeCompletions(listener, options)`.
Each version 1 request uses a separate connection.
The default request timeout is two seconds.
The response limit is 2 MiB.

## Source behavior

| Method | Result |
| --- | --- |
| `machines(options)` | Reporting machines or an empty list |
| `snapshot(options)` | Reported sessions or an unavailable snapshot |
| `hostedSessions(options)` | Hosted Pi result with sessions and scan time |
| `sessionEvents(sessionId, options)` | Events and truncation state, or an error reason |
| `conclusions(options)` | Conclusion records or a cursor or availability error |
| `completionStatus()` | Current subscription state |
| `stop()` | Completion of request and subscription cleanup |

## Completion notifications

A configured listener uses a separate `subscribe-completions` connection.
The client accepts only a version 1 `completion` record without additional fields.
The [Shell service](../src/service.js) publishes `odk.app.pi-sessions.completed`.
The native desk then requests a fresh scan.
A notification contains no session content.

The [replacement fixture](../tests/fixtures/odk-link-replacement/entry.cjs) covers session reads and completion notifications.
It omits `conclusions()`.
A replacement that serves conclusion readers must supply that method.
[Transport tests](../tests/odk-link-transport.test.js) check the channel.
[Lifecycle tests](../tests/odk-link-lifecycle.test.js) check cancellation.
