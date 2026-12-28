# Built-in App Manager

The [App Manager](../src/plugins/system-channels.js) owns the built-in catalog and foreground state.
The [MyGo desk](../internal/desk/navigation.go) owns the visible App, focus and Back control.
[Installed documents](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md) use a separate catalog.

## Identity and authority

| Field | Value |
| --- | --- |
| ID | `odk.system.app-manager` |
| Host and kind | `shell-service`, `system` |
| Provided port | `odk:system/app-manager/v1` |
| Required ports | None |
| Permissions | `ipc`, `system.app-manager` |

[Native plugins](NATIVE_PLUGINS.md) defines the trust and selection requirements.
A service replacement cannot change the native App list or add a Go view.

## Public interfaces

| Service method | Endpoint call | Result |
| --- | --- | --- |
| `odk-app-manager-list` | `list()` | Installed Apps with their current states |
| `odk-app-manager-state` | `get(appId)` | App state or `null` for an unknown ID |
| `odk-app-manager-intent` | `dispatch(intent)` | Result, ordered trace and applicable transition data |

The [endpoint](../src/app-manager-endpoint.js) also provides `foreground()`, `install()`, `remove()`, `start()`, `pause()`, `resume()` and `stop()`.
Each operation except `foreground()` takes an App ID.
An unknown App and a removed App have different errors.
Direct start refuses a second foreground App.
An accepted `open-app` request stops the previous foreground App and starts the target.
An unsuccessful request leaves the previous foreground intact.
The endpoint validates transition data before it accepts `rollback-open` or `rollback-action`.

## Lifecycle and acceptance

The service accepts requests only after startup and before cancellation.
Compatible replacements use `odk:system/app-manager-state/v1` for state transfer.
`captureState()` returns a detached snapshot.
`restoreState(snapshot)` validates the snapshot before it changes the App states or foreground owner.

The connected desk sends `open-app` before mounting a built-in view.
Back sends an `action` request with `stop`.
The desk keeps the App open if the service refuses the stop.
When the service is offline, local navigation remains available.

[Endpoint tests](../tests/app-manager-endpoint.test.js) check state transitions.
[State transfer tests](../tests/app-manager-handoff.test.js) check replacement.
[Desk tests](../internal/desk/surface_test.go) check a failed launch and a close retry.
