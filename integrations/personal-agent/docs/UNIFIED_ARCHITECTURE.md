# Unified Personal Agent architecture

This document defines five layers for the current runtime candidate.
It separates host facilities, shared product code, resident execution, reviewed capabilities, and task guidance.
The [implementation ledger](PERSONAL_AGENT_IMPLEMENTATION.md) owns verification results and remaining acceptance work.

## Five layers

| Layer | Owner and responsibility | Boundary |
| --- | --- | --- |
| 1. Host tools and state | Host-installed executables, credentials, writable state, and service identity | Host tools stay separate from immutable releases |
| 2. Shared Shell | MyGo Shell on CM5/Linux, Windows x64, macOS and Android | Platform adapters own host differences. The views have no direct device authority |
| 3. Personal Agent | CM5 resident service with Alma tool selection and Pi Durable Code Mode | The model selects tools. The host checks access, receipts, and recovery. |
| 4. Reviewed runtime capabilities | Host-owned descriptors and fixed DeskOS plugin implementations | Configuration selects reviewed identities; it cannot select arbitrary executable factories |
| 5. Skills | Separate runtime guidance and repository coding guidance | Guidance grants no tools, credentials, lifecycle authority, or installation permission |

On CM5, the resident runs as the nonroot `orangepi` user.
Host installation places tools outside the immutable `/opt/odk` release tree.
Private configuration and state belong to the service user.
The writable `ODK_WORKSPACE` checkout remains separate from releases and conversation storage.
A local check cannot authorize deployment, service installation, activation, or rollback.

The Shell presents conversation state and child activity through its existing channels.
Personal Agent remains an external service; its models and tools do not run in the native views.
CM5 owns inference, transcription, memory, task admission, and the public conversation checkpoint.
Windows runs `display-client.mjs` and retains separate host acceptance.
It exposes the existing authenticated local pipe to its Shell.
A restricted SSH connection carries requests to the CM5 owner socket.
The operator configures the fixed `odk-cm5-agent` alias with a reachable IP and a verified host key.
The dedicated SSH key permits only `hub-stdio.mjs` through a forced command.
It grants no interactive shell or forwarding.
The Windows entry loads no Agent runtime or transcription provider.
The resident entry refuses operational startup on Windows.

Both hosts can capture microphone audio.
CM5 grants one recording lease before Windows starts local capture.
Windows sends bounded, sequenced WAV data; CM5 validates it before transcription.
The same service arbitrates local recording, remote recording, and typed input.
A missing Windows microphone does not prevent text input or display.
A disconnected display retains its draft and reports the connection failure.
Reconnect subscribes to state without replaying text, proposals, or audio.
Both displays receive the same bounded public conversation, task, and briefing projection.
The checkpoint excludes model context, tool records, and private memory.
Interrupted public turns remain unconfirmed after restart.

## Recommendation subsystem

[recommendations/index.mjs](../src/recommendations/index.mjs) is the public module entry.
The subsystem owns proposal scheduling, Intent evaluation, source binding, OpenUI contracts, lifecycle receipts, and recommendation checkpoints.
Resident tools, sockets, and model adapters consume that entry without direct imports of implementation modules.
`main.mjs` remains the resident composition root.
It supplies data reads, model generation, reply preparation, action execution, publication, and state storage to the Watch.
The subsystem accepts these host ports. It does not create another resident service or execution framework.

Owner turns and temporary recommendation sessions use the same Pi Durable session adapter.
Temporary sessions retain their existing tool and context limits.
The package manifest owns pinned Pi versions.
Host-owned credential resolution and shared private-file checks retain their existing owners.
The repository inventory records the subsystem's reviewed host dependencies.

Proposal and Intent state retain their existing files and formats.
Durable conversation history and recommendation receipts retain separate responsibilities.
The [repository guide](../../../docs/MONOREPO.md) defines independent checks and the later package extraction boundary.

## Reviewed capabilities

[reviewed-capabilities.mjs](../src/reviewed-capabilities.mjs) owns the fixed capability registry.
Each descriptor defines validation, runtime creation, its Skill, lifecycle hooks, and `childAllowed`.
`profile.capabilities` means the `capabilities` map in a personal profile configuration.
The host accepts `didi`, `browser`, and `desktop`.

[CONTRACT](CONTRACT.md#profiles-and-memory) owns the canonical configuration example and file rules.
The host also reads earlier top-level declarations.
Duplicate declarations fail, including a duplicate across legacy and canonical locations.
The `coding` profile rejects capability declarations.
Unknown identities, arbitrary module paths, and model-selected factories are unavailable through this map.

DiDi retains its quote, confirmation, unknown-outcome, and environment boundaries.
Browser page content remains untrusted data and cannot authorize an action.
Each capability retains argument validation and turn-specific authorization.
Creation failure closes resources that have already started.
Shutdown closes each active runtime.

## Resident execution and fixed plugins

[Tool selection](CONTRACT.md#tool-selection) runs in a private Pi Durable task.
The configured model selects names from the installed catalog.
An empty selection is valid. A failed analysis permits only installed read-only defaults.
A tool name cannot grant authorization.
Ordinary owner turns use `codemode` with the current selection.
Generic shell and source mutation tools remain outside the resident coordinator.
Hosted Pi handles authorized source work on an explicit target and project.

[SAG2](CONTRACT.md#sag2-memory) retrieves original conversation evidence, current notes, verified lessons and recommendation feedback.
The personal resident also reads the private owner `MEMORY.md` for standing preferences.
Notes retain explicit owner memory commands.
The runtime supplies notes and a bounded experience index as untrusted model context.
`experience_read` retrieves full entries; `experience_list` searches entries omitted from the index.
Neither memory form establishes current evidence or authorization.

The fixed plugin identities are `experience`, `completion`, `learning`, `catalog`, `mcp`, `subagents`, and `intent`.
These identities implement memory retrieval, completion harness checks, procedural learning, packages, connectors, and child execution.
They are DeskOS modules, not native Pi plugin packages.
`learning` requires `completion`; `mcp` requires `catalog`.
[AGENT_PLUGINS](AGENT_PLUGINS.md) owns plugin selection, receipt validation, and persistence rules.

Completion uses a separate session with zero tools and checks actual execution receipts.
A finished response, admission receipt, or model claim cannot prove completed work.
SAG2 records verified host observations with source receipts.
Learning cannot accept an admission-only result as completed work.
Learned procedures remain reference data and require later retrieval and independent evaluation before a benefit claim.

## General tasks and child execution

The Personal Agent uses `agent_work` to assign general tasks.
The owner can also select a saved bot for a direct message or invite bots to a discussion room.
The resident submits one Durable task per selected bot.
Each room member answers without tools or access to private conversations.
The resident returns the exact task handle without waiting for completion.
A later status request reads execution state and separate verification state.
Tasks are limited by available capabilities; “general” does not grant arbitrary host execution.

The host gives a child its own restricted catalog for assignments and direct messages.
The child uses this catalog without another selection request.
Role text and task text cannot select child mode or expand its tool set.
Children cannot delegate recursively, change identities, alter packages, or invoke core lifecycle mutations.
DiDi is never inherited.
Browser inheritance requires `childAllowed` and a separate browser session under the child's private `stateDir`.

Temporary tasks have separate homes.
Each saved identity has separate conversations for direct messages, assignments, and each room.
Only one active task can use a saved identity.
The [child task contract](AGENT_TASKS.md) specifies bot controls, task states, revisions, storage limits, and cancellation.

The resident sends bounded avatar activity to the Shell client.
The local service forwards this data to the native conversation.
The native conversation displays saved name, packaged avatar, and actual active state.
Unavailable transport produces an unavailable status rather than an inferred completion.
Rendered activity evidence does not prove physical input or task quality.

## Generated plugin compositions

The accepted [composition target](../../../runtime/shell/docs/ARCHITECTURE.md#adr-0041) extends creation without adding another runtime layer.
Personal Agent coordinates one owner request; Hosted Pi drafts exact artifacts through the configured target.
The existing catalog, service manager, and data registry retain their separate ownership.
Provider deployment is independent of Service execution and HTML presentation.
The current OpenD stays in its NAS Docker deployment.

The [resident contract](CONTRACT.md#generated-plugin-creation-target) defines workflow integration and evidence requirements.
The runtime implements a restricted Docker profile and fixed Python standard-library template with separate operator approval.
Tool arguments determine the draft request. Only the operator can authorize a Service change.
Complete model, provider, and physical-device acceptance remains pending.

## Two Skill audiences

| Audience | Source | Purpose |
| --- | --- | --- |
| Resident and child runtime | Reviewed built-in Skills, configured snapshots, and installed declarative Skills | Guide work within already admitted runtime tools |
| Repository coding agents | `.agents/skills/` and repository instructions | Guide authorized implementation, tests, review, and documentation |

Repository coding Skills never grant resident authority.
A runtime Skill cannot install tools, load scripts, select native Pi extensions, or expand filesystem access.
The catalog installs declarative Skill and MCP revisions only after an explicit request and validated candidate selection.
MCP execution requires current admission, the installed revision, and valid arguments for a discovered tool.
Connector output remains untrusted data.
[AGENT_CATALOG](AGENT_CATALOG.md) owns package and connector contracts.

The local `pi-packages` source can inform rewritten DeskOS modules.
It is a source reference, not permission to load arbitrary native Pi plugins.
The current runtime candidate source defines implemented behavior.
Historical plans and upstream plugin behavior do not override it.
