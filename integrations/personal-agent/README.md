# Personal Agent

The resident Pi Durable service accepts speech and text, selects tools through Alma, streams Markdown, and generates private suggestions.
The native MyGo Shell is the control and status client.
There is no TTS or wake word.
CM5 owns inference, transcription, memory, and task state.
Linux uses ALSA and a private Unix socket.
Windows runs the display client with an authenticated local pipe and a restricted SSH link to CM5.
Windows uses ffmpeg DirectShow for capture; CM5 transcribes its audio.
Read the [unified architecture](docs/UNIFIED_ARCHITECTURE.md) for authority and reconnect rules.

Read the [contract](docs/CONTRACT.md#tool-selection) for authorization, tool selection, Hosted Pi, proposals, and acceptance limits.
Use [repository commands](../../docs/MONOREPO.md) for separate recommendation tests, type checks, and module boundary checks.
Use the [Linux deployment runbook](../../runtime/shell/docs/PERSONAL_AGENT_DEPLOYMENT.md) or [Windows runbook](../../runtime/shell/docs/WINDOWS_HOST.md) for host operations.

## Install and configure

Node 22.19+ and pnpm are required.
Linux voice input needs `arecord` and working ALSA.
Windows display needs an interactive logged-on session and the configured CM5 SSH alias.
Windows voice input also needs ffmpeg DirectShow and a selected microphone.
Missing microphone configuration leaves text input available.
Install as the service user:

```sh
cd integrations/personal-agent
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
pnpm typecheck
```

Configuration files are private (0600 on POSIX; protected user ACLs on Windows):

- `~/.config/odk/runtime.env` contains the shared `ODK_WORKSPACE` and optional `ODK_STT_PORT`.
- `~/.config/odk/perosnal-agent.env`: Agent service and device settings. Pi owns model selection and credentials under `PI_CODING_AGENT_DIR`, which defaults to `~/.pi/agent`.
- Typed judgments use the configured ordinary model when Jev is unavailable.
  Set `ODK_JEV_PROVIDER=disabled` to disable the optional classifier and its startup check.
  The Watch starts regardless of that setting, with a 30-minute heartbeat and no owner rules.
  `ODK_PROACTIVE_CONFIG` selects an owner rule file with its own heartbeat.
  Dialogue, tool selection, Overview, and suggestions use the configured Pi generation model.
- Jev credentials are optional. Opt into the personal profile through `ODK_PERSONAL_AGENT_CONFIG`; otherwise coding coordination is the default.

For the [device-local bridge](../local-stt-bridge/README.md#personal-agent-configuration), set `ODK_STT_PORT=17840` in `runtime.env`.
Set `ODK_PERSONAL_AGENT_STT_URL=` to override a previous endpoint during migration.
The default `openai` provider uses the shared port for local transcription.
Without a port or URL, this provider selects the OpenAI cloud endpoint.
An empty or invalid port disables voice input and keeps text input available.
An explicit `ODK_PERSONAL_AGENT_STT_URL` selects the endpoint.
Remote endpoints require HTTPS.
The Personal Agent rejects redirects.
Only the loopback `/inference` endpoint works without a key.
Other OpenAI endpoints require a private key file in `ODK_PERSONAL_AGENT_STT_KEY_FILE`.

```sh
ODK_PERSONAL_AGENT_STT_URL=https://api.openai.com/v1/audio/transcriptions
ODK_PERSONAL_AGENT_STT_KEY_FILE=/absolute/private/stt.key
ODK_PERSONAL_AGENT_STT_MODEL=whisper-1
ODK_PERSONAL_AGENT_STT_LANGUAGE=auto
ODK_PERSONAL_AGENT_AUDIO_DEVICE=default
```

`ODK_PERSONAL_AGENT_STT_PROVIDER=aliyun` selects DashScope multimodal-generation JSON explicitly, default model `qwen3-asr-flash`, default DashScope endpoint, and private `ALIYUNCS_TOKEN` instead of a key file.
It sends inline WAV and optional transcription context.
Provider selection is never inferred from the URL.
All providers share upload/deadline/response limits and safe errors below.

The coding coordinator's `ODK_WORKSPACE` must be an existing writable Git checkout outside `/opt/odk`, containing `.agents/skills/odk-widget/SKILL.md`.
It inspects using read/grep/find/ls; source edits and command execution require an explicit Hosted Pi target/project in `ODK_TASK_TARGETS_FILE`.
No target means unconfigured.
Reviewed capability modules execute with normal service-user access: this is not an OS sandbox.
The personal profile does not require this writable Git checkout.

Missing configuration/auth leaves a reachable error status with capture disabled.
Startup availability is not lasting credential validation.
Restart after configuration changes only through an authorized operational workflow.
Foreground development uses `pnpm start` with exported settings.
The user-service template is `systemd/odk-personal-agent.service`; installed release paths and rollback belong to the deployment runbook.
Read [MAC_PI_TASK_HOST.md](docs/MAC_PI_TASK_HOST.md) to stage a macOS Hosted Pi host.

## User applications

Follow [USER_APPLICATIONS.md](../../runtime/shell/docs/USER_APPLICATIONS.md): delegate `ODK_WORKSPACE/apps/<id>/manifest.json` and self-contained `index.html` drafts, check worker results/history, then use supported lifecycle tools.
A draft alone does not authorize installation; creating and placing a Widget does.
Do not inject scripts into Shell or run arbitrary installers.
Packages use `allow-scripts` sandboxing with no network, Node, filesystem, parent document access or persistent app-data API.

Tools: `user_apps_list`, `user_apps_desktop`, `user_app_install`, `user_app_place`, `user_app_rollback`, `user_app_remove`.
The private JSONL endpoint is `$XDG_RUNTIME_DIR/odk-apps/control.sock`; install timeout 30 seconds, others 10 seconds, responses ≤512 KiB.
Never retry mutations automatically; reconcile unknown delivery with the operator.

Resolve one-based page numbers with `user_apps_desktop` before placement (Home 2, Reading 3).
Pass `{pageId, col, row}` with CSS grid-line strings.
Widgets require grid pages; occupied/out-of-bounds cells fail without replacement/relocation.
Apps have individual pages.
Placement never changes verified package bytes or Shell source.

## Protocol and limits

Private socket: `$XDG_RUNTIME_DIR/odk-personal-agent/agent.sock`; directory 0700, socket 0600.
Same-user access only.
LF-delimited JSON (not an HTTP endpoint):

```json
{"v":1,"type":"status"}
{"v":1,"type":"toggle"}
{"v":1,"type":"cancel_recording"}
{"v":1,"type":"stop_turn","ownerTurnId":"cb15657d-1dfe-444d-9b06-4abf0a5f8b90"}
```

Status queries receive an immediate snapshot.
Toggle commands acknowledge after their operation settles, so a recording retry cannot echo the previous error as a new failure.
Speech and text use [one resident turn](docs/CONTRACT.md#durable-runtime).
The resident remembers up to 5000 accepted text request IDs for 30 minutes in memory.
An identical request from the same display receives the original admission without another execution.
The same ID with different content or a different display receives a refusal.
The display can retry a refused request.
Connected clients receive state transitions immediately throughout recording and execution:

```json
{"v":1,"type":"status","state":"idle","message":"","transcript":"","level":0}
```

States: `idle`, `recording`, `transcribing`, `thinking`, `error`.
After the [private transcription task](docs/CONTRACT.md#durable-runtime), `thinking` publishes the recognized `transcript` before the assistant starts its turn.
Pi receives the full request. The display keeps up to 4,096 UTF-16 code units, including `[Transcript truncated]` when necessary.
During `thinking`, `message` contains visible assistant Markdown from the current Durable submission.
Streaming snapshots coalesce to at most one per 100ms, with identical snapshots suppressed.
State transitions and the authoritative final `idle` reply publish immediately.
Partial and final replies are bounded to 16,384 UTF-16 code units with `[Response truncated]` inside the bound.

The adapter subscribes before each prompt and unsubscribes in `finally`.
The adapter separates successful assistant messages with blank lines.
It excludes reasoning, tool arguments, tool results, and previous requests.
The adapter discards failed and incomplete attempts.
The final response uses the successful messages from this submission.
Failure replaces partial output with safe recovery text and retains the transcript.
A new recording or shutdown clears both fields.
Late callbacks and timers cannot change finished requests.
The service ignores toggles while it processes a request.

**Stop response** is available during `thinking` when the resident advertises `stopInput: true`.
Send `stop_turn` with the exact `ownerTurnId` from that status.
The resident ignores a repeated or obsolete ID.
It withdraws the control immediately and clears the draft after it accepts the stop.
The next turn must wait for cleanup.
An operation that already started can still take effect.
See [generation ownership](docs/CONTRACT.md#durable-runtime) for the effect on child tasks.

Toggle begins recording and a second toggle submits manually.
`cancelInput: true` advertises explicit recording cancellation.
Clients send `cancel_recording` only when the resident advertises this capability and reports `recording`.
Cancellation discards capture without transcription or a new conversation turn.
Cleanup completes before cancellation releases the recording slot.
Central cancellation sends `voice_discard` to the display that owns the recording.
The display sends `voice_cancel` after physical cleanup.
The resident retains ownership until this confirmation or an explicit recording failure.
The display relay retains its capture until local cleanup completes.
Failed cleanup retains ownership and blocks another capture.
Late capture completion cannot submit cancelled audio.
The Shell distinguishes explicit text refusal from unknown delivery after a timeout or disconnect.
Explicit refusal preserves the draft for another deliberate send.
Unknown delivery requires status reconciliation and never triggers automatic replay.
Recording has no duration deadline.
WebRTC VAD (`@echogarden/fvad-wasm` 0.2.0, mode 2) processes 320-sample/20ms frames at 16kHz.
Speech followed by 60 consecutive silent frames ends the turn after 1.2 seconds.
Silence before speech keeps Listening active.

ALSA raw signed 16-bit mono 16kHz PCM streams to a private file with Node stream backpressure, and the WAV header is finalized when capture stops.
Audio does not accumulate in memory during recording.
The classic WAV format's 32-bit file-size ceiling or a disk write failure is a resource error, never a successful speech endpoint.
Recording status publishes normalized measured RMS `level` (0..1) every five frames, approximately 10Hz; other states reset it to zero.
This is a microphone measurement, not a speech probability.

Provider WAV uploads are bounded to 25,000,000 bytes, checked before reading credentials or audio into bounded upload memory.
Oversize recordings report the upload limit explicitly and are removed rather than uploaded.
Initial silence contributes to the file size and upload limit.
Transcription timeout is 45 seconds, provider response limit 64KiB.
HTTPS is required except configured loopback HTTP, redirects disabled.
Provider error bodies and credentials are not logged or reflected in status.
Input records are bounded to 4KiB and invalid versions/commands close the client.
Status output has a 131,072-byte queued frame budget; a maximally escaped 16,384-unit reply plus 4,096-unit transcript fits together in less than 123,000 bytes.
Slow consumers are disconnected.

Temporary audio lives only in private `capture-*` directories beside the socket.
It is removed on success/failure/shutdown; a replacement socket owner also removes captures left by an interrupted process.
Resident transcripts, tool calls, and results persist under `$XDG_STATE_HOME/odk-personal-agent/durable/<profile>` (default state root: `~/.local/state`).
Legacy Coding Agent files remain in their original `sessions` directories.
These contain user speech and coding context: protect and retain/delete them according to local privacy policy.

## Pi runtime

[Pi Durable](package.json) runs both resident profiles, the child agents, and Hosted Pi.
The coordinator and Hosted Pi use separate sets of direct tools and Code Mode tools.
Private judgments and recommendation generation use isolated memory stores.
The [bot guide](docs/AGENT_TASKS.md#bot-conversations) describes direct messages, assignments, and discussion rooms.
Hosted Pi retains its task-control protocol and Console history positions.
The [runtime contract](docs/CONTRACT.md#durable-runtime) owns storage, legacy context, recovery authority, and provider tool visibility.
The [SAG2 contract](docs/CONTRACT.md#sag2-memory) describes retrieval, access and storage.
The [memory evaluation](docs/MEMORY_EVALUATION.md) gives the public dataset test and its limits.
The [design research](docs/PERSONAL_AGENT_RESEARCH.md) describes the repository survey, Pi integration choices, and remaining host acceptance.
Read its [SSH acceptance procedure](docs/PERSONAL_AGENT_RESEARCH.md#ssh-acceptance) to test the isolated real SSH transport.
Project settings are untrusted; only the operator agent directory supplies session configuration.
The [tool selection contract](docs/CONTRACT.md#tool-selection) defines the current tools and their access limits.
The resident excludes general write, edit, and shell tools after a restart.

The host reads operator settings without changing the global cache policy.

## Transcription language and context

The provider identifies the spoken language by default.
Set `ODK_PERSONAL_AGENT_STT_LANGUAGE` to `auto` or a supported two-letter or three-letter lowercase language code.
The host rejects region tags such as `zh-CN`.

Loopback HTTP/HTTPS with pathname exactly `/inference` uses the [local bridge](../local-stt-bridge/README.md) multipart format.
Automatic detection sends `language=auto`.
Every request sends `translate=false`, preserving the spoken language, including English.
For other endpoints, including standard OpenAI `/v1/audio/transcriptions`, `auto` omits `language` and no `translate` field is sent.
Other loopback paths use the standard OpenAI request format.

The resident supplies no default vocabulary.
For [SenseVoiceSmall](../local-stt-bridge/README.md#personal-agent-configuration), set `ODK_PERSONAL_AGENT_STT_PROMPT=` to clear any previous vocabulary.
For providers that accept vocabulary, set `ODK_PERSONAL_AGENT_STT_PROMPT` to provide up to 1,024 UTF-16 code units of recognition context.
An empty value omits the prompt.
The provider receives the exact configured text.
Restart the service after configuration changes.
The [whisper.cpp v1.9.6 server](https://github.com/ggml-org/whisper.cpp/blob/v1.9.6/examples/server/server.cpp#L571-L574) reads `prompt` and sets [`initial_prompt`](https://github.com/ggml-org/whisper.cpp/blob/v1.9.6/examples/server/server.cpp#L955).

The resident validates the complete transcript and trims surrounding whitespace.
It preserves the original characters, punctuation, and internal line breaks.
The display and agent receive the same text within the display limit.
The agent follows the language of the owner.

Vocabulary context may help product-name recognition but cannot guarantee accurate English or mixed-language recognition.
Audio capture quality, provider support, and the configured model still determine recognition quality.
No model download or device configuration change is performed by this adapter.

## Trusted capability modules

Set `ODK_PERSONAL_AGENT_CAPABILITIES` to a JSON array of absolute local `.mjs` module paths in the environment file.
Modules are imported once at startup and must default-export an async function returning Pi tool definitions.
Use the installed SDK `defineTool` with `typebox` parameters; return `{content:[{type:'text',text:'...'}],details:{}}`.
Duplicate/core tool names are rejected.
Capabilities execute with full service-user access, so review them before installation.
They are not downloaded or inferred from transcripts.
Built-in Pi extension discovery is disabled for this headless session.

## Verification boundary

The default tests use Pi Durable, offline providers, local sockets, and simulated recordings.
They check resource loading, streaming, voice activity detection, language conversion, and recovery.
They do not prove live provider, physical microphone, deployed service or host acceptance.
Open acceptance limits live in the contract.
A real voice/coding acceptance needs separately authorized capture, transcription and verified work on each configured host.

### Native Pi configuration

Personal Agent uses Pi `settings.json`, `auth.json`, and `models.json` from the service user's agent directory.
`PI_CODING_AGENT_DIR` selects that directory. Its default is `~/.pi/agent`.
Project configuration remains untrusted. Reviewed capability selection remains separate from model configuration.

Type `/` as the first character in the composer. Select `/login`, `/model`, or `/thinking`.
An exact command submitted from the text field opens the same native control.
`/login` uses native Pi provider authentication, including API keys and OAuth prompts.
Secrets do not enter conversation history or status broadcasts.
`/model` lists authenticated native Pi models. `/thinking` lists levels supported by the selected model.
Selections update the resident and save native Pi defaults.
An explicit model takes precedence over the saved Pi scope and defaults.
When no enabled model is available, startup reports the configuration error.
An unavailable saved model cannot redirect requests to another provider outside that scope.
Legacy conversation imports cannot replace model settings.
Configuration changes require an idle Agent. Close cancels an unfinished login.

Use Pi `/login` on CM5 as the service user to configure credentials outside the Shell.
OpenCode Zen and Go retain native Pi provider IDs and authentication precedence.
Configure generation endpoints in Pi `models.json`.
Jev remains optional. `ODK_JEV_PROVIDER` selects `typesafe`, `opencode`, or `disabled`.
`disabled` does not register or remove the Watch. Use the plugin disable path for that.
`ODK_JEV_MODEL` selects a registered Pi classifier model. The defaults are `jev-latest` and `jev-1.13`, respectively.
Set `ODK_JEV_MODEL=jev-free` to use the OpenCode free model.
`ODK_JEV_BASE_URL` can select a separate System One endpoint.
Jev uses Pi provider credentials and headers for that address.
A remote address requires HTTPS. Authentication address conflicts cause an error.
Pi serializes and parses classifier requests through `ModelRuntime.classify()`.
The host retains deadlines, response limits, and the existing typed judgment contract.
Only `stopReason: "stop"` supplies answers. Jev is not a chat model and is excluded from `/model`.
Other typed judgments use the ordinary model if Jev is unavailable.
The [saved Intent judge](docs/CONTRACT.md#saved-intent-judgments) checks conditions and requested changes.
No OpenCode-specific key file is required.

The service environment file is `~/.config/odk/perosnal-agent.env`.
This exact filename retains the requested spelling.
Follow the [one-time rename procedure](../../runtime/shell/docs/PERSONAL_AGENT_DEPLOYMENT.md#one-time-service-rename) before activation.
It changes service variable prefixes and moves model configuration to Pi.
The state migration preserves old `odk-personal-agent` history. Conflicting histories stop startup without merging or deletion.

A reviewed native session target can declare `endpointKind: "current_session"`.
This host-owned declaration supports native helpers without an endpoint discriminator.
A conflicting protocol discriminator stops the reply.
Explicit replies retain the original message and session identity.
Native list summaries and full status records do not share a revision contract.
Hosted replies retain revision checks and admission CAS.
Historical native unknown receipts remain unchanged and do not block independent owner operations.
Unresolved bound replies still block further replies to the same session.

Overview generation selects integer entries from a host-supplied source catalog.
The model chooses source order and grouping, without copying values or reference syntax.
An empty or partial selection is valid.
Only explicit owner pins can add facts within the 240-character display budget.
Current readings supply labels, values, units, and declared icons.
The host checks disclosure, output limits, and source changes.
Source-only loading or error facts do not count as a successful model summary.
