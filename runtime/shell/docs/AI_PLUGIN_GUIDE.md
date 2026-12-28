# Develop an Open DeskOS plugin

Choose the host that owns the change.
The shared desktop uses MyGo for built-in views and a local Node process for service plugins.
The [Android Host](ANDROID_HOST.md) uses the same desk with its mobile transport.
Desktop plugin installation and the service process require a desktop Shell Host.

| Task | Entry point |
| --- | --- |
| Create a standalone user Widget or App | [Package format and verification](USER_APPLICATIONS.md) |
| Change a built-in view, status item or navigation | [Native desk](../internal/desk/view.go) and [navigation](../internal/desk/navigation.go) |
| Change Personal Agent presentation | [Shared conversation view](../internal/agentui/screen.go) |
| Add a reading or own a service resource | [Plugin Host](../src/plugin-host.js) and [composition](../src/plugins/main-composition.js) |
| Select a trusted implementation | [Runtime plugin replacement](RUNTIME_PLUGIN_REPLACEMENT.md) |
| Locate a feature and its checks | [Feature matrix](PLUGIN_FEATURE_MATRIX.md) and [verification](PLUGIN_COVERAGE.md) |

## Built-in views

Use [MyGo UI](https://mygo.run/docs/ui) for built-in views.
Keep credentials, provider requests, data normalization and device authorization in the owning service.
Use the existing [desktop client](../internal/service/client.go) and [service bridge](../src/service-bridge.js) for desktop requests and events.
Keep message types and results consistent on both sides.
Add a service handler only when the existing operations cannot supply the view.

1. Define the behavior in the applicable [feature file](../tests/features/).
2. Add a failing test through the consumer that will use the change.
3. Register an App in [navigation](../internal/desk/navigation.go).
4. Place its Widget in [layout.json](../assets/layout.json) if the App has a Widget.
5. Use the same App ID in `opensApp` and in navigation.
6. Check the [desk inventory](../internal/desk/control.go) and reserved grid cells.
7. Run the [applicable checks](PLUGIN_COVERAGE.md).

A Widget shows readings and opens its App.
Put interactive operations in the App.
Use the current desk state for loading, missing data, failure and recovery.
Keep Back, keyboard and direct touch available when optional sources disconnect.
Release timers, observers and subscriptions with `ui.OnCleanup`.
Discard late results after a view closes.
Use the existing generic controls for generated messages.

The `shell-ui` inventory uses `odk.page.*`, `odk.tile.*`, `odk.app.*`, `odk.status.*` and `odk.theme.*` identities.
The Shell compiles the Go views into the executable.
An inventory identity permits supported runtime controls.
It cannot load an external view or execute a script.

## Appearance

System follows the platform by default.
Check both light and dark appearances.
The [desk appearance](../internal/desk/appearance.go) also supplies Pixel, Instrument, Border Beam and Liquid Glass.
Use MyGo palette roles for native controls.
Keep the [shared palette](../assets/appearance.json) and [package tokens](../src/appearance-plugins.js) consistent.
Register both icon variants in [icons.json](../assets/icons.json).
Keep the [Pixelarticons notice](../assets/PIXELARTICONS-NOTICE.md) with the artwork.
Pixel uses the local Zpix font, square corners and Pixelarticons.

Use the [Widget workflow](../../../.agents/skills/odk-widget/SKILL.md) for typography, spacing, accessibility and interaction checks.
Installed packages inherit the [Appearance Context](USER_APPLICATIONS.md#appearance-theme-tokens-and-fonts).
They cannot access the desk or its private controls.

## Service declaration

A trusted service plugin exports `create(ctx)` from a CommonJS module.
The [manifest validator](../src/plugin-host.js) checks the identity, host, kind, name and three-part version.
Each provided or required interface has an exact version.
Declare optional dependencies with `optional: true` in `requires`.
Declare only the capabilities that this implementation needs.

A minimal local service uses these two files.

`manifest.json`

```json
{
  "schemaVersion": 1,
  "id": "odk.example.counter",
  "name": "Counter",
  "version": "1.0.0",
  "kind": "service",
  "host": "shell-service",
  "entry": "index.cjs",
  "provides": [{ "interface": "odk:example/counter/v1" }],
  "requires": [],
  "permissions": []
}
```

`index.cjs`

```js
exports.create = function create(ctx) {
  let count = 0
  return {
    ports: { 'odk:example/counter/v1': { read: () => count } },
    start() {
      const timer = setInterval(() => { count += 1 }, 1000)
      ctx.onCleanup(() => clearInterval(timer))
    },
  }
}
```

This example provides an internal port.
A consumer must declare that port to use it.
For a public reading, follow the [Open DeskOS Data contract](ODK_DATA_SPEC.md).
The composition collects `odk:desk-reading/<name>/v1` and `odk:desk-service-readings/<name>/v1` providers.
Use synchronous reading declarations and unique IDs under the plugin namespace.
Preserve existing reading identities when replacing a source.

### Supplied context

| Member | Contract |
| --- | --- |
| `ctx.get(port)` | Return a declared dependency. An unavailable optional dependency returns `null`. |
| `ctx.capability(name)` | Return a declared capability that the host supplied. |
| `ctx.signal` | Cancel outstanding work when the host stops this instance. |
| `ctx.onCleanup(fn)` | Register a release operation when the plugin acquires a resource. |

The Host validates dependencies and grants before it calls the factory.
Return an object with every declared `ports` entry and no extra ports.
The Host publishes ports after `start()` succeeds.
It stops consumers before their providers.
It withdraws ports, aborts outstanding work and calls `stop()`, `destroy()` and registered cleanup functions.
The Host runs cleanup functions in reverse registration order.
A failed release keeps its owner until a retry succeeds.

### Trusted replacement composition

Use [the development loader](../src/development-plugins.js) for a reviewed local directory.
Use [signed revisions](NATIVE_PLUGINS.md) for a selected packaged implementation.
Both paths require explicit trust and matching grants.
Service code runs with the process permissions.
A signature authenticates selected files.
It cannot restrict their execution.

The separate [replacement contract](RUNTIME_PLUGIN_REPLACEMENT.md) covers identity checks, state transfer, activation and recovery.
Use [the CLI](../scripts/odk-plugin-cli.js) to inspect available operations.
Keep deployment, activation and rollback separate from source verification.
