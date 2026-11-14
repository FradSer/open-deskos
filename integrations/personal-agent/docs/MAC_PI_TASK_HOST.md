# Mac Hosted Pi task host

A Mac Hosted Pi host owns persistent Pi sessions. The CM5 Personal Agent reaches it through a fixed SSH helper.
The [contract](CONTRACT.md#hosted-pi-setup) owns the protocol, admission and lifecycle rules.
This runbook owns staging, activation and acceptance on a Mac.

Staging writes private files only. It does not activate the host.
The [contract](CONTRACT.md#hosted-pi-setup) owns the activation boundary.

## Prerequisites

- Use Node 22.19 or later. Use a stable `node` directory.
- Use a full Open DeskOS checkout. The daemon loads Shell modules from `runtime/shell/src/`.
- Give the service user Pi authentication under `PI_CODING_AGENT_DIR`.
- Choose at least one approved development root. Each root must be an absolute directory.
- Use `plutil` from macOS. The installer lints the generated LaunchAgent when `plutil` exists.

Do not use a `fnm_multishells` directory for `--node-bin`.
That path changes on every login. A LaunchAgent that names it cannot start after a new login.

## Stage the host

Preview the plan first.

```sh
sh integrations/personal-agent/scripts/install-mac-pi-tasks.sh \
  --home "$HOME" \
  --personal-agent-dir "$PWD/integrations/personal-agent" \
  --node-bin "$HOME/.local/share/fnm/aliases/default/bin" \
  --root "$HOME/Developer/open-deskos" \
  --ssh-host "user@mac-host" \
  --dry-run
```

The plan writes no file. Read every path in the plan.
Remove `--dry-run` to write the files.

The installer refuses an existing `pi-tasks.json`. Pass `--force` to replace it.
That flag replaces the whole file. Back up any optional `model` setting first.
The installer always regenerates the helper and the LaunchAgent from the templates.

## Generated files

| File | Mode | Content |
| --- | --- | --- |
| `~/.config/odk/pi-tasks.json` | `0600` | Approved roots, private state directory, private control socket |
| `~/.local/bin/odk-pi-task-control` | `0700` | Fixed SSH helper that carries one bounded version 1 JSON request |
| `~/Library/LaunchAgents/com.odk.pi-tasks.plist` | `0644` | LaunchAgent with substituted stable paths |
| `~/.local/run/odk/runtime` | `0700` | Private `XDG_RUNTIME_DIR` for endpoint publication |

The LaunchAgent sets `XDG_RUNTIME_DIR` to that private runtime directory.
Read [ARCHITECTURE](../../../runtime/shell/docs/ARCHITECTURE.md) for the published descriptor contract.
Start the Shell Host with the same `XDG_RUNTIME_DIR` so Console control can read that descriptor.
CM5 control through SSH does not need the descriptor.

## Activate the host

Activation needs operator authorization. Perform these steps after staging.

1. Lint the agent.

```sh
plutil -lint "$HOME/Library/LaunchAgents/com.odk.pi-tasks.plist"
```

2. Load the agent.

```sh
launchctl bootstrap gui/$(id -u) "$HOME/Library/LaunchAgents/com.odk.pi-tasks.plist"
```

3. Read the daemon state. Use `launchctl print gui/$(id -u)/com.odk.pi-tasks`.

4. Send one bounded list request through the helper.

```sh
printf '%s\n' '{"version":1,"requestId":"check-1","command":"list","project":"/absolute/root"}' \
  | "$HOME/.local/bin/odk-pi-task-control"
```

The reply must carry version 1, the same request ID and `ok: true`.

## Configure the CM5 target

Read [task-targets.mac.example.json](task-targets.mac.example.json).
Copy the `mac` entry into the private CM5 file named by `ODK_TASK_TARGETS_FILE`.
Set `host` to the SSH destination of this Mac.
Set `executable` to the absolute path of the staged helper.
Set `roots` to the approved absolute development roots.

Set `ODK_TASK_TARGETS_FILE` in one Personal Agent service configuration source.
Configure service-user SSH keys and `known_hosts` separately.
Confirm reachability with `coding_tasks_list` before authorized work.

## Acceptance checklist

Use the CM5 Personal Agent with target `mac`.

1. **Start a new task at a path.** Call `coding_targets`. Call `coding_task_start` with an explicit `target`, an absolute `project` and a `prompt`. Report the durable receipt. Admission is not completion.
2. **Give an existing task a next step.** Call `coding_tasks_list` under the configured root. Carry the session's own `project` and its `taskId` into `coding_task_prompt`. For a working turn, state `streamingBehavior`. Re-read `coding_task_status` before reporting progress.
3. **Continue a session like `/resume`.** Resolve the session with `coding_tasks_list`. Call `coding_task_prompt` on that exact identity. [Managed sessions](CONTRACT.md) owns restoration and its limits. The [managed-tasks scenarios](../features/managed-tasks.feature) cover recovery of an expired original session.
4. **Work at a requested path.** Pass the absolute `project` to `coding_task_start`. The host admits the path against its configured roots. The coordinator does not guess a host, root or project.

For an ordinary Pi session on the Mac, resume its original file with `pi --session /absolute/path/to/session.jsonl`.
That session then publishes its own endpoint. The [native Pi handoff](../features/native-pi-handoff.feature) owns that contract.

Never retry a mutation after an unknown outcome. Reconcile with `coding_task_status`.

## Verification

Run these checks from `integrations/personal-agent`.

```sh
node --test --test-timeout=120000 tests/mac-task-host-installation.test.mjs
node --test tests/task-host-installation.test.mjs
pnpm test
pnpm typecheck
```

The new tests stage into isolated temporary homes. They start offline daemons and answer `list`, `start` and `prompt` requests through the staged helper.

On current main, `pnpm test` and `pnpm typecheck` have unrelated failures. Compare them with a pristine HEAD baseline.

## Limits

- The installer does not load the LaunchAgent, start the daemon or write CM5 configuration.
- Offline tests do not prove live SSH, live model, live provider or device acceptance.
- `coding_task_start` stays under the owner request and proposal confirmation gates. This change adds no autonomous task launch.
- A Hosted Pi has the service account's file and command permissions. Configured roots govern admission only.
