# Agent Gateway

The Mac runs one resident gateway for Pi, Codex, Claude, and configured ACP providers.
DeskOS uses one session interface for their histories, replies, input requests, and cancellation.
The gateway uses each agent's native protocol. It does not install agent plugins.
The Reply button forwards the owner's text to the selected session without intent classification.
Requests without a selected session use [Personal Agent tool selection](../personal-agent/docs/CONTRACT.md#tool-selection).
Confirmed replies show the exact native answer after the matching turn finishes.
Complete native answers of up to 600 characters use their original text without another summary generation.
Their provenance records an exact source. Longer reports retain the reviewed summary path.
This result check does not require summary generation or resend the instruction.

## Ownership

The gateway reads existing agent directories and configuration.
It writes only its private state under `~/.local/state/odk/agent-gateway`.
Native agents can write their session records and required runtime locks.
The macOS process policy refuses changes to agent configuration, credentials, skills, and project instruction files.
Native Codex SQLite state uses the gateway's private directory.

Existing terminal histories remain readable. A history file does not prove that its process runs.
Unknown process state remains `unknown`.
A live external terminal is read-only unless it already exposes an authorized native connection.
An explicit resume starts a gateway-owned native connection with the original native identity.
A native refusal never creates a replacement session.

## Install on the Mac

Install the pinned dependencies in this package:

```sh
pnpm install --frozen-lockfile
```

After deployment authorization, install the resident gateway:

```sh
node scripts/install-macos.cjs --install
```

The installer writes an immutable source bundle and the `com.odk.agent-gateway` LaunchAgent.
It installs `~/.local/bin/odk-agent-gateway`.
It preserves the existing read-only collector path when that collector is installed.
An update waits for the selected release identity before it removes older owned bundles.
It retains one previous bundle. It does not edit agent configuration.

The default project roots are `~/Developer` and `~/Documents`.
Optional gateway settings belong in `~/.config/odk/agent-gateway.json`:

```json
{
  "roots": ["/Users/operator/Developer"],
  "providers": {
    "opencode": {
      "protocol": "acp",
      "command": "/Users/operator/.opencode/bin/opencode",
      "args": ["acp"],
      "readOnlyPaths": ["/Users/operator/.local/share/opencode"],
      "stateEnvironment": {
        "OPENCODE_DB": "opencode.db",
        "XDG_DATA_HOME": "data",
        "XDG_STATE_HOME": "state",
        "XDG_CACHE_HOME": "cache"
      }
    }
  }
}
```

`readOnlyPaths` protects additional original agent directories or files.
The gateway refuses a state directory inside those paths.
`stateEnvironment` maps the listed storage variables below the gateway's private `native/<provider>` directory.
It accepts only the four storage variables in this example and relative paths without parent traversal.
This setting cannot supply models, permissions, or credential values.
It preserves the agent's home and configuration search path.
Storage redirection creates a separate native data store. It does not copy saved credentials.
The agent still reads its existing configuration. A selected provider can require separate native authentication.

The gateway reads reporting destinations from `~/.config/odk/desks.json`.
This existing file retains the desk addresses, reporting identities, and reporting tokens.
The gateway waits for the desk's `agent-sessions-v1` capability before reporting shared sessions.
Older Pi reports remain compatible. The gateway's matching native identity takes precedence.

## Desk control

DeskOS controls the private gateway socket through a configured SSH helper.
Reporting tokens grant no control.
Pin the Mac host key from a trusted source. Keep strict host-key checking enabled.
Bind each desk's control key to this fixed command:

```text
/Users/operator/.local/bin/odk-agent-gateway --allow-root /Users/operator/Developer
```

The helper preserves that project boundary before it forwards a request.
Use `endpointKind: "agent_gateway"` in the desk's existing task-target configuration.
Set `reportMachines` to the gateway's reporting identity.
The [Mac target example](../personal-agent/docs/task-targets.mac.example.json) shows this binding.
Keep the CM5 resident Hosted Pi target separate.

## Claude API authentication

The resident gateway can use a Claude-compatible API without a terminal login.
Set `providers.claude.api` in the gateway settings:

```json
{
  "providers": {
    "claude": {
      "api": {
        "baseUrl": "https://api.anthropic.com",
        "model": "claude-sonnet-4-6",
        "credential": {
          "service": "com.odk.agent-gateway.claude-api",
          "account": "default"
        }
      }
    }
  }
}
```

The credential can reference a macOS Keychain item or one variable in an existing private environment file.
The settings contain only the credential reference.
The gateway reads that credential when it opens a native connection.
It passes the credential through the SDK environment without writing it to session records or agent configuration.
`authMode` defaults to `api-key`. Set it to `bearer` when the selected API requires a bearer token.
The API selection removes inherited OAuth and cloud-provider selectors from that connection.
An unavailable credential prevents the native process from starting and reports `native_api_credential_unavailable`.
The original Claude settings and permissions remain readable and unchanged.
Without `api`, the native agent keeps its existing authentication behavior.

To reuse an existing `claude --NAME` provider, replace `baseUrl` and `model` with an environment source:

```json
{
  "credential": {
        "file": "/Users/operator/.config/zsh/.secret",
        "variable": "MAGPIE_API_KEY"
  },
  "environment": {
    "interpreter": "/opt/homebrew/bin/python3",
    "module": "/Users/operator/.config/zsh/claude-provider.py",
    "file": "/Users/operator/.config/zsh/.claude-providers.toml",
    "provider": "magpie"
  }
}
```

Place this object in `providers.claude.api`.
The source module must provide `load(Path)` and `environment(fields)` functions.
The gateway reads the existing provider table for each new connection.
It supplies the selected credential to that provider's declared token variable.
An environment credential file must belong to the gateway user and exclude group and other access.
The reader parses environment assignments without executing shell commands or changing the parent environment.
The reader cannot write files or create Python bytecode caches.
Only API authentication, model aliases, and supported tuning variables reach the native connection.
Permission settings and unrelated environment overrides are excluded.
The gateway does not copy or edit the provider table.
The native process cannot change referenced credential files or provider sources.

## Session contract

Requests use `version: 1`, a UUID `requestId`, and one command.
Read commands are `health`, `list`, `status`, `history`, and `events`.
Mutation commands are `start`, `resume`, `prompt`, `cancel`, `respond`, and `end`.
Mutations require a stable UUID `mutationId`.
Existing-session mutations require `sessionId` and the current `expectedRevision`.
Cancellation also requires the current `nativeTurnId`.
Input responses require the pending `nativeRequestId`.
`subscribe_completions` supplies bounded completion notifications and heartbeats.

Gateway session identity and native session identity are distinct.
Partial and final output update one message identity.
History retains at most 300 events and a bounded byte tail.
Gateway event positions support resumption; they are not native file positions.
An accepted or queued message is not a completed turn.
A lost mutation receipt never causes automatic resubmission.
Restart preserves receipts and marks owned native connections interrupted.
Explicit End disables automatic restoration.

Pi uses RPC. Pi 1.12 sends `agent_settled` after the last retry.
The gateway accepts `agent_end` as the boundary only for older clients that omit `willRetry`.
A successful Pi turn requires a final text answer with `stop` and a result for each tool call.
An empty or image-only result identifies the matching call without copying the image.
When original events contradict an old completion, the reader corrects the view and keeps the journal unchanged.

Codex uses App Server JSON-RPC. Claude uses its official Agent SDK input stream.
The [transcript reader](src/alma-transcript.cjs) adapts [Alma Herdr](https://github.com/yetone/alma/blob/3bf6b2f674418c2fb5240bb81598e7f439d32ed7/electron/herdr/transcript.ts) under its [MIT license](src/ALMA-LICENSE).
It removes internal context and keeps native turn boundaries.
An explicit Codex task start takes precedence over an inferred message boundary.

ACP providers negotiate their native session capabilities.
The [ACP adapter](src/acp-session.cjs) follows [Alma stream handling](https://github.com/yetone/alma/blob/3bf6b2f674418c2fb5240bb81598e7f439d32ed7/server-go/ai/acp/stream.go).
It separates text before a tool call from the answer after that call.
It records each terminal tool result once, including a result in the first event.
ACP output limits and refusal remain failed turns. Only `end_turn` reports successful completion.
The native stop reason takes precedence over a requested cancellation.
The gateway preserves configured models and permissions. Approval responses apply once.

## Verification

```sh
pnpm test
```

After real-provider authorization, run the isolated native acceptance:

```sh
node scripts/verify-native.cjs --real --agents=pi,codex
```

This check creates separate native sessions, verifies two replies, checks mutation deduplication, cancels a turn, and ends the sessions.
It compares configuration fingerprints. It does not establish device display or physical input acceptance.
After a Claude authentication failure, restore the selected login or API credential.

## References

The adapter boundaries follow [T3 Code's provider interface](https://github.com/pingdotgg/t3code/blob/caef8c3847be4580aa035279e5a7f86e89e458a5/packages/provider-core/src/server/ProviderAdapter.ts).
Native protocol references are [Pi RPC](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/rpc.md), [Codex App Server](https://developers.openai.com/codex/app-server), [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript), and [ACP](https://agentclientprotocol.com/protocol/v1/initialization).
