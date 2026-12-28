# WeRead source

The [service declaration](../src/plugins/data-sources.js) registers `odk.source.weread` on `shell-service`.
The kind is `service`.
The source requires no other port.
The permissions are `source.weread` and `ipc`.

| Provided port | Value |
| --- | --- |
| `odk:source/weread/v1` | `refresh()`, `snapshot()`, `stop()` and optional `readLatest()` |
| `odk:desk-reading/weread/v1` | Highlight reading declarations |
| `odk:plugin-health/odk.source.weread/v1` | Synchronous health status |

## Consumer contracts

The `odk-weread-highlight` handler waits for `refresh()` and returns the current snapshot.
The [native view](WEREAD_SURFACE_PLUGIN_CONTRACT.md) uses this snapshot.
The [data reading](../src/plugins/readings/weread.js) exposes the title, author, excerpt and chapter range without cover data.

| Reading ID | Selection |
| --- | --- |
| `odk.tile.weread` | A highlight from the recent collection |
| `odk.tile.weread.latest` | The newest highlight when `readLatest()` is available |

## Synchronization and cleanup

The [default source](../src/weread-source.js) owns the service credential and cache.
It keeps up to 200 recent highlights.
Normal refresh uses a 30-minute synchronization interval.
The latest reading uses a four-minute interval.
A change to the latest entry can notify consumers through `odk.tile.weread.latest`.
Shutdown cancels active requests and waits for outstanding operations.

The [replacement fixture](../tests/fixtures/weread-replacement/entry.cjs) supplies the ordinary reading only.
[Replacement tests](../tests/weread-plugin-parity.test.js) check the common service behavior.
[Revision tests](../tests/weread-revision.test.js) cover cached and simulated live data.
