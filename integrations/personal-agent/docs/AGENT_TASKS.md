# DeskOS child tasks

The `subagents` plugin is a fixed DeskOS implementation.
It does not install or load `pi-subagents` or another native Pi extension.
[Pi Durable](CONTRACT.md#durable-runtime) owns each child conversation and its tool execution.
The [scheduler](../src/agent-tasks/scheduler.mjs) creates one `odk.bot-turn` task for each admitted participant.
The scheduler and its worker use the same request ID.
The scheduler records only the turn key and outcome.
Only a worker can call its approved model and tools.

## Task lifecycle

The scheduler records admission before the child starts work.
Each task has an exact UUID handle.
`starting`, `running`, and `cancelling` describe active execution.
`finished`, `failed`, `cancelled`, and `interrupted` describe an inactive turn.

A finished response is separate from completion verification.
The response can have `not_run`, `passed`, or `needs_review` verification.
The completion plugin checks actual tool receipts in a separate session without tools.
Learning requires passed completion checks and excludes admission-only checks.

`agent_start` and normal `agent_input` calls [wait for the child](../src/alma/task-output.mjs) by default.
Set `run_in_background` to `true` for immediate admission.
A running state confirms admission only.
A finished state includes the response and its separate verification state.
Earlier answers remain in the conversation as history.
For a new assignment, the parent sends the current request to the child.
The parent receives reporting instructions only after a verified child result arrives in this turn.
The task tools keep the assignment, role and verification summary in the local record.
Each foreground task needs a completion check that cites a verified `child_result` from its latest assigned turn.
The verifier checks the task ID, turn number, and exact quotation.
An independent parent operation cannot replace the child's result.
An unverified status read supplies only task metadata to the verifier.
Private results stay out of separate verification requests, including after a restart or continuation.
The host treats interrupted tasks and older records without a privacy flag as private.
The owner can still read the original answer and its recorded verification status.
Only `agent_status` has a default wait of 30000 milliseconds.
The caller can set `timeout` for that read.
The permitted range is 0 to 600000 milliseconds.
A timeout or cancellation of the wait leaves the child running.
An explicit [owner stop](CONTRACT.md#durable-runtime) cancels the active delegations on that thread.
`agent_stop` cancels the exact active task.
Cancellation cannot undo effects that already occurred.
The runtime never replays a task automatically.

Use `agent_input` to continue an inactive task.
Each assignment gets a [step budget](../src/alma/subagent-budget.mjs) of 100 by default.
Set `max_steps` from 10 to 500 on `agent_start` or normal `agent_input`.
A continuation keeps the previous limit unless you supply a new one.
A steer cannot change the limit.
One model response with multiple tool calls uses one step.
The child receives reminders during the last fifth of its budget.
The final step permits a report only.

For a running assignment, read `taskId` and `turn` with `agent_status` and `block: false`.
Send both values with `mode: "steer"` and the new `request` to `agent_input`.
The `queued` receipt confirms only that the host received the message.
Normal input cannot interrupt a running task.

The [child controller](../src/alma/subagent-control.mjs) holds up to eight pending messages with a combined limit of 8192 UTF-8 bytes.
The child receives them in order at its next model request, after all results from the preceding tool round.
[Steering](../src/alma/steer-fold.mjs) uses the latest Pi request after compaction.
A repeated tool call ID cannot move an earlier instruction past a later tool result.
The host discards pending messages when the task stops or finishes.
The same task cannot receive those messages after a restart.
Direct messages and rooms do not accept this command.
Live activity times remain separate from the saved task record.

## Temporary children

A temporary child receives an explicit task and optional role guidance.
Its private home belongs to its task handle.
Its conversation and experience remain separate from the parent and other children.
Continuing the same task reuses that home.
A different temporary task does not reuse it.
The runtime preserves task records without creating a saved identity.

## Saved identities

A saved identity contains an ID, display name, role, built-in avatar, and content revision.
Each identity has separate private directories for assignments and direct messages.
Each directory keeps explicit notes and learned experience across restarts.
Each assignment has its own Durable journal under the task ID.
Use `agent_input` with that ID to continue the assignment.
A new assignment cannot restore a different task or an earlier shared journal.
Direct messages keep a separate conversation.
Only one active task can use the same identity.
An admitted task retains the identity revision and role that it selected.

Use `agent_identity_list` to find saved identities.
Use `agent_identity_read` before an update.
Use `agent_identity_save` with the exact `expectedRevision` to update an identity.
Preserve fields that the owner did not request to change.
Starting a task does not create an identity implicitly.

Avatar ids are `agent`, `book`, `code`, `compass`, and `spark`.
They select packaged artwork without an external image URL or executable entry.
The conversation displays the saved name, avatar, and active state.
Unavailable transport changes retained activity to `Status unavailable`.

## Bot conversations

The Shell shows **Bots** when the resident has the [subagents plugin](AGENT_PLUGINS.md#configuration).
The bot list uses the same saved identities as the Personal Agent.

1. Open **Bots** in the Personal Agent panel.
2. Select **New bot** to add a saved identity.
3. Enter the name and a permanent bot ID.
4. Select an avatar.
5. Enter the role.
6. Select **Save**.
7. Send a message in the bot conversation.

To continue a conversation, select the bot in the list.
You can also select **Open** on an active assignment.
Use **Edit** to change the name, avatar, or role.
Earlier turns keep their original identity data.
**Stop** applies only to the selected task ID and turn number.
Each bot has a separate draft while the panel stays open.

The conversation shows recent direct messages and the latest turn of each assignment.
**From Personal Agent** identifies an assignment.
If the last turn is a finished assignment, the next direct question can refer to that answer.
The resident supplies only the answer and verification state as reference data for that turn.
The bot gets no parent request or parent conversation with this reference.

The resident compares the identity revision and conversation cursor with the current data before it accepts a message.
Only the display that sent the command receives the result.
Other displays receive a change signal and can read the current data.
The public conversation, task tools, and display relay cache contain no direct messages.
If the connection fails before a receipt arrives, read the conversation before you send the message again.
The Shell does not send the message again automatically.

## Discussion rooms

1. Select **New room** in **Bots**.
2. Enter the room name.
3. Select two to four saved bots.
4. Select **Create room**.
5. Send a question to all members or select a mention.

Use `@id` or a unique display name to select a member.
Use `@all` or omit mentions to ask all members.
The resident rejects unknown and ambiguous mentions.
A member answers once, in the order of the first mentions.
The host checks all selected members and the available capacity before it saves a round.
**Stop** cancels the remaining replies in that round.
The display keeps completed answers.

Each member has a separate Durable conversation for each room.
The model receives its current role, the question, and recent public rounds with completed answers.
All selected members receive the same history.
The host marks the recipient's own answers in each copy.
The model receives no direct messages, other roles, assignment records, notes, or tools.
The current round cannot supply context to another member of that round.
The display identifies the author at admission.
The resident sends drafts only in private reads and discards them at the end of the turn.

The [Alma port](CONTRACT.md#durable-runtime) separates identities, direct threads, and room members.
The [mention parser](https://github.com/yetone/alma/blob/3bf6b2f674418c2fb5240bb81598e7f439d32ed7/server-go/internal/bots/mentions.go) uses Unicode boundaries and the longest applicable name.
The [room scheduler](https://github.com/yetone/alma/blob/3bf6b2f674418c2fb5240bb81598e7f439d32ed7/server-go/internal/bots/room_lanes.go) separates work by room and member.
DeskOS also applies its host capacity and authorization checks.

## Child capabilities

The child receives its task without the parent conversation.
Saved role text supplies bounded task guidance within existing host rules.
It cannot grant permissions or replace the actual task request.

The main conversation uses [tool selection](CONTRACT.md#tool-selection) for delegation.
For a direct message, the owner selects the bot in the Shell.
The host restricts the child catalog before registration.
The host uses the same tool list for the current request and the Pi configuration.
The list includes the [script executor](https://github.com/yetone/alma/blob/3bf6b2f674418c2fb5240bb81598e7f439d32ed7/electron/tools/agentExecutor.ts#L565-L581), which DeskOS implements with Pi `codemode`.
It does not run a second selector.
Task text, saved role text, and model output cannot select this host-only mode.
The child finds available tools and examines the evidence.
Admission does not establish feasibility or completion.
The catalog can include desk readers, installed MCP tools, and reviewed operator capabilities.
It cannot start another child, change identities, alter packages, or substitute core lifecycle mutations.
Each child has separate mutation reservations.

The reviewed registry controls capability inheritance through `childAllowed`.
DiDi is excluded.
An inherited browser uses a separate session under the child's private `stateDir`.
It does not share the parent's browser session.

Children share the installed declarative Skill and MCP catalog with the resident.
The child can inspect and call an installed MCP server.
The host closes the connections when the child stops.
The child stores its notes and learned experience in its own home.
The host omits the experience tools when the child has no visible entries.
A search with no matches cannot establish that the store is empty.
Ride transactions and proactive proposal execution are not inherited.
The child cannot load arbitrary Pi packages or extensions.
Repository `.agents/skills/` files guide coding agents and grant no resident or child authority.
The [unified architecture](UNIFIED_ARCHITECTURE.md) separates both Skill audiences.

## Storage and bounds

The [registry](../src/agent-tasks/registry.mjs) uses a private SQLite database and a single writer lock.
The file is `<stateDir>/personal-agent/children/bots.sqlite`.
The first transaction imports existing profiles and assignments from `state.json`.
It imports each valid `direct-<id>.json` history with its original thread ID.
The resident leaves those files unchanged and does not read them again after migration.
A damaged private conversation or round does not block other conversations.
The runtime rejects linked or shared storage.

At capacity, the registry keeps existing assignments and refuses new assignments.
`agent_input` replaces the current turn of an existing assignment.
Direct messages use one stable thread per bot.
The registry removes the oldest display records first.
The Shell reports omitted turns or whole rounds.
These limits do not delete the Pi Durable conversations.

| Resource | Limit |
| --- | --- |
| Concurrent workers across assignments, direct messages, and rooms | 4 |
| Saved identities | 64 |
| Assignment records | 128 |
| Profiles and assignment records together | 4 MiB |
| Assignment request | 8 KiB |
| Message or role from the Shell | 3000 UTF-8 bytes within a 4096-byte command |
| Recent direct messages per bot | 32 turns within 96 KiB |
| Rooms | 16 rooms with 2 to 4 members each |
| Room display records | 32 recent rounds per room |
| Room context | 8 recent public rounds within 32 KiB |
| Conversation on the display | 32 replies within 112 KiB |
| Role guidance | 4 KiB |
| Direct or assignment response | 16 KiB |
| Room response on the display | 8 KiB |
| Display name | 120 UTF-8 bytes |

A restarted registry marks previously active tasks `interrupted` without dispatching work.
Cancelled or late callbacks cannot establish successful completion.
Storage failure stops new admission and reports incomplete execution.

## Verification

Run the core checks from `integrations/personal-agent`.

```sh
node --test tests/agent-tasks.test.mjs tests/bot-chats.test.mjs tests/bot-rooms.test.mjs
node --test tests/central-channel.test.mjs tests/display-relay.test.mjs
pnpm typecheck
```

Run the resident checks from the same directory.

```sh
node --test tests/agent-task-resident.test.mjs
```

The resident tests use actual Durable execution with an offline provider and disposable MCP subprocesses.
They cover admission, isolation, saved identities, completion, learning, and retrieval after restart.
They do not establish live-model quality or a learning benefit.

Run the display checks from `runtime/shell` in an isolated Electron environment.

```sh
pnpm exec electron tests/agent-task-avatars.cjs
pnpm exec electron tests/agent-bots.cjs
```

These checks use synthetic status data without a production service or hardware capture.
They cover bot controls, four themes, narrow windows, large text, and the fixed composer.
Physical input and deployed-device acceptance remain separate.

Run the full offline activity pipeline from `runtime/shell`.

```sh
node --test tests/acceptance/agent-task-pipeline.test.cjs
```

The check requires Node.js and both package dependency directories.
It submits tasks through the rendered composer.
Actual Durable execution, service transport, the Main channel plugin, and preload deliver child activity to the conversation.
The check covers reconnect, a new resident process, cancellation, inactive activity removal, and private process cleanup.
The new process must retain the original identity and completed task record.
The bot must answer a direct question about its assignment and continue the private conversation after restart.
The display must also reopen a room with two independent replies from the previous resident process.
Negative checks reject missing identities and forced process termination.
The Node test removes the private profile after Electron exits.
Only model responses, intent decisions, and unrelated desk readings use fixtures.
It makes no external model calls and does not establish task quality or physical input.
