# Plugin feature matrix

This matrix maps public behavior to the owner that implements it.
Use [the plugin guide](AI_PLUGIN_GUIDE.md) to choose an extension path.
Use [the verification guide](PLUGIN_COVERAGE.md) to select checks and report limits.
[Product scope](../../../PRODUCT.md) and [Shell terms](../CONTEXT.md) apply to every row.

## Desktop

The [Shell service](../src/service.js) starts the [service definitions](../src/plugins/main-composition.js).
The MyGo desk owns presentation, focus, keyboard input, direct touch and Back.
A service replacement changes its own inputs, outputs and resource lifecycle.
The native view continues to use the declared interface.

| Feature | Service or transport owner | Public consumer |
| --- | --- | --- |
| Personal Agent | `odk.system.personal-agent` and `odk.source.personal-agent-readings` | [Conversation and controls](../internal/agentui/) |
| Remote input | `odk.transport.remote-link` and [Remote Bridge](../../../integrations/remote-bridge/README.md) | [Desk navigation](../internal/desk/navigation.go) |
| Pi sessions, history and completion | `odk.source.pi-sessions`, `odk.source.pi-events` and `odk.source.odk-link` | [Agent Sessions](../internal/desk/sessions.go) |
| Weather and WeRead | `odk.source.weather` and `odk.source.weread` | [Readings](../internal/desk/readings.go) |
| Hydra | `odk.source.hydra` | [Readings](../internal/desk/readings.go) and [Devices](../internal/desk/devices.go) |
| Devices and camera | `odk.source.device-gateway` and `odk.source.camera` | [Devices](../internal/desk/devices.go) |
| Quotas | `odk.source.quota` | [AI usage and quotas](../internal/desk/quota.go) |
| Futu | `odk.service.futu` | [Holdings](../internal/desk/readings.go) and [authorized package display](USER_APPLICATIONS.md#futu-display-reading) |
| Shared data | `odk.system.data`, `odk.system.service-refresh`, `odk.system.service-notifications` and `odk.transport.data` | [Open DeskOS Data](ODK_DATA_SPEC.md) |
| Installed Widgets and Apps | `odk.system.package-catalog` and `odk.system.user-apps` | [Installed package frames](../cmd/odk-shell/documents.go) |
| Built-in App operations | `odk.system.app-manager` | [Navigation](../internal/desk/navigation.go) |
| Plugin status and controls | `odk.system.plugin-diagnostics` and `odk.system.plugin-control` | [CLI](../scripts/odk-plugin-cli.js) and [UI inventory](../internal/desk/control.go) |

[Source definitions](../src/plugins/data-sources.js), [system channels](../src/plugins/system-channels.js) and [desk runtime](../src/plugins/desk-runtime.js) own the exact interfaces.
Use the versioned ports in those declarations when implementing a consumer.

## Native UI

| Behavior | Owner | Change path |
| --- | --- | --- |
| Home, Desk, Reading, Overview and installed App placement | [Desktop layout](../assets/layout.json) and [desk state](../internal/desk/state.go) | Change layout or view code and rebuild. Use the package API for installed placement. |
| Pomodoro, Year progress and clock | [Desk views](../internal/desk/) | Test time boundaries and controls without a service connection. |
| Gamepad and keyboard | [Input handling](../internal/desk/gamepads.go) and [navigation](../internal/desk/navigation.go) | Keep keyboard and touch available if a controller disconnects. |
| System and custom themes | [Appearance](../internal/desk/appearance.go) | Select a theme in Appearance. Use the [declaration contract](RUNTIME_PLUGIN_REPLACEMENT.md#appearance-and-desk-controls) for color overrides. |
| Generated content | [Personal Agent controls](../internal/agentui/content.go) | Use shared primitives and preserve the original action identity. |
| Package content | [Desktop WebView sandbox](../internal/packages/) | [Verify the package](USER_APPLICATIONS.md#verify) and its exact revision separately. |

## Other hosts

Android starts the same native desk with [mobile transport](../internal/mobile/).
The phone uses its [Android Host](ANDROID_HOST.md) for the foreground connection, system bars and Home settings.
It does not start a desktop service, install desktop packages or own resident model execution.

The [Personal Agent](../../../integrations/personal-agent/README.md), [Remote Bridge](../../../integrations/remote-bridge/README.md) and [Service Runtime](../../../integrations/service-runtime/README.md) retain their own resources.
The [management inventory](../src/plugin-runtime-management.js) locates enabled control endpoints.
Check the owning runtime before making a compatibility claim.
Use each peripheral's hardware acceptance procedure for its physical interfaces.
