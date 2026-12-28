# Quota source

The [service declaration](../src/plugins/data-sources.js) registers `odk.source.quota` on `shell-service`.
The kind is `service`.
The permissions are `source.quota` and `ipc`.
The source requires no other port.

| Provided port | Value |
| --- | --- |
| `odk:source/quota/v1` | Asynchronous `read(options)` and `stop()` |
| `odk:desk-reading/quota/v1` | The `odk.page.quota` reading |

## Provider and service method

The [provider adapter](../src/opencode-go.js) owns provider configuration and account requests.
The `source.quota` capability supplies `read({ signal })` and `onUpdate()`.
The [source](../src/quota-source.js) shares one pending read across callers.
It reuses a completed result for 60 seconds unless the caller requests a forced read.
A rejected operation invalidates the freshness time.
The next request can retry immediately.

`odk-opencode-go-status` accepts a `force` flag.
Only the boolean value `true` requests a forced read.
The [native Widget and App](QUOTA_SURFACE_PLUGIN_CONTRACT.md) use the provider response.
A completed read can notify consumers of a change to `odk.page.quota`.
A failed notification cannot discard the result.

## Data and cleanup

The [Open DeskOS Data reading](../src/plugins/readings/quota.js) preserves each account, provider, plan and group.
Each window has its own label, remaining percentage and reset time.
An available provider response maps to a live reading.
Unconfigured and unavailable readings have a null value.
Shutdown aborts pending work and waits for it to settle.

[Source tests](../tests/quota-source.test.js) cover caching and cancellation.
[Replacement tests](../tests/quota-plugin-parity.test.js) check the service interfaces.
