# Plugin verification

Use the [feature matrix](PLUGIN_FEATURE_MATRIX.md) to identify the affected owner and consumer.
This page lists repeatable checks.
A test name alone makes no claim about a release or device.
Keep past run logs and retired implementations in Git history.

## Local checks

Run the commands from `runtime/shell` after the [host setup](../README.md).
Use temporary configuration, state, workspace and endpoint directories for integration tests.
Do not point a test at a running owner's control channel.

| Change | Focused check |
| --- | --- |
| Manifest, graph, lifecycle and state transfer | `node --test tests/plugin-host.test.js tests/plugin-host-replacement.test.js tests/plugin-state-handoff.test.js` |
| Selection and runtime activation | `node --test tests/development-plugins.test.js tests/native-plugin-loader.test.js tests/native-runtime-activation.test.js` |
| Authorization and routing | `node --test tests/plugin-control.test.js tests/plugin-runtime-management.test.js tests/plugin-cli-management.test.js` |
| Service boundary | `go test ./internal/service` and `node --test tests/shell-service.test.js tests/service-bridge.test.js` |
| Data providers and consumers | `node --test tests/data-source-plugins.test.js tests/desk-reading-plugins.test.js tests/desk-runtime-plugins.test.js` |
| Appearance declarations | `node --test tests/user-app-context.test.js tests/appearance-development.test.js tests/native-appearance-plugins.test.js` |
| Native views, controls and assets | `go test ./assets ./internal/desk ./internal/agentui ./internal/mobile` |
| Generated services | `node --test tests/generated-plugin-*.test.js tests/generated-service-*.test.js` |
| Installed package contracts | [Package checks](USER_APPLICATIONS.md#verify) |

Use `pnpm run geometry` for changes to the shared native layout.
Use `pnpm run preview:home` for local MyGo fixture images.
A fixture image checks the selected layout with controlled readings.
It cannot establish provider availability, physical input or a hardware display result.

## Native installed desktop acceptance

Build the host executable with `pnpm run build`.
Run `pnpm run test:acceptance` in a graphical session.
The [window checks](../tests/window.acceptance.js) compare System and Pixel and read from a controlled package fixture.
The [verifier checks](../tests/verifier.acceptance.js) cover rejection, bounded execution and process exit.
The [typography checks](../tests/typography.acceptance.js) cover the two package sizes, appearance changes, declared sources and invalid layouts.
Run `pnpm run smoke` for isolated host startup.

For installed package work, check the selected revision, placement, grants, source updates and recovery after restart.
Test failed verification and rollback without changing user state.
Record a successful foreground action separately from catalog or process startup.

## Native Open DeskOS Link source acceptance

Use `node --test tests/odk-link-plugin-parity.test.js tests/odk-link-service.test.js` for source contracts.
Check the [desk consumer](../internal/desk/sessions.go) and the [transport contract](ODK_LINK.md) for changes to live updates.
Run [Android acceptance](ANDROID_HOST.md) for mobile changes.
Keep protocol fixtures, emulator results and physical connections separate.
Check the actual selected host before claiming a cross-machine result.

## Replacement evidence

Use the [runtime contract](RUNTIME_PLUGIN_REPLACEMENT.md) to choose the applicable operations.

1. Run the same public scenarios against the default and selected implementations.
2. Prove that the selected factory owns the tested behavior.
3. Trace a reading or operation through the service and its visible consumer.
4. Check missing dependencies, stale values, cancellation, failed release and retry.
5. Verify retained state, subscriptions and ownership after recovery.
6. Check a fresh process when the claim includes saved selection.
7. Record the exact candidate, host, commands, failures and skipped checks.

Report simulated readings, real providers, physical input and production activation separately.
A local pass cannot establish CM5 presentation, Windows input, camera capture or a live service result.
Use the [release procedure](../README.md) and the applicable host guide for authorized device checks.
