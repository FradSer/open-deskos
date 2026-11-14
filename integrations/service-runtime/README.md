# External service runtime

This operator-owned runtime manages independent Service Plugin revisions.
[Futu](../futu-poller/README.md#external-service-package) is the first packaged service.
The Shell and Personal Bot continue to consume the existing Open DeskOS Data interfaces.

## Generated plugin implementation

[ADR-0041](../../runtime/shell/docs/ARCHITECTURE.md#adr-0041) owns the composition design and staged acceptance gates.
The implementation supports a restricted `generated-v1` Docker profile, exact composition capture, scoped data, and recoverable operator lifecycle commands.
These interfaces are disabled without private operator configuration and current approval.
They do not expose a resident Service mutation tool.
The [acceptance scenarios](features/generated-plugins.feature) include pending provider and device gates.
Python and Node public-interface tests cover the implemented subset; Gherkin has no executable step bindings.

Native operator Python remains trusted execution, not a user-code sandbox.
Generated Services never fall back to that backend.
An existing OpenD remains externally owned.
This implementation changes neither the current NAS Docker OpenD nor the deployed poller.

### Restricted execution and build

A generated manifest declares `executionProfile: "generated-v1"` and Docker execution.
The manager rechecks private build evidence and execution approval before preparation, activation, and rollback.
The profile requires a cached immutable image and rejects environment files, arbitrary mounts, image volumes, and image hooks.
It uses no network, a private IPC namespace, dropped capabilities, and a non-root user.
The root filesystem is read-only; only a bounded 64 MiB temporary filesystem is writable.
Each instance has 512 MiB memory, one CPU, 128 processes, and no automatic restart.
The manager permits at most four owned generated instances per state root, including uncertain resources.
This count is not a machine-wide quota across separate manager roots.
Start and health checks inspect actual container settings before accepting the instance.

The fixed `python-stdlib-v1` builder accepts captured `.py` inputs and `source.json` only.
It refuses package Dockerfiles, dependencies, hooks, links, and undeclared inputs.
The operator selects a cached Python base, target architecture, and protected builder key.
The builder copies a fixed runtime into a scratch image without executing source on the host.
It verifies runtime imports and source identity inside the restricted profile without running the worker.
Its private HMAC statement binds source inventory, image digest, platform, builder identity, and expiry.
This local evidence proves identity under a trusted builder; it does not prove source safety or signed distribution.
The builder creates no execution approval.

```sh
odk plugin service draft /absolute/composition --source /absolute/source --require-ui widget --require-ui app
odk plugin service build /absolute/source --output /absolute/captured-service --config /absolute/private/builder.json
odk plugin service candidate /absolute/composition
```

Use the draft command before the operator build.
Supply one source directory per Service.
Add `--require-ui` for each surface kind that the user requests.
The draft command checks the source inventory and UI reading declarations without starting a runtime.
Record `draftRevision` and `needs-build` separately from the built candidate revision and its approval.
Follow the [generation quality guide](../../runtime/shell/docs/USER_APPLICATIONS.md#generation-quality) for rendered behavior checks.

The source descriptor contains `schemaVersion: 1`, `template: "python-stdlib-v1"`, identity, version, `entry: "worker.py"`, and a hashed `files` inventory.
The private builder configuration contains `schemaVersion`, `builderId`, `baseImage`, `platform`, `keyFile`, `evidenceDirectory`, and `validForSeconds`.
The evidence directory is the manager's `admission/builds` directory.
Admission reads protected keys from `admission/builders/<builderId>.key` and execution grants from `admission/approvals/<revision>.json`.
Each execution grant binds the Service identity, exact revision, profile, normalized binding digest, `data.publish` capability, expiry, and revocation state.
Private directories require mode `0700`; private files require mode `0600`.
Generated bindings contain only `uid`, `gid`, `envFile: null`, and `mounts: []`.
The UID must match the manager owner and must not be root.
See [admission](odk_service_runtime/admission.py) for exact evidence fields and canonical digest rules.

### Composition and data

`plugin.json` references independent `ui`, `services`, `contracts`, and externally owned `dependencies`.
Each UI reference names an existing HTML package path and exact optional revision.
Each Service reference names a generated package path, contract identity, and exact optional revision.
Contracts contain namespaced readings with bounded object schemas and optional scalar `home` declarations.
Dependencies declare protocol compatibility and `ownership: "external"`; they contain no endpoint or lifecycle command.
Capture returns exact UI, Service, contract, and composition revisions without running verification or contacting providers.
Its `verification: "not_run"` result is not an installation receipt.
See [composition capture](odk_service_runtime/composition.py) for exact fields and bounds.

Workers receive a read-only mount at `/run/odk-service` with a dedicated Unix socket and per-generation token.
They never receive the shared Runtime Channel token, Docker socket, manager state, or provider credentials.
The socket permits bounded publication and explicit named registry reads only.
It permits no raw TCP, HTTP, OpenD transaction, arbitrary tool, or forced upstream refresh.
The existing trusted Futu poller remains the provider adapter; generated workers can derive data from approved registry readings.
HTML, `odk_data`, and Overview consume the same registry, including host-owned freshness and producer provenance.
Overview accepts approved scalar fields; bounded collections remain available to granted Apps.
The public API broker retains its private-address refusal and DNS pinning.
This path adds no private network exception to that broker.

The Shell reads selection from the private file named by `ODK_GENERATED_PLUGIN_CONFIG`.
It starts channel reconciliation in the background without awaiting Docker or provider readiness.
Approval expiry, revocation, generation replacement, or disconnection withdraws live values.
Unknown channel ownership requires explicit reconciliation; Shell restart never deletes a saved endpoint automatically.
Unix socket operation requires a common Linux host or explicitly shared Linux socket filesystem.
Docker Desktop containers cannot use a socket hosted by the macOS Shell through a normal file mount.
The local integration test hosts the trusted registry in a separate restricted Linux container to test the wire protocol.
It does not establish macOS desktop, Windows, remote host, or CM5 deployment acceptance.

```sh
odk plugin compose list
odk plugin compose inspect example-plugin
odk plugin compose lock
odk plugin compose recover-lock /absolute/private/stopped-owner.json --trust
odk plugin compose install /absolute/composition --plan /absolute/private/plan.json --trust
odk plugin compose rollback example-plugin --plan /absolute/private/plan.json --trust
odk plugin compose remove example-plugin --plan /absolute/private/plan.json --trust
odk plugin recover-generated-ipc example.service --trust
```

Install also updates an existing composition.
The private plan contains `schemaVersion: 1`, `approvalFile`, `bindings`, `queries`, and `configurationFile`.
Bindings map Service identities to private generated binding files.
Queries map those identities to explicit reading-ID arrays.
The configuration file must equal `ODK_GENERATED_PLUGIN_CONFIG`.
The composition approval contains `schemaVersion: 1`, exact `candidateRevision`, Unix-second `expiresAt`, and `revoked: false`.
Composition approval is additional to each Service's execution approval and build evidence.
UI grants bind exact UI revisions and cannot combine private reads with public API sources or device sends.
The coordinator prepares exact references, journals effects, verifies resources, commits selection, and admits data.
UI-only updates preserve compatible running Services; removal preserves external providers.
The coordinator library preserves explicitly shared references; captured compositions currently request separately owned instances.
Activation and stop compare captured selections to reject concurrent operator replacement.
Uncertain effects block further mutations and require explicit owner/resource reconciliation.
Removal uses retained ownership and exact revision checks even when approval expires or old binding files are absent.
It grants no new execution or disclosure authority.
Installer lock recovery requires a private receipt with `schemaVersion: 1`, exact `ownerToken`, and `ownerStopped: true`.
The operator must establish that the former executor stopped before providing this receipt.
Recovery archives the matching lock; it neither kills a process nor replays a mutation.
The separate composition journal remains blocked until its resource outcome is confirmed.
The coordinator library exposes reconciliation; the CLI does not automatically replay or clear an unknown composition journal.
An interrupted recovery guard also remains blocked for separate operator recovery.

### Remaining gates

This profile eliminates direct egress instead of implementing a general destination proxy.
Generated workers receive no secrets, so a general credential vault and secret collection remain unimplemented.
Additional dependencies, credential-bearing connectors, private TCP destinations, persistent migrations, and native sandboxes require separate implementation and authorization.
Real model drafting, microphone input, physical input under failure, and real Futu/CM5 acceptance remain pending.
Local Docker tests use synthetic data and do not establish provider correctness or kernel isolation against all exploits.

## Host requirements

The manager uses Python 3.10 or later and the Python standard library.
Python services require Linux, a working systemd user manager, and `uv` on the operator's path.
Each service declares its exact Python patch version.
Docker services require an available Docker daemon and an immutable Linux image for the declared architecture.
CM5 uses `linux/arm64`.

The CM5 release includes the manager sources and launcher.
Release packaging excludes virtual environments, tests, credentials, and runtime state.
Packaging does not install backends or enable services.
Installing host prerequisites or activating a device service requires separate operational authorization.

The foreground Python runner also supports local POSIX checks without systemd.
Direct `run` holds a service lease but does not enable a managed unit.
Terminate that foreground runner to stop its local check.
This manager does not implement Windows service supervision.
The existing Futu Windows worker path remains separate.

## Operator commands

Use the installed `odk` CLI when its Shell release includes the service handler:

```sh
odk plugin service list
odk plugin service install /absolute/futu-package --config /absolute/private/bindings.json --trust
odk plugin service inspect odk.futu.poller
odk plugin service enable odk.futu.poller
odk plugin service update /absolute/futu-update --config /absolute/private/update-bindings.json --trust
odk plugin service rollback odk.futu.poller
odk plugin service disable odk.futu.poller
odk plugin service remove odk.futu.poller
```

An independent rollout can preserve the existing Shell release.
An older Shell does not provide `odk plugin service`.
On CM5, use the separate operator launcher at `/home/orangepi/.local/bin/odk-service`.
Run these commands as `orangepi` with its systemd user-session environment.

```sh
/home/orangepi/.local/bin/odk-service list
/home/orangepi/.local/bin/odk-service inspect odk.futu.poller
/home/orangepi/.local/bin/odk-service disable odk.futu.poller
/home/orangepi/.local/bin/odk-service enable odk.futu.poller
```

From a root SSH session, supply that environment explicitly:

```sh
runuser -u orangepi -- env HOME=/home/orangepi \
  XDG_RUNTIME_DIR=/run/user/1000 \
  DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
  /home/orangepi/.local/bin/odk-service list
```

The independent launcher accepts the same arguments after `odk plugin service`.
It selects a manager release separately from `/opt/odk/current`.
Keep manager releases available while managed user units reference their launchers.
See [CONTEXT](CONTEXT.md) for the observed deployment and acceptance state.

Set `ODK_SERVICE_RUNTIME_PYTHON` for the Shell CLI when the operator interpreter has another executable path.
From `runtime/shell`, `pnpm exec node scripts/odk-plugin-cli.js service list` runs the same source command.
The worker interpreter comes from its manifest, independently of the manager interpreter.
For a direct launcher, use `python3 /absolute/release/integrations/service-runtime/service_runtime.py list`.
Supply `--state-dir /absolute/private/root` before the lifecycle command to select another state root.
The default root is `$XDG_STATE_HOME/odk-service-runtime` or `$HOME/.local/state/odk-service-runtime`.

Installation requires `--trust` and selects a prepared revision without starting it.
Updating an enabled service prepares the candidate before stopping the current revision.
Readiness failure stops the candidate before restoring the current revision.
Unknown cleanup blocks further activation.
Retry `disable` to reconcile an interrupted operation.
Confirmed absence completes cleanup; unavailable runtime evidence does not.
An interrupted Docker creation retains its reservation even when the container is temporarily absent.
The daemon can finish creation after its client exits.
Cleanup can resume when the owned container becomes observable.
If it never appears, the reservation requires separate operator recovery; this runtime does not infer completion from elapsed time.

Rollback restores retained code, its environment, and its operator binding references.
Secret file contents and provider state are not versioned or restored.
Removal releases owned processes, units, or containers.
It preserves private state, retained revisions, and external secret files.
List and inspect return saved lifecycle metadata, not continuous health or provider acceptance.
Their public output excludes configuration, credentials, handles, and provider output.

Check the existing Futu user unit and its aliases before migration.
CM5 can use `open-deskos-futu-poller.service`; the standalone template uses `odk-futu-poller.service`.
Disable the actual resident unit through the authorized host workflow.
Confirm its processes have stopped before enabling the managed revision.
Run one Futu supervisor for the existing publication targets.

## Package contract

A package contains `service.json` and exactly the files listed in its `files` inventory.
The manifest uses `schemaVersion: 1` and a stable service `id`, `name`, and `version`.
Identifiers contain lowercase letters, digits, dots, or hyphens and have at most 64 characters.
Inventory entries contain a relative `path` and lowercase SHA-256 `sha256` value, sorted by path.
Links, extra files, undeclared directories, aliases, and parent traversal are refused.
The limits are 128 inputs, 4 MiB per input, 16 MiB total, and a 32 KiB manifest.
The revision is the SHA-256 digest of the canonical manifest, including its file hashes.

A Python `runtime` declares `kind: "python"`, exact `python`, relative `entry`, and optional `args`.
Its inventory includes `pyproject.toml`, `uv.lock`, `.python-version`, and the entry file.
The manager validates the lock before synchronizing a separate `.venv` inside each retained revision.
It verifies the interpreter patch version and suppresses inherited Python and uv overrides.
Reinstalling the selected revision does not synchronize a running environment.

A Docker `runtime` declares `kind: "docker"`, immutable `image`, `platform`, and optional `args`.
Images use `repository@sha256:digest` or a local `sha256:content-id`.
Mutable tags are refused.
The daemon verifies image identity and architecture before creation.
A missing registry digest can be pulled; a missing local content ID fails.

Every manifest declares `health: {"kind":"exec","argv":[...],"timeoutSeconds":10}`.
Python probes run in the retained revision; `{python}` selects its interpreter and `{revision}` selects its directory.
Docker probes run inside the owned container.
Readiness has a maximum 60-second deadline.
`stopTimeoutSeconds` defaults to 20 and has a maximum of 300.
Probe and worker output are discarded because they can contain private provider data.

## Private operator bindings

The configuration file and its parent directory must be canonical, owned by the operator, and private.
Use directory mode `0700` and file mode `0600`.
Environment files have the same requirements and a 64 KiB limit.
These files stay outside packages and releases.

```json
{
  "envFile": "/home/orangepi/.config/odk/services/futu/worker.env",
  "uid": 1000,
  "gid": 1000,
  "mounts": []
}
```

Python processes run as the operator and use host paths from their declared environment file.
Their private persistent directory becomes `HOME` and `ODK_SERVICE_STATE_DIR`.
The manager supplies `ODK_SERVICE_REVISION` and `PYTHONUNBUFFERED`.
Environment values use literal `KEY=value` lines without shell expansion.
Inherited account credentials are not forwarded.
Python runtime overrides and preload settings are refused.

The manager does not forward `XDG_RUNTIME_DIR` to Python services.
Futu requires explicit paths because its managed `HOME` differs from the operator home.
Set these values in the private environment file, with paths for the selected host:

```dotenv
FUTU_RSA_FILE=/home/orangepi/.config/odk/futu-rsa.pem
ODK_FUTU_TARGETS_FILE=/home/orangepi/.config/odk/futu-targets.json
ODK_FUTU_CONTROL=/run/user/1000/odk-futu/control.sock
```

Use `ODK_FUTU_SOCKET` instead of the targets file for a single Unix publication target.
Keep `ODK_FUTU_SERVICE_REVISION` consistent with the Shell expectation.
Retain existing gateway credentials in the private operator configuration.

Docker uses the declared non-root UID and GID.
Mount entries contain absolute `source`, absolute container `target`, and Boolean `readOnly` fields.
File mounts must be read-only.
Only explicit private state or runtime directories should be writable.
System roots, device directories, and Docker socket mounts are refused.
Use container paths inside the Docker environment file.
Futu requires a writable private `HOME` for SDK logs and a private management socket directory.
See the [Futu Docker instructions](../futu-poller/README.md#optional-docker-backend).

## Ownership and limits

The manager serializes mutations and saves resource ownership before external creation.
Python supervision uses a revision-bound systemd user unit and a foreground process-group lease.
Docker supervision uses a random reserved name and exact root, service, and revision labels.
Cleanup verifies ownership independently of retained executable files.
Uncertain outcomes retain handles for later cleanup.
No cleanup operation signals a saved host process identifier.

Python virtual environments isolate dependencies; they are not an operating-system security sandbox.
Trusted Python packages and dependency build hooks retain the operator's native authority.
Do not install untrusted packages.
Docker has a read-only root, dropped capabilities, no privilege escalation, and explicit writable mounts.
It limits memory to 512 MiB, CPU to one core, and processes to 128.
Container restart policy preserves enabled services across daemon restarts.
The manager caller requires authorized Docker daemon access for Docker lifecycle operations.
Container UID settings do not grant that access.
Access to a privileged Docker daemon carries broad host authority.
Provision daemon access through the authorized host workflow.
Legacy profiles enforce no destination allowlist and provide no credential vault or source-to-image proof.
The generated profile instead refuses network and credential access and requires the separate build evidence described above.
Local operator approval is not signed package distribution.

Futu readiness proves local management-channel availability.
It does not prove OpenD connectivity, account authentication, current holdings, or physical CM5 acceptance.
Gateway credentials and the existing NAS FutuOpenD remain external.
This layer does not grant HTML packages native execution or change renderer permissions.
The [Gmail plugin](../gmail/README.md) uses this lifecycle with a private socket and separate Google authorization.

## Verification

Run the host lifecycle suite with `uv run --with pytest pytest` in this directory.
Set `ODK_SERVICE_DOCKER_TEST_IMAGE` to a cached immutable ARM64 image for the offline container check.
The Futu acceptance tests accept staged package paths through their documented test environment variables.
Systemd command tests use a controlled manager substitute; they do not certify a physical CM5 installation.
Set `ODK_GENERATED_BUILD_TEST_IMAGE` for the fixed-template real Docker build check.
Set `ODK_GENERATED_DATA_TEST_PYTHON_IMAGE` and `ODK_GENERATED_DATA_TEST_NODE_IMAGE` for the real container-to-registry check.
All image values must identify cached immutable images for the local Linux architecture.

```sh
ODK_FUTU_ACCEPTANCE_PYTHON_PACKAGE=/absolute/futu-package \
ODK_FUTU_ACCEPTANCE_DOCKER_PACKAGE=/absolute/futu-docker-package \
uv run --with pytest pytest tests/test_futu_acceptance.py
```

The Docker acceptance package must refer to an already cached local image ID.
Both Futu checks use private local fixtures without gateway credentials.
See [CONTEXT](CONTEXT.md) for local checks, observed device acceptance, and remaining limits.
