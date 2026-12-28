# Runtime plugin replacement

The [feature matrix](PLUGIN_FEATURE_MATRIX.md) identifies the owner of each feature.
Choose a path that matches the owner and lifetime of the change.

| Goal | Operation | Effect |
| --- | --- | --- |
| Change a built-in MyGo view | Edit the [desk](../internal/desk/) or [Personal Agent](../internal/agentui/) and rebuild | The next executable contains the change. |
| Show or hide an available component | `odk plugin enable <id>` or `odk plugin disable <id>` | Saves a startup preference. |
| Change an available component in this session | Add `--runtime` to enable or disable | Changes the running owner only. |
| Select a reviewed local service or color declaration | `odk plugin link <path> --trust` with the required options | Selects files for the next startup. |
| Select a signed revision | [Native plugin commands](NATIVE_PLUGINS.md) | Changes the saved selection without executing an entry. |
| Replace a running desktop service plugin | [Activate](#signed-service-activation) or [restore](#built-in-service-restoration) | Rebuilds the affected service graph for this session. |
| Change an installed Widget or App | [Package operations](USER_APPLICATIONS.md#install-and-manage) | Verifies an independent package revision. |

Get authorization before activation or rollback.
Use `odk plugin list` and `odk plugin diagnose <id>` to check the owner and current state.
The [CLI](../scripts/odk-plugin-cli.js) also runs as `node scripts/odk-plugin-cli.js` from `runtime/shell`.
Keep trust decisions, keyrings, credentials and private receipts outside a release.

## Declaration and ownership

A trusted service implementation runs in the Node service process.
The [Plugin Host](../src/plugin-host.js) checks declarations and controls resource lifetime.
Capabilities limit the supplied context.
They cannot isolate arbitrary process code.

1. Check the [manifest and factory contract](AI_PLUGIN_GUIDE.md#service-declaration).
2. Confirm the existing ID, host, kind and public port versions.
3. Review each dependency and capability.
4. Use `--replace` when a development link replaces a built-in identity.
5. Specify each permission once with `--grant <capability>`.
6. Check the selected implementation and an actual consumer after startup.

[Development discovery](../src/development-plugins.js) reads `manifest.json` up to 16 KiB.
Service entries must be relative CommonJS `.js` or `.cjs` files inside the selected directory.
A linked directory remains mutable.
A development selection and a signed selection cannot own the same ID.

[Service composition](../src/plugins/main-composition.js) requires the original host and kind for a replacement.
The provided interface set must match the original or a declared compatible set.
The Host rejects duplicate identities, conflicting providers, missing required dependencies and dependency cycles.
The service reports discovery or composition failures.
Check diagnosis before assuming that any selected code ran.

## Signed service activation

The operator command is `odk plugin activate <id> --runtime`.
The [inventory resolver](../src/plugin-runtime-management.js) must find one owner on an available authenticated channel.
Only `shell-service` supports implementation activation.
The [control endpoint](../src/plugin-control.js) protects its own identity and refuses request-supplied code, revisions and paths.

The [activator](../src/native-runtime-activation.js) serializes operations.
It checks for an enabled, running plugin and reads the current saved selection when the operation starts.
The [loader](../src/native-plugin-loader.js) checks the current publisher policy, revision bytes, trust record, identity and exact grants.
The service uses its configured `ODK_NATIVE_KEYRING`.
A missing, disabled or invalid selection fails before release.
The service checks eligibility again after capture.

The Host checks the proposed dependency graph before publication.
It stops affected consumers before providers and starts providers before consumers.
A candidate cannot start while the old owner retains resources.
The service reports success only after it observes the selected running factory and version.
Check the returned ID, scope, state, version and revision.
Activation leaves the saved selection unchanged.

## Built-in service restoration

The operator command is `odk plugin restore-default <id> --runtime`.
The service captures built-in definitions during composition.
Restoration uses that definition without a publisher lookup.
The target must have a built-in definition and remain enabled.
The Host can retry retained cleanup for a failed or blocked target.
A successful receipt identifies `implementation: "built-in"`.

Restoration leaves the signed selection unchanged.
The next startup can select it again.
For a persistent change, use the [signed selection controls](NATIVE_PLUGINS.md).
Confirm the resulting state after a fresh process starts.

## In-memory state handoff

An instance can expose `handoff: { schema, capture, restore }`.
The schema is a versioned port name.
Both hooks must run synchronously.
The Host captures affected instances before release and clones each result.
It requires the same schema on the receiving instance.
The Host restores a clone before `start()` and port publication.
A Promise, an invalid schema or an incompatible snapshot fails the transfer.

Keep snapshots independent of files, sockets, timers, live objects and credentials.
Validate received state before applying it.
Define what resets on disable, shutdown and restart.
The handoff covers a replacement inside one process.
Use the owning persistent store for data that must survive process exit.

## Failure and recovery

A direct `host.replace(definition)` requires the same contract, including required ports, optional flags and permissions.
The trusted composition path can request recomposition and validate the proposed graph.
If startup fails, the Host releases candidate resources before attempting to restore the previous factory.
A failed command does not establish that recovery succeeded.

| Observation | Required check |
| --- | --- |
| `blocked` | Check the required provider and its published port. |
| `cleanup-failed` | Locate the retained resource and retry its unfinished release. |
| `cleanup-blocked` | Release the dependent owner before the provider. |
| Timeout, disconnect or invalid receipt | Treat the outcome as unknown. Inspect the owner and consumer before another mutation. |
| Success | Check the consumer, version, state and saved selection independently. |

Test cancellation during capture, release and startup.
Check that retired callbacks cannot publish data or reclaim a resource.
Use the [verification guide](PLUGIN_COVERAGE.md) to report the limits of the evidence.

## Appearance and desk controls

The [desk inventory](../internal/desk/control.go) accepts inventory, enable and disable operations for supported `shell-ui` identities.
It refuses changes to the active or pending App.
The desk reconciles the visible layout and publishes its geometry after a successful change.
UI runtime controls do not replace executable code.

A custom appearance replacement is a declaration for an existing `odk.theme.*` identity.
Use `--trust --replace` for a local link.
Keep the original host, kind, provided interface, theme ID, CSS identifier, font faces and extra rules.
Declare no entry, dependencies or permissions.
Use a nonempty appearance name up to 128 characters.
Only supported palette keys accept hexadecimal colors.
The [validator](../src/appearance-plugins.js) checks these fields at startup.
The service supplies the overrides to the native desk and installed packages.
Select System to return to the platform appearance.
