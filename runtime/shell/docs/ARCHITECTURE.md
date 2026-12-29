# Shell architecture and decisions

The shared Shell runs on Linux, Windows x64, macOS and Android.
CM5 with Linux arm64 is the reference desktop host.
These records retain stable decision IDs.
Acceptance of a decision does not certify every implementation or device.

Read [CONTEXT](../CONTEXT.md) for terms, [runtime README](../README.md) for development/releases, and [CONFIGURATION](CONFIGURATION.md) before changing host settings. Current interfaces belong to [AI_PLUGIN_GUIDE](AI_PLUGIN_GUIDE.md), [USER_APPLICATIONS](USER_APPLICATIONS.md), [ODK_LINK](ODK_LINK.md), [ODK_DATA_SPEC](ODK_DATA_SPEC.md) and [VOICE_FEEDBACK](VOICE_FEEDBACK.md). Product and visual rules belong to [PRODUCT](../../../PRODUCT.md) and [DESIGN](../../../DESIGN.md).

## Current decisions

<a id="adr-0043"></a>
### ADR-0043: MyGo Native UI owns the Shell

Use [MyGo UI](https://mygo.run/docs/ui) for the desk, Apps, Personal Agent and system controls.
[go.mod](../go.mod) pins the runtime.
The [desktop entry point](../cmd/odk-shell/main.go) supplies `ui.View` as the content of `mygo.NewWindow`.
Android supplies the same views through its native host.
Use a normal host window unless the operator requests a Panel.
Keep the host palette and preferences on a clean installation.
Save each explicit theme selection in user state.
See [DESIGN](../../../DESIGN.md) for appearance and layout.

The [desk](../internal/desk/) owns navigation, focus and view lifetime.
[Personal Agent](../internal/agentui/) owns conversation presentation.
The resident Agent retains model execution, transcripts and authorization.
The desktop [local service](../src/service.js) owns integrations, plugin lifecycle and hardware access.
The [Go client](../internal/service/client.go) sends bounded JSON messages through private process pipes.
Each request has an identity.
A disconnect fails outstanding calls without replaying writes.
The desk keeps local input, the timer and the calendar available.

Only installed HTML packages and their verifier use the system WebView.
[Document mounts](../cmd/odk-shell/documents.go) bind one page, revision and temporary frame identity.
[The document server](../internal/packages/server.go) accepts messages only from the owning page.
A document cannot select its own revision or gain a general service binding.
The service checks grants before each operation.
Release the frame when the view closes.


<a id="adr-0001"></a>
### ADR-0001: Transport-independent Remote Link

The standalone Node.js Remote Bridge owns Remote Control I/O and a replaceable transport adapter.
The Shell owns page state. Their Unix socket is mode `0600`.
The wired adapter uses USB HID for input and USB CDC for state.
The selected C6/ESP-NOW profile carries versioned Remote Messages without USB control fallback.
ADR-0038 extends peripheral access through the same Bridge owner.
Wireless deployment requires separate hardware acceptance; see [C6-GATEWAY](C6-GATEWAY.md).

<a id="adr-0002"></a>
### ADR-0002: Shared runtime and research boundary

CM5 remains the reference host. S3 Remote and P4 camera/microphone have independent hardware gates. Neither blocks boot or direct touch/keyboard use. Prior P4+C6 OS assets and their Apple USB companion are preserved research. They do not define active releases. The current P4 camera is a separate peripheral. ADR-0035 defines the shared source root.

<a id="adr-0003"></a>
### ADR-0003: Verified package lifecycle

The Shell takes a snapshot of draft bytes and verifies it in a separate, time-limited process.
It publishes the verified revision atomically.
Failure preserves the installed revision.
Rollback repeats verification.
Removal preserves drafts and user data.
[USER_APPLICATIONS](USER_APPLICATIONS.md) defines the manifest, placement, sandbox and acceptance rules.
Verification establishes initial loadability.
It cannot predict future behavior or enforce a live CPU budget.

<a id="adr-0004"></a>
### ADR-0004: Generic P4 UVC/UAC peripheral

P4 exposes composite USB `303a:7002`: UVC MJPEG 1280x720 at 30 fps and UAC 16-bit mono PCM at 16 kHz. It has no CDC metadata, face/owner recognition, enrollment, expression policy or biometric storage. The Face Agent target is withdrawn. Only capture (`p4_sc2336`), encode/push (`p4_uvc_stream`), microphone (`p4_usb_microphone`) and app-owned descriptors (`usb_descriptors.c`) remain in its firmware.

CM5 uses V4L2 and `/dev/odk-p4-camera` without a vendor parser or status service.
Isochronous alt 0 starts each host session at a fresh frame boundary.
With bulk transfers, clients could start in the middle of a frame.
`scripts/p4-camera-acceptance.sh` checks USB identity, V4L2 MJPEG and one bounded frame without storing media.
`scripts/p4-microphone-acceptance.sh` checks the microphone separately.
`idf.py build` with the [P4 toolchain](../../../peripherals/esp32-p4-camera/README.md#build-and-flash) verifies compilation only.
Home column 4 rows 2–3 remain unassigned.

<a id="adr-0006"></a>
### ADR-0006: Package-initiated reporting

A Pi machine opens its Open DeskOS Link to the desk. No inbound access to the machine is required. The dedicated LAN-only service authenticates a per-link token provisioned out of band. One link reports many sessions and bounded events. Disconnection reports unavailable. A report is neither a synchronized mirror nor control authority. Pulling an endpoint was rejected because it retains the inbound-access problem. ADR-0013 supersedes only the earlier control deferral. [ODK_LINK](ODK_LINK.md) owns reporting and the optional SSH source.

<a id="adr-0009"></a>
### ADR-0009: One plugin model and declared services

Widgets occupy grid cells.
Apps own pages.
A separate Service Plugin can supply readings to either surface.
The Futu poller reads the existing NAS FutuOpenD service.
A failed service reports unavailable and cannot block Shell startup.
Keep credentials and provider access in services.

Installed packages can declare fixed public HTTPS JSON sources through a main-owned broker.
The broker validates installed revisions, pins public DNS addresses, and bounds requests, caching, and response size.
Frames retain their network prohibition.
[USER_APPLICATIONS](USER_APPLICATIONS.md#public-api-data) owns this limited data contract.
It does not implement arbitrary Service Plugin execution or secret collection.

The accepted service design couples manifest declarations, verification, lifecycle, named secrets and enforced egress to an exact revision. [ADR-0041](#adr-0041) separates UI revisions, Service revisions, and private bindings within one plugin composition. Secrets must use system-owned collection/vault paths, never package bytes, releases or plugin-drawn fields. This avoids a separate integration for each account source. It is not evidence that arbitrary installed HTML packages can declare services today: [USER_APPLICATIONS](USER_APPLICATIONS.md) states their current limits. ADR-0026 extends the original Unix-only service endpoint rule.

<a id="adr-0010"></a>
### ADR-0010: Local weather provider

`src/weather-source.js` owns Open-Meteo requests, deduplication, a ten-minute freshness period and a mode-`0600` cache.
The desk requests `odk-weather-status` without provider access.
Reject failed or invalid responses, temperatures outside ±100 and missing daily ranges.
Publish `live`, `stale`, `unavailable` or `unconfigured`.
Keep fixture data out of live readings.

ADR-0029 replaces only the absent-location rule. Smoke constructs an explicit empty location and stays offline. A contested built-in cell reports an installed package's `occupied-placement` without hiding its catalog or losing its bytes. Weather source/layout/density and package placement checks cover fixtures; provider/network/device evidence remains separate. Existing weather geometry uses a 54–70% content envelope, 28% maximum empty band and 10% occupied floor for sparse readings; overflow/clipping rules remain strict.

<a id="adr-0011"></a>
### ADR-0011: Package appearance without authority

The Shell gives verified documents resolved tokens, fonts and a measured radius.
The frame receives its initial appearance before first use.
The `odk-user-app-theme` message updates the document without a reload.
The `odk-user-app://app/font/<id>` route serves only approved local fonts.
Each isolated frame retains its own origin.
It has no host bindings or direct network access.
See [USER_APPLICATIONS](USER_APPLICATIONS.md#appearance-theme-tokens-and-fonts) for authoring and verification.

<a id="adr-0012"></a>
### ADR-0012: Safe multiline Pi results

Results carry multiline Markdown, optional `toolName` and explicit `truncated: true`. ADR-0015 replaces the former 60-event/256 KiB retention with 300 events/1 MiB and keeps every event kind's bounded body. The local collector reads a 2 MiB tail. Open DeskOS Link event frames are bounded at 1 MiB; runtime replies at 2 MiB. Decode UTF-8 across chunks.

Use MyGo Markdown for replies and tool results.
Suppress external link actions.
Show image descriptions without loading remote files.
Keep headings, tables, code and lists.
Pixel uses Zpix for text and code.
Update reporters that discard event bodies.
A bounded tail cannot recover missing events.

<a id="adr-0013"></a>
### ADR-0013: Separate Open DeskOS Link control

A Console opens its own connection to the existing LAN listener. One-shot requests close it; attachment holds it. Reporting transport/backoff remains separate. A Control Credential is distinct from the reporting token and never travels on the wire. A one-time nonce and HMAC proof authorize control. Validate protocol version explicitly. V2 adds control while V1 reporting remains valid.

The Console identity names its machine and Pi session. Verbs are list, launch, attach, prompt, cancel, end and history; replies are state, event, acknowledgement and error. Disconnect/attach elsewhere means detach. Local input stays available. Attribution follows the held Console connection; a Hosted Pi stays alive without it.

Use durable log-entry position for history and live events. Apply each entry's event batch atomically. Attach catches up through an inclusive boundary, then follows later entries. No replay buffer, resync verb, expiring cursor or separate persisted counter is needed. The service calls the separate Pi host daemon; merging them would let a service restart kill sessions.

The listener is an execution surface with the host user's capability. Keep it LAN-only. HMAC removes replayable-secret exposure, not plaintext confidentiality risk. Reusing the report token, sending the control secret, adding another listener and merging connection lifecycles were rejected. SSH polling would duplicate this capability. ACP/MCP were rejected for missing required authorization, durable resumption and multi-client semantics. [ODK_LINK](ODK_LINK.md) owns provisioning/protocol operation.

<a id="adr-0014"></a>
### ADR-0014: Coordinator and full-capability Hosted Pi

One Hosted Pi worker serves voice and Console requests.
The resident delegates coding tasks to this worker.
The worker can commit, push, install, deploy, activate releases, or restart services within the request's authorization.
A transcription error can change a delegated request.

Pi Durable runs the resident, its child agents, and Hosted Pi workers.
[Bot conversations](../../../integrations/personal-agent/docs/AGENT_TASKS.md) separate assignments, direct messages, and room discussions.
Hosted Pi retains its task-control protocol and projects committed entries into Console history.
The [Personal Agent manifest](../../../integrations/personal-agent/package.json) owns their pinned versions.
Installed host CLIs require separate version verification.
Register each reviewed capability once as a Durable tool.
A private Alma analysis asks the current Pi model to select names from the installed catalog.
The provider transport advertises only Code Mode while the execution configuration retains active reviewed names.
Direct and nested calls use the same parameter validation, executor, and turn-level mutation reservations.
Completion, failure, and cancellation deactivate the selected tools.
The [tool selection contract](../../../integrations/personal-agent/docs/CONTRACT.md#tool-selection) defines admission, cancellation, and read-only defaults.
The coding coordinator also registers `read`, `grep`, `find`, and `ls`.
Generic `write`, `edit`, `bash`, and `powershell` remain denied on resume.
The personal profile also denies inspection built-ins.
Missing configured target/project reports unconfigured.
Report the launch receipt and return.
Do not invent a fallback or poll through the long coding turn.

Registered and active tools define the reachable surface.
This is no filesystem, network, credential, or custom-capability sandbox.
Reviewed capabilities run with service-account permissions.
Scripts have no direct Node, filesystem, network, or timer access.
Auxiliary classifier/image execution is disabled.
Failed calls keep partial output.
Completed side effects do not roll back or authorize retry.

Both resident profiles and Hosted Pi read the operator's settings and treat project settings as untrusted.
Hosted Pi loads Pi Durable coding tools and host hooks.
The operator's tool list controls access to built-in tools and command checks.
Nested calls retain the same order confirmation and memory permissions as direct calls.

The host enforces project roots and concurrency limits.
It retains receipts across restarts and prevents automatic replay of interrupted work and uncertain changes.
Candidate checks record process exit and source samples before and after the command.
Samples include tracked changes, executable modes, symbolic link targets and visible untracked files.
They exclude dependencies, ignored files, external services and environment variables.
Matching samples cannot prove that the source stayed unchanged.
The host reports unreadable, unstable or oversized samples as unavailable.

Check results stay in the tool history. Request digests identify repeated requests.
`finished` describes the turn outcome. `verification: not_run` means that no independent verifier ran.
A successful command alone cannot establish test coverage.
SAG2 searches authorized originals from Pi Durable and current owner records with local SQLite FTS5.
The [Personal Agent memory contract](../../../integrations/personal-agent/docs/CONTRACT.md#sag2-memory) defines the storage and access rules.
The private owner `MEMORY.md` supplies standing preferences.
Named notes require an explicit command in the current turn.
[Personal Agent operations](PERSONAL_AGENT_DEPLOYMENT.md) defines the control procedures.

<a id="adr-0015"></a>
### ADR-0015: Live-first Pi Sessions and Pi reading

Session Overview opens on Live.
Working, Idle, Exited and All filter the available sessions.
Live includes running and settled sessions.
The status count stays independent.
A row shows state, goal, directory and activity.
Select a row to open Session Detail.

Show state, directory, elapsed time and the bounded transcript.
Retain up to 64 KiB per result, 16 KiB per reply and 8 KiB per prompt.
Keep up to 4 KiB per thought or tool call.
Limit the stream to 300 events and 1 MiB.
Remove whole oldest events and indicate truncation.
Keep the reading position when the owner scrolls up.
Follow incoming events at the bottom.

Deduplicate one session across reporting machines: prefer events, then newest report. Resolve again in the runtime for older services. Read events from a machine that holds them. Known sessions without events are not missing sessions.

Use Back or Escape to return to the list.
Horizontal switching keeps the session identity and stops at either end.
Test focus and input separately from physical touch, Remote keys, GPU presentation and screen reader acceptance.

<a id="adr-0016"></a>
### ADR-0016: CM5 Mali userspace and display acceptance

The Rockchip 6.1 image has kbase `g21p0-01eac0`, no usable CSF firmware/blob and no panthor/Mesa 24+ route. Pin CSF firmware and `libmali-valhall-g610-g24p0-x11-gbm.so` together from `linux-6.1-stan-rkr4`; g13p0 exposes only EGL 1.4. `scripts/cm5-gpu-userspace.sh` installs them and diverts Mesa sonames into `odk-mesa/` with `dpkg-divert`. `remove` reverses the installation. Restart the graphical session after either operation.

The MyGo Linux host needs GTK 4.14 or later.
Check runtime libraries before staging.
With a [separate graphics runtime](../README.md#separate-cm5-graphics-runtime), the Shell installer keeps the host graphics libraries and drivers.
A virtual display can verify window creation, input logic and rendering.
It cannot verify the Mali driver, display channel order or physical touch.

GLES glamor must use BGRA for its 24-bit and 32-bit formats on this Mali stack.
RGBA formats can make parts of the physical display blue while screenshots remain correct.
The [GPU installer](../scripts/cm5-gpu-userspace.sh) builds a local glamor module with `scripts/cm5-glamor-bgra.sh` and its patch.
It pins Debian source `2:21.1.7-3+deb12u12` and verifies all source archive checksums.

It applies the Debian security patches before the channel format patch.
Xorg loads the local module first; the distribution module stays unchanged.
Installation preserves the original modesetting configuration, and removal restores it unless the operator has changed it.

Update the source version and checksums after an Xorg package update.
Rebuild the module before GPU acceptance.
Verify the module after the graphical session restarts.
A version mismatch fails verification.

User verification reads protected Xorg mappings through the root-owned host tool `/usr/local/libexec/odk-xorg-bgra-verify`.
The GPU installer permits `orangepi` to invoke only this tool without arguments through sudo.
The tool uses a fixed interpreter and environment, and checks the current executable, boot, process start, and module identity.
An unavailable observation fails verification without diagnosing a required graphical restart.

`scripts/start-kiosk.sh` selects HDMI-1 RGB with 8-bit channels when the Rockchip color properties are present.
A DPMS cycle clears stale color conversion before the launcher disables screen blanking.
Device acceptance requires Mali EGL, the loaded BGRA module, correct test colors, and physical display confirmation.
Previous device color readbacks do not establish presentation quality for a new runtime.

Use `scripts/cm5-acceptance.sh` to check the host EGL vendor, Xorg glamor and the installed pair.
Check the renderer inside the selected graphics runtime separately.
Mesa GLX and llvmpipe alone cannot establish hardware acceleration.
Pin both artifacts and their checksums again after a kernel or DDK change.
The firmware interface is `0x1010000`.

<a id="adr-0017"></a>
### ADR-0017: Release-owned toolchain

`packageManager` in [package.json](../package.json) pins pnpm for the local service.
[go.mod](../go.mod) pins the Go baseline and MyGo.
Build a native executable for each desktop target.
The CM5 installer uses Corepack with `COREPACK_ENABLE_PROJECT_SPEC=1` when available.
It also accepts standalone pnpm and checks the exact release version before installation.
Update the declarations and lockfiles together.

Post-activation smoke runs `bash scripts/verify-release.sh` directly. `pnpm run verify-release` can install dependencies inside a sealed release and caused `ERR_PNPM_CMD_SHIM_CHMOD`. A sealed release must not run a dependency pass. `tests/update-runtime-cli.test.js` guards this contract; [runtime README](../README.md) owns release operations.

<a id="adr-0018"></a>
### ADR-0018: Reference-aware release planning

Successful activation returns `pruned: []` and `plannedGc`; it never deletes historical releases.
The unified planner protects current, previous, process and service references, candidate leases, recovery records, explicit pins, and backups.
Incomplete observations block all reclamation candidates. Proposed reclamation never increases available admission capacity.
The planner is read-only. Legacy execution has not migrated to mandatory capacity admission.
Durable admission and interruption tests use disposable fixture directories, not production deployment state.
Trusted terminal receipts can reconcile individual legacy transactions while their backups remain on disk.
Idle gate files require matching closeout coverage and kernel lock observations; an exited worker alone is insufficient.
[RELEASE_CONTROL](RELEASE_CONTROL.md) owns the schema, operating limits, and verification scope.
`tests/runtime-release.test.js` guards activation and historical-release preservation.

<a id="adr-0019"></a>
### ADR-0019: Ready Hosted Pi endpoint descriptor

After binding and becoming ready, the daemon atomically publishes `{version, socketPath, stateDir}` in `$XDG_RUNTIME_DIR/odk/hosted-pi/endpoint.json` (directory `0700`, file `0600`). Withdraw it first on shutdown. Open DeskOS Link reads this descriptor, not `pi-tasks.json`; `ODK_HOSTED_PI_SOCKET` remains the isolated override. Require version 1 and an absolute socket path. Malformed data means no host. A publish failure reports stderr but does not stop voice-driven work. This avoids duplicate configuration and discovery that promises an unready socket.

<a id="adr-0020"></a>
### ADR-0020: Fold reasoning by default

Show one `Thinking…` row at the first thought in each turn.
Only `ODK_PI_REASONING=shown` permits the Shell to display thought bodies.
The host resolves this choice at launch.
The display rule preserves the body limit and truncation flag.
Keep the choice out of the session and Remote controls.

<a id="adr-0021"></a>
### ADR-0021: Tool boxes carry recorded outcomes

Use the current theme for the transcript.
Give each tool a visible pending, successful or failed state.
Use the recorded `toolCall.id`, `toolResult.toolCallId` and `isError`.
A result without an error flag indicates success.
Keep different identities separate.

Pair anonymous calls and results in written order.
Skip orphan results at the start of a truncated window.
Keep an adjacent matching result in its call's block.
A folded thought cannot separate two otherwise adjacent visible rows.
Keep a later result in its original position with the tool name.

`boundedEvent` normalizes the local and Hosted Pi records.
Older sources without call IDs use the ordered fallback.
The [native transcript](../internal/desk/sessions.go) and [event tests](../internal/desk/sessions_test.go) own the reading behavior.

<a id="adr-0022"></a>
### ADR-0022: Separate hover, focus and selection

Pointer movement can highlight a row.
Only activation selects a session.
Keep keyboard focus visible in all themes.
Track the selected session by identity when a new report changes the list order.

<a id="adr-0023"></a>
### ADR-0023: Windows x64 is a supported Shell Host

64-bit Windows is a supported host; Windows on ARM is not. CM5 remains the reference host. `src/platform/` owns process inspection, state/device paths, executable rules and endpoint naming; a second runtime tree was rejected to avoid drifting releases/contracts. ADR-0025/0031 supersede the initial unavailable-link scope. [WINDOWS_HOST](WINDOWS_HOST.md) owns current availability and independent device acceptance.

The optional native reader uses `CreateToolhelp32Snapshot`, `GetProcessTimes` and PEB `ReadProcessMemory`. PowerShell is fallback, not the fidelity authority. A runtime PowerShell P/Invoke probe was rejected because permissions/policy vary. Unreadable work directories stay unknown; absence/build failure cannot block startup. Native artifacts stay out of Git/releases and are built after installation. CM5 bash wrappers and Windows launchers keep separate entry points; macOS/Linux checks cannot prove Windows execution.

<a id="adr-0024"></a>
### ADR-0024: Reuse owner Tailscale

Deployment provisions Tailscale only when absent, as an authorized operator action. Reuse an existing host installation without overwriting configuration or logging in. Do not bundle another pinned copy or store login credentials. Owner login uses `tailscale up`/tray. Report CLI connected, needs-login, stopped or other, and failures as reasons. Shell startup does no provisioning/network I/O. Windows installation needs elevation. Detection/provision/status fixtures do not prove tailnet access; a status source alone does not claim a visible Shell tailnet surface.

<a id="adr-0025"></a>
### ADR-0025: Ownership or Channel Token

Unix channels retain owner checks, directory `0700` and socket `0600`. Never unlink a live listener or anything that is not this user's socket. Replace only an owned stale socket. Where ownership cannot authenticate (pipe/TCP), require a cryptographically random 32-byte host token in `localChannelTokenFile`/`local-channel.token`. Restrict its file to the service user by modes/profile ACL. Creation is automatic on first use.

The first line is `{"v":1,"token":"…"}\n`; compare in constant time and remove the handshake before protocol frames, even in one write. Unix clients without a handshake remain compatible after ownership checks. A presented wrong token always fails; never fall back. Refuse unauthed pipe/TCP before protocol parsing and report each distinct reason once. Existing external Unix Service Plugin clients remain compatible; a Windows port adopts the handshake.

Pipe-name secrecy was rejected because namespaces are enumerable. Native pipe ACLs were not chosen because Node exposes no descriptor API and startup must not require a native module. Requiring tokens for every old Unix client would break an already authenticated contract. [WINDOWS_HOST](WINDOWS_HOST.md#runtime-authentication) owns host provisioning details.

<a id="adr-0026"></a>
### ADR-0026: Endpoint selects transport

A declared `endpoint` wins over historical `socket`. Accept absolute Unix sockets, named pipes and `tcp://host:port`; a bare relative name resolves under the runtime directory. `local-channel.js` owns resolution/authentication consistently. Unix retains modes/ownership; pipes/TCP require ADR-0025 tokens. A poller can declare several desks; one unavailable desk cannot stop others. Credentials remain on the poller.

Co-resident-only services, socket forwarding and mandatory MQTT were rejected because they impose a host/broker dependency. A trusted network alone cannot authorize plugin pushes. [CONFIGURATION](CONFIGURATION.md) and [WINDOWS_HOST](WINDOWS_HOST.md) own endpoint settings.

<a id="adr-0027"></a>
### ADR-0027: Gamepad uses shared intents

The desktop polls MyGo gamepads only while the window is active and visible.
Use the same input commands as the keyboard and Remote.
Shoulder buttons change pages.
The microphone button uses the Personal Agent input path.
Ignore controls already held at connection or resume.

Poll a connected controller 30 times per second.
Check for a connection once per second.
Repeat directions after 450 milliseconds and then every 130 milliseconds.
Other buttons require release before another action.
[Input scenarios](../tests/features/mygo-input.feature) and [tests](../internal/desk/gamepads_test.go) cover these rules.
Verify physical input separately.

<a id="adr-0028"></a>
### ADR-0028: Widget adapts to its Cell

Measure each Cell in the available pane.
Adapt the content before dropping complete items.
Keep each reading above the type floor.
Allow the page or App to scroll when space is limited.
Keep the Widget itself static.
Use the declared spans where the grid can fit them.

Check each theme at 1920×1280 and 1280×776.
Check the compact layout and large text separately.
Use `pnpm geometry` for native views and `pnpm run preview:home` for fixture images.
[DESIGN](../../../DESIGN.md) defines typography.
[AI_PLUGIN_GUIDE](AI_PLUGIN_GUIDE.md) defines the extension points.

<a id="adr-0029"></a>
### ADR-0029: Resolve only an absent device location

Configured latitude/longitude always win. An explicit empty location disables lookup. Only wholly absent location permits bounded keyless/anonymous main-process geolocation before weather. `ODK_LOCATION_URL` and `ODK_LOCATION_REFRESH_MS` configure endpoint/cache reuse; configuration cannot extend the timeout and there is no within-refresh retry. Failure returns no coordinates and an explicit reason, never a default city or old different place. Snapshots state configured/device provenance. Smoke remains offline. ADR-0010's four instrument states remain unchanged.

<a id="adr-0030"></a>
### ADR-0030: Declare transcription provider

`ODK_PERSONAL_AGENT_STT_PROVIDER` selects the request format before file or network access.
The default `openai` provider uses multipart data.
The `aliyun` provider uses DashScope JSON.
Do not infer the format from the URL.
Do not include configured values in errors.
The [Personal Agent configuration](../../../integrations/personal-agent/README.md#install-and-configure) specifies the endpoint and credential for each provider.
The providers never share credentials.

Both preserve the provider text and apply only explicit language and context hints.
Both enforce a 25,000,000-byte upload limit, a 45-second timeout, and a 64 KiB response limit.
[VOICE_FEEDBACK](VOICE_FEEDBACK.md#language-and-provider-contract) defines the payload rules.
The host sends audio data directly and keeps local recording paths private.

<a id="adr-0031"></a>
### ADR-0031: Resident Personal Agent on every host

Voice uses host-resolved channels and ADR-0025 authentication before protocol parsing. Windows uses `\\.\pipe\odk-personal-agent`; Unix retains owned sockets and old-client compatibility. Only capture is host-specific: `ffmpeg -f dshow` on Windows, `arecord` on Unix. Share signed little-endian 16-bit 16 kHz mono PCM, WAV, RMS, 640-byte/20 ms VAD frames, 60 silent frames, 4 GiB guard and temporary-file cleanup.

Pass the actual DirectShow device name unchanged. Missing/`default` stops Windows startup explicitly. Stop ffmpeg through stdin to flush buffered samples, then terminate after the existing grace period; Windows has no SIGINT path. Use an independent interactive restart-loop task on Windows and `Restart=on-failure` user unit on Unix. Shell restart does not restart capture. Absence is unavailable, never simulated. The handheld uses a declared cloud provider.

Session 0 service capture, coupling to the kiosk launcher and separate PowerShell/WinRT encoding were rejected. A native capture dependency was deferred because ffmpeg avoids a device toolchain. [PERSONAL_AGENT_DEPLOYMENT](PERSONAL_AGENT_DEPLOYMENT.md) and [WINDOWS_HOST](WINDOWS_HOST.md#personal-agent) own operations; live capture requires separate authorization/acceptance.

<a id="adr-0032"></a>
### ADR-0032: Correlated frame completes remote requests

Pass the bounded request to the helper as a private stdin file; remove it with the exchange. Prompts/projects must never enter process arguments. The correlated response completes the request; stop the helper after it arrives. A later nonzero exit cannot undo that answer. No answer remains a timeout.

Remote project paths follow target admission: absolute POSIX paths without parent segments/control characters. Send them verbatim. Only local projects use local resolution. Waiting for helper exit caused valid answers to time out; requiring a Windows pipe client or repeating target root policy on the desk was rejected. [Personal Agent control documentation](../../../integrations/personal-agent/docs/CONTRACT.md#hosted-pi-setup) owns the transport contract.

<a id="adr-0033"></a>
### ADR-0033: One read-only Open DeskOS Data registry

The desktop service registers each source once for Widgets and Personal Agent. `list` reads no sources; `read` follows the source's refresh/state policy without a private cache or force-refresh. The read-only channel keeps request `id` separate from `readingId`; each channel's failure is independent. Both Personal Agent profiles use `odk_data` and read again for each question.

Projections retain measured numbers/times, identity and truth states. They drop binary/vendor/firmware details and mark shortened prose. Percent display scaling is shared; undeclared scales cannot be guessed. Nonlive Service Plugins show no holdings. Packages publish only declared data through the validated bridge; it remains untrusted data, never instruction or authorization. [ODK_DATA_SPEC](ODK_DATA_SPEC.md) owns fields, bounds, states and tests.

Snapshot files, display-owned truth, one tool per source, direct agent provider integrations and pushing every reading into prompts were rejected. Each duplicates truth, expands credential reach or freezes unused data. Adding write verbs was rejected because mutations already have separate verified lifecycle tools. A package publish operation grants no network, DOM or action authority. Fixtures do not prove spoken/model/device acceptance.

<a id="adr-0034"></a>
### ADR-0034: Panel covers display bounds

On Windows fullscreen is geometry.
Use display bounds for a Panel and work area bounds for a regular window.
Compare the visible Panel with the display after startup.
Restore it from maximized state if necessary.
Stop after eight correction attempts.

The Panel has no `WS_THICKFRAME` or window buttons.
Disable movement, resizing, maximization and minimization.
The Panel is not topmost.
Keep the taskbar and other applications under host control.
[WINDOWS_HOST](WINDOWS_HOST.md#panel-operation) defines the measured probe and timing.

<a id="adr-0035"></a>
### ADR-0035: Host-neutral shared source root

Keep shared behavior in `runtime/shell/`.
Use `cmd/odk-shell/` and `src/platform/` for host integration.
CM5 remains the reference host.
Windows x64 and macOS share the desktop implementation.
Keep host runbooks and acceptance evidence separate.

Update discovery, imports, staging, skills and repository references together.
The technical namespace is `odk` and the desktop service package is `@odk/shell`.
Current services, channels, environment variables, and state paths use the ODK names defined in [Shell terms](../CONTEXT.md#technical-namespace).
Deployment must transfer required state before activation.
Discovery, topology, import, and asset fixtures verify source changes.
Host checks do not prove device presentation, capture, or physical input.

<a id="adr-0036"></a>
### ADR-0036: Personal Agent owns the home briefing

The first page uses generated Personal Agent content from the read-only Open DeskOS Data registry.
Fixed plugin contributions no longer define that page.
The Agent uses a separate temporary session without tools, extensions, Skills, or memory.
All visible sources and read-only Agent activity participate without reserved category positions.
Source changes require selection checks before pending output can publish.
Generation failure can display current source-bound facts with an explicit error state.
Unavailable sources retain explicitly stale content.
The Shell renders literal text and source provenance through the authenticated status channel.
Touch and keyboard navigation remain independent of Agent availability.
[The Personal Agent contract](../../../integrations/personal-agent/docs/CONTRACT.md#home-briefing) owns the protocol and generation limits.
A future mail App uses the same declared data boundary.
A home statement grants no execution authority.

<a id="adr-0037"></a>
### ADR-0037: Android uses the shared native desk

The Android host builds the same Go views as the desktop.
MyGo loads the native library on arm64 and x86_64.
The Kotlin host owns application storage, Home selection and the outbound [Personal Agent link](ODK_LINK.md#personal-agent-link).
It supplies the public conversation and accepts typed requests.
The desk retains the last conversation and indicates when the link is unavailable.
No local generator, microphone permission or desktop service is required.

The device owner can select the Shell as the default Home app.
In a regular app, Android owns Back when the desk has no previous surface.
A dialog or nested surface receives Back first.
The [Android runbook](ANDROID_HOST.md) defines build tools, launch and acceptance.

<a id="adr-0038"></a>
### ADR-0038: Pluggable peripherals with host-owned device access

ESP32 devices are part of the pluggable system direction.
The first gateway target is a USB-connected M5Stack NanoC6 on a Windows x64 Shell Host.
The gateway connects approved ESP-NOW peers to the host.
Other USB devices can use their own host adapters without a gateway.
Each device retains separate firmware, transport, and hardware acceptance results.

A host service owns device discovery, identity checks, exclusive access, and bounded communication.
Adapters use the existing plugin lifecycle where their host supports it.
Widgets display source state.
Apps request declared device actions through a host-validated interface.
Installed HTML packages use a bounded device SDK with separate host grants for exact revisions.
Widgets retain read-only access. Apps can send only granted general peer traffic.
The Bridge owns C6 access; the Shell broker validates package frames and grants.
Native trust does not provide a sandbox.

Device selection does not authorize firmware installation.
Firmware work identifies the board, source revision, toolchain, and artifact hash before a write.
The device service releases its port before an authorized firmware operation.
Reconnection requires a new identity and protocol check.
Other peripherals and direct Shell input remain available during failure or removal.

The [C6 Gateway contract](C6-GATEWAY.md) owns implementation stages, Remote Control compatibility, acceptance scenarios, and current evidence.
The [Bridge contract](../../../integrations/remote-bridge/README.md#shared-device-channel) defines gateway state and the trusted device interface.
Package, general peer, and physical Remote acceptance remain separate gates.

<a id="adr-0039"></a>
### ADR-0039: Separate generation and judgment endpoints

The Personal Agent uses the Pi model runtime for generation and Jev judgment.
An operator can set a separate Jev base URL without changing the generation model.
The gateway owns account selection and upstream failover.
The configured gateway must support the System One protocol for Jev requests.
A separate address uses the selected Pi provider credentials and headers.
An authentication address that conflicts with an explicit Jev address causes a configuration error.
A remote custom Jev address requires HTTPS.
Overview uses the generation endpoint only and makes no Jev classification request.
Jev can evaluate saved Intent conditions and requested changes.

For Overview, the host sends anonymous source and service identifiers.
It replaces free text with a fixed marker and sends coarse numeric ranges.
State words, data categories, length ranges, and timing can still reveal information.
The generation model returns finite selectors.
The model chooses the facts, order, and grouping within the display budget.
It can select no facts. Only explicit owner pins can add eligible facts.
The host binds each selected fact to a current reading.
A binding cannot establish the accuracy of the source.

After a generation failure the host rechecks earlier selections and owner pins against current readings.
An inventory failure clears unverifiable content.
Cancellation prevents late publication.
Other Agent requests have their own data and fallback contracts.

## Current Shell plugin composition

The [plugin host](../src/plugin-host.js) checks capabilities, declared ports and dependencies before startup.
It stops consumers before providers.
A failed cleanup retains ownership of its resources until recovery.
Keep service credentials and provider requests out of the desk.
The [feature matrix](PLUGIN_FEATURE_MATRIX.md) assigns each public behavior to an owner.
[Configuration](CONFIGURATION.md) defines the selection and diagnostic commands.

The desktop service loads reviewed local factories or [signed revisions](NATIVE_PLUGINS.md).
The native desk compiles views, controls and the standard themes into its executable.
A custom color declaration can change approved colors without executing view code.
Installed HTML Widgets and Apps retain their independent verification and revision lifecycle.
[AI_PLUGIN_GUIDE](AI_PLUGIN_GUIDE.md) describes these paths.

### Replacement acceptance

Keep implementation helpers inside the owning component.
Use the existing [replacement mechanism](RUNTIME_PLUGIN_REPLACEMENT.md) for an independently replaceable service, transport or driver.
Preserve public behavior, authorization, stored data, management and recovery across a replacement.
Test the observable contract on both implementations.
A selection marker alone cannot establish compatibility.
See [verification](PLUGIN_COVERAGE.md) for host and device checks.

<a id="adr-0040"></a>
### ADR-0040: Source-independent Overview wording

The host assembles one Overview Sentence from a Selection of Facts. The host joins Facts with `and`. It derives each Fact's wording from the field meaning and format. It uses three Syntactic Roles: count, measurement, and state. The model returns finite selectors only. The model never writes display text. Displayed values stay bound to current local source templates.

**Considered Options**: Per-source sentence templates were rejected. They add a special case for each new source. Free-form model sentences were rejected. They break local value binding. A fixed three-line layout was rejected. It changes the measured Overview density.

**Consequences**: A new source needs no wording change. The literal-word allowlist grows with Syntactic Roles, not with sources. Connectors use the subdued Tone Tier. Fact text uses the primary Tone Tier. Values and state words use state tokens. The 240-character limit and the one-fact-per-service rule stay unchanged.

<a id="adr-0041"></a>
### ADR-0041: Voice-created plugin compositions with isolated Services

**Status:** Accepted design with a restricted local implementation, 2026-11-06. Complete voice-to-device acceptance remains pending.
Implementation work is authorized; deployment, provider migration, credential collection, and production activation retain separate authorization.
The [acceptance scenarios](../../../integrations/service-runtime/features/generated-plugins.feature) include implemented public-interface checks and pending provider/device gates.
Gherkin has no executable step bindings. The [runtime contract](../../../integrations/service-runtime/README.md#generated-plugin-implementation) identifies current interfaces and limits.

#### Decision and alternatives

An owner can request one plugin through voice or text.
That plugin can contain a Widget, an App, independent Services, and declared data.
The owner sees one composition. Runtime owners retain separate revisions and authority.

| Candidate | Result |
| --- | --- |
| One inseparable UI and Service revision | Rejected. A visual change would also replace privileged code and couple rollback to provider state. |
| Unrelated UI and Service installations | Rejected. Compatibility, ownership, and removal would depend on manual coordination. |
| One composition referencing independent revisions | Selected. The owner gets one operation with exact dependencies and recoverable activation. |

Reuse the installed package catalog, external service manager, Hosted Pi workflow, and Open DeskOS Data registry.
Do not create another package manager, task engine, data registry, or source snapshot store.
The composition record contains revision references and lifecycle ownership. It contains no source values, credentials, or real destination addresses.

#### Owners and compatibility

| Part | Owner and boundary |
| --- | --- |
| Creation | Personal Agent coordinates; Hosted Pi drafts and checks exact candidate bytes on an explicitly configured target. |
| UI | The existing catalog verifies opaque HTML revisions. Widgets remain display-only; Apps use approved shared interaction primitives. |
| Service | The external manager owns execution revisions, sandbox admission, supervision, resource handles, and recovery. |
| Provider dependency | Operator configuration selects an existing endpoint or a separately approved managed provider. A declaration grants no lifecycle authority. |
| Data contract | A versioned declaration defines bounded readings, measurement semantics, and permitted consumer projections. |
| Private binding | Operator configuration owns destination identity, credential references, grant versions, and execution host selection. |

An HTML revision does not execute Service code or acquire network, filesystem, host bindings, or secret access.
The existing HTML manifest stays compatible. The separate `plugin.json` format does not reinterpret old manifests as execution grants.
One composition can reference separate existing Widget and App entries, each with its own UI revision and reading grant.
The native UI uses shared text, status, attributes, selectors and buttons.
Backend Services own domain logic.
An App action needs a separately reviewed action interface. Readings cannot become arbitrary executable tools.
UI-only updates preserve compatible running Services. Service updates require exact new execution approval.
First deployment of platform support remains separate. Later plugin operations require no Shell rebuild, source edit, or process restart.
Host support remains explicit. CM5 acceptance does not establish Windows, macOS, or remote-host capability.

#### Plugin settings and run inputs

An installed composition can declare a bounded settings schema and its version.
The host owns saved values per installation. Package revisions own the schema and defaults.
Keep private bindings in operator storage. A settings value grants no provider, credential, or reading access.

| Change | Owner and effect |
| --- | --- |
| Move, resize, or hide a Widget | The catalog changes placement. The Service and its results retain their identity. |
| Change a display preference | The host updates the affected surface. The analysis settings revision stays current. |
| Install or update a Widget or App | The catalog verifies the UI revision and its declared read scope. |
| Change a model or selected symbols | The host validates and commits new settings. The next run uses the new values. |
| Change an endpoint, credential, or read grant | The operator reviews the new private binding. |

Use one host settings surface for keyboard, touch, and authorized owner commands.
Reuse the host control channel with `v`, `id`, and `command`.
`settings.get` returns the current revision, schema, values, and allowed choices.
`settings.save` supplies the expected settings revision and values.
The host saves the values atomically and returns a new revision.
A stale editor receives a conflict and reads the current values before another save.
An incompatible schema needs an explicit migration before activation.
A code rollback retains settings and checks the older schema against the current values.

A run uses a host-issued ID and an immutable input record.
Bind it to the installed Service revision, activation generation, settings revision, and input revision.
Record the selected model, resolved symbols, and analysis date in that input.
Resolve named models through the approved connector. The setting cannot select a URL or pass a key.
The connector checks model calls against the model bound to the admitted run.
Capture the inputs before dispatch. A retry of the current request returns the same run receipt.
Reject requests that refer to an older current run.
A Widget read, layout edit, or settings save does not submit a run.

TradingAgents starts with a user-selected list of market symbols.
An empty list is a valid setting. It prevents analysis until the owner selects symbols.
An optional Futu source requires a separate read grant and a fresh registry reading.
The host selects permitted symbols from that reading and records its measurement time.
Send only the permitted symbols to the sandbox.
Map market-qualified symbols with the approved provider mapping. Reject unsupported mappings before dispatch.
Treat an unavailable or stale granted reading as unavailable input.
Never substitute a different account or use a prior snapshot silently.

Services use the producer channel below with `v`, `id`, and `operation`.
The host authorizes each operation for the admitted Service generation.
The host gives a native one-shot worker its exact run input through a read-only job file or the same private channel.
Installed Widget and App frames use `odkPackageData.read` for declared registry projections.
Use a compact summary for the Widget and bounded per-symbol results for the App.
Both projections identify the same run. A frame does not open the Service socket.

Recheck the run identity before admitting a result.
When the model or selected symbols change, mark the prior run superseded in the current view.
An old run can retain its private report. Its late result cannot replace the current reading.
A Futu refresh that leaves the resolved symbol set unchanged does not supersede a run.
If the resolved set changes, withdraw old symbols from the current projections.
Withdraw the holdings-backed reading if the source expires or the grant is revoked.
Stop further calls when the worker observes supersession. In-flight provider calls can still finish.

#### Provider deployment is not Service execution

Python names an implementation language. Docker and an accepted Linux sandbox profile name execution environments.
OpenD deployment is a separate provider choice. A plugin declares its protocol and compatibility needs, not its installation commands.
Private operator configuration resolves the deployment, endpoint, identity, and credentials.

The current Futu dependency remains the existing Docker OpenD on `frad-nas`.
This work does not move OpenD, change its login state, or change the existing poller deployment.
The current x86-64 OpenD executable cannot run natively on ARM64 CM5.
Native OpenD, emulation, and additional execution hosts require separate compatibility evidence and operational authorization.
The architecture permits later provider adapters without changing UI or reading contracts.
It does not claim that such adapters exist today.

A borrowed provider remains externally owned through install, update, rollback, and removal.
A future managed provider needs its own revision, platform, state, and lifecycle grant.
One deployment group may contain trusted OpenD and trusted Python processes with separate supervision.
They must not restart together merely because presentation or Python code changes.
Untrusted generated code cannot share OpenD credentials, writable state, or unrestricted network authority.
Device identity and login state remain private persistent data. A plugin operation never clones them to another host.

#### Execution and private authority

User-generated Service code requires an admitted OS sandbox. Native operator Python is not an automatic fallback.
Preparation hooks, dependency installation, workers, health probes, and migrations all require explicit execution boundaries.
Package-owned verification runs without production credentials. Host-owned checks separately verify admitted runtime data.
Missing isolation support refuses execution. A unit-file assertion alone does not establish enforcement.

Each Service receives only its bounded state and IPC paths, a restricted identity, and enforceable resource limits.
Manager metadata, retained revisions, peer data, host homes, and general runtime sockets stay inaccessible.
The target also requires host aggregate limits for memory, CPU, processes, storage, request size, and request rate.
The first profile caps four generated instances per manager root and bounds temporary storage and channel traffic.
It does not enforce a machine-wide quota across separate manager roots or bound retained image storage.
Shell startup never awaits Service readiness, Docker availability, provider login, or model inference.

Generated workers have no direct network route by default.
Named connector capabilities provide approved operations with bounded arguments; they are not arbitrary HTTP or TCP proxies.
Host enforcement covers IPv4, IPv6, DNS, local sockets, proxy bypass, retries, and active-connection revocation.
The public API broker retains its public-only checks and DNS pinning.
Private connectors use separate authorization with exact destinations, protocols, ports, and endpoint identity.
DNS results must stay within the explicit private binding. Connections use checked addresses without another unchecked resolution.

Credentials use system-owned collection and protected storage, never speech, plugin forms, package bytes, releases, command arguments, or container environment metadata.
Private bindings contain named references. Services receive only their approved credential access through protected runtime interfaces or files.
Grant review binds the exact Service artifact, declared capabilities, and private binding version.
Revoked authority stays revoked during rollback. Private files are not a substitute for execution or egress controls.
Protected manager and grant storage remain outside generated code and ordinary worker write access.
Host administrators remain trusted. These controls do not confine an administrator who can replace the enforcement runtime.

The Futu connector owns OpenD credentials and exposes only reviewed queries.
An unlocked OpenD permits transaction calls from other connections; a destination allowlist alone cannot make access read-only.
Generated code therefore receives neither raw OpenD access nor transaction credentials.
OpenD needs outbound provider connectivity. Combining it with generated code does not justify unrestricted shared egress.

Trusted build evidence binds captured source, locked dependencies, execution artifact digest, target architecture, and trusted builder identity.
A pinned image identifies bytes but does not prove their source or safety.
Linux sandbox artifacts require equivalent runtime and dependency evidence even without an image.
Builds receive no production credentials, privileged daemon socket, or uncontrolled host mounts.
The first implementation uses reviewed Service templates. Arbitrary generated backends remain gated until these controls pass.

#### One data path

```mermaid
flowchart LR
  Provider["Provider deployment: current NAS Docker OpenD"] --> Service["Admitted Service sandbox"]
  Service --> Adapter["Host-owned data adapter"]
  Adapter --> Registry["One Open DeskOS Data registry"]
  Registry --> Widget["Granted Widget"]
  Registry --> App["Granted App"]
  Registry --> Agent["odk_data"]
  Registry --> Facts["Approved scalar Facts"]
  Facts --> Selection["Finite model selectors"]
  Selection --> Overview["Overview"]
```

A fixed host adapter admits pure declarations and bounded Service data into the existing registry.
Never load package-owned JavaScript projections into the Shell service to extend the registry.
The existing trusted `desk-service-readings` factory port is not a container registration protocol.
The external producer protocol must carry its own version, ownership, schema, freshness, and size limits.

Publication uses a dedicated capability bound to Service identity, exact revision, activation generation, and reading IDs.
Do not give generated workers the host's shared Runtime Channel token or its general socket directory.
Cross-host private data requires authenticated encryption or an explicitly approved protected transport.
Service instances own their reading identities. A composition cannot replace another owner's source.
Only the committed generation publishes current data. Closing, replacing, or revoking it rejects late results and reconnections.
Reading state and receive time belong to the host. Source measurement time remains separately identified and validated.
Discovery reads declarations without starting Services or contacting providers. Reads retain bounded deadlines and the source's existing refresh policy.

Widget, App, `odk_data`, and Overview use the same registered source and refresh policy.
The [Futu display reading](USER_APPLICATIONS.md#futu-display-reading) gives approved frames a limited view of the existing Futu source.
Overview retains the numeric daily percentage from the shared Futu source.
Closing UI does not stop Service refresh. UI does not republish Service values to keep them alive.
Source-owned refresh caches remain allowed. Consumers create no second authoritative snapshot.
The Service data schema supports explicitly bounded collections for complex Apps.
Existing `data.fields` remains a flat publication contract; it cannot represent a complete holdings collection today.
A granted frame reads only its declared reading scope for its active UI revision.
The first private-data UI profile cannot also declare public API sources, which could encode private values through request timing.

Overview consumes only approved scalar Facts from the same readings.
The host selects permitted fields and model-visible metadata; package `home` declarations cannot expand that approval.
The model returns finite selectors. Host rendering binds them to current facts and source generations.
Service output remains untrusted content with provenance. It cannot grant tools, alter owner rules, or prove business correctness.
Failure withdraws live values; an explicit stale presentation cannot become live through reconnect or model fallback.

#### Creation and recoverable lifecycle

Voice and text requests use the same tool selection and authorization checks.
The coordinator resolves existing packages, configured targets, and reusable Services before requesting another implementation.
Hosted Pi returns exact candidate identities, compatibility requirements, validation results, and missing capabilities.
Drafting or a request to place UI does not authorize private Service activation.
A candidate needing new execution or private grants reports `needs-operator-trust`.
System-owned approval names the exact candidate and requested capabilities. Generated text cannot provide that approval.
Existing valid grants remain usable only within their approved revision, scope, binding version, and explicit operational authorization.
Lifecycle APIs enforce the same checks for Hosted Pi and direct CLI calls; intent wording alone is not a security boundary.

Reuse existing serialized lifecycle operations and durable ownership reservations.
Prepare exact candidates, verify compatibility, obtain grants, and start the candidate under an uncommitted generation.
Host-owned schema, identity, and readiness checks precede selection commit.
Commit the composition selection before admitting its generation to consumers.
Keep durable operation identity across managers; do not assume the UI catalog and Service manager share an atomic transaction.
Reconcile interrupted operations by inspecting owned resources. Unknown outcomes never authorize automatic mutation replay.
First delivery permits a bounded unavailable interval instead of promising uninterrupted dual-instance switching.

Rollback restores compatible code references and revalidates current grants.
It does not restore credential contents, provider state, orders, login sessions, or migrated application data.
Default generated templates introduce no persistent schema migrations or external writes.
Migration support requires an explicit compatibility and recovery contract before activation.
Each composition owns its Service instances by default. Shared instances require explicit ownership and reference records.
Shared update and rollback revalidate every retained composition's exact dependency, schema, and grant.
Conflicts refuse the operation or require a separately owned instance. Never silently change another composition's revision references.
Removal revokes the composition's frame, read, and disclosure grants before releasing resources owned only by that composition.
Shared references preserve the producer capability until its Service is disabled or its last lifecycle owner releases it.
External providers, private state, credentials, and recovery material remain preserved.

#### BDD-first delivery and authorization

Write failing public-interface tests before implementing each acceptance behavior.
The feature file states acceptance intent; the runtime contract identifies executable checks and pending gates.

| Stage | Deliverable and existing owner | Exit evidence |
| --- | --- | --- |
| 1 | Exact composition declarations and candidate reports; existing catalog and Hosted Pi workflow | Same voice/text behavior; no activation from declarations; backward-compatible HTML validation |
| 2 | Admitted execution profile; existing service manager and backend interfaces | Real local isolation, build evidence, no native fallback, and host startup/input checks under Service failure |
| 3 | Named private bindings and reviewed Futu connector; existing service lifecycle | Test-provider query limits, secret containment, destination pinning, revocation, and unchanged external OpenD |
| 4 | Generic producer adapter and frame read bridge; existing registry and installed runtime | Closed-UI refresh, bounded collections, scoped reads, generation rejection, and finite Overview selection |
| 5 | Composition activation and recovery; existing catalog and service reservations | Fault injection at selection boundaries; compatible UI-only updates; safe removal and grant-aware rollback |
| 6 | Reviewed templates and resident tool selection | Exact receipts, accurate pending states, and separate authorization for provider and device acceptance |

Stages 1–5 expose no new resident service mutation tool before their enforcement gates pass.
Initial implementation does not add an intent per provider or load arbitrary generated tools into the resident.
New runtime tools, private data disclosure, persistent migrations, and broader provider actions need explicit product authorization.
Deployment, host provisioning, service installation, activation, rollback, and real account access retain separate operational authorization.
Support for native OpenD and Linux sandbox execution must pass their own host acceptance; neither follows from this architecture decision.

The local implementation uses network-free Docker, a fixed Python standard-library builder, and protected expiring build and execution evidence.
A dedicated channel supplies named registry queries and bounded publication without provider secrets or raw connections.
Composition commands coordinate exact catalog and Service revisions with durable journals and guarded selection changes.
The existing creation intents can request that candidate; no resident Service mutation tool was added.
Actual local Docker checks cover isolation, image construction, and synthetic container-to-registry data.
General secret collection, credential-bearing private connectors, native sandboxes, real model drafting, and provider/device acceptance remain pending.

#### Evidence and references

Read-only NAS inspection on 2026-11-06 confirmed an x86-64 host, an amd64 image, and an x86-64 OpenD executable.
The current process runs as root with a writable root filesystem and no configured CPU or memory limit.
Configuration and RSA files use read-only mounts. Login state and logs use separate writable mounts.
This sample proves deployment shape, not sandbox enforcement, source provenance, ARM64 support, or a new provider acceptance result.
No configuration, credential, running service, or device was changed during architecture work.

- [Current HTML lifecycle](USER_APPLICATIONS.md), [data contract](ODK_DATA_SPEC.md), and [external service runtime](../../../integrations/service-runtime/README.md) own implemented interfaces.
- [Personal Agent contract](../../../integrations/personal-agent/docs/CONTRACT.md#generated-plugin-creation-target) owns resident workflow integration.
- [OpenD configuration](https://openapi.futunn.com/futu-api-doc/en/opend/opend-cmd.html) defines listening and platform options.
- [OpenD gateway](https://openapi.futunn.com/futu-api-doc/en/opend/opend-intro.html) requires upstream provider connectivity.
- [OpenD unlock semantics](https://openapi.futunn.com/futu-api-doc/en/trade/unlock.html) apply across client connections.
- [OpenD device state](https://openapi.futunn.com/futu-api-doc/en/qa/opend.html) requires separate migration and login acceptance.


<a id="adr-0042"></a>
### ADR-0042: One Mac gateway for native agent sessions

**Status:** Implemented shared interface. Native-provider and device acceptance retain separate evidence.

DeskOS uses one resident Mac gateway for agent histories, replies, pending input, and cancellation.
Pi RPC, Codex App Server, Claude Agent SDK, and configured ACP providers implement the same session interface.
The [gateway contract](../../../integrations/agent-gateway/README.md) owns commands, installation, configuration protection, and limits.

| Candidate | Decision |
| --- | --- |
| History scanning only | Rejected for control. A readable file cannot receive a native owner turn. |
| Separate agent plugins and reply paths | Rejected. They change existing agent installations and duplicate authority rules. |
| One gateway with native protocol adapters | Selected. One interface preserves provider identities and native execution semantics. |

The gateway reads existing agent roots. Native processes can append session records and acquire their required runtime locks.
The process policy refuses agent configuration changes. The gateway owns its separate private journal and immutable installation bundles.
Reporting visibility grants no control. Each desk keeps its configured control binding and project boundary.
Gateway-owned native connections survive desk disconnection. A lost receipt never replays a mutation.
An external terminal remains read-only. Explicit native resume cannot silently create another session identity.
The CM5 resident Personal Agent and Hosted Pi retain their existing execution owners.
Existing Pi plugin and channel identifiers remain compatible. The visible shared surface is Agent Sessions.
