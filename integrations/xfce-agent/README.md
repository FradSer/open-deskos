# XFCE desktop agent prototype

This prototype targets an isolated Debian 13 VM with XFCE, X11, and Chrome.
It supports one anonymous shopping fixture task.
It does not support real accounts, payments, production activation, or general desktop automation.

The task finds one 1 metre USB-C cable within the price limit and adds one item to the simulated cart.
The [fixture service](src/fixture.mjs) defines `FIXTURE_GOAL` and checks the result.
The request must include `desktopId: "anonymous-chrome"` and one constraint: `fixtureRunId=<current fixture run UUID>`.
A new task requires a fresh fixture with an empty cart and event log.
The same request ID returns its existing task without another admission check.

## Component boundary

The independent worker owns its model calls, screenshots, input loop, and task journal.
QMP supplies the VM framebuffer and sends keyboard and mouse events.
The operator uses an authenticated VNC view during private intervention.
The fixture monitor supplies verification evidence.
The worker excludes the fixture run ID and monitor data from model requests.

For each public screenshot, [the worker](src/model.mjs) starts a new Pi Durable conversation in memory.
The request contains the goal, one screenshot and input summaries from the current execution epoch.
For text input, each summary gives only the number of characters.
The model can use only `computer_action` to propose one action.
The worker stops the conversation before [the runtime](src/runtime.mjs) checks the proposal.
The runtime checks the execution epoch, privacy status, and action limits before it sends input to QMP.

The worker uses code from [Alma](https://github.com/yetone/alma/tree/3bf6b2f674418c2fb5240bb81598e7f439d32ed7) under the [MIT license](src/ALMA-LICENSE).
The worker reserves one frame per task until Durable closes the conversation.
It rejects a second submission of the same frame in that execution epoch.
Only the current execution can publish a request for private intervention after it releases input.
The [visual adapter](src/alma-computer-use.mjs) adapts actions and input summaries from `electron/mcp-servers/computer-use.ts`.
For a click, the model supplies `point: [x, y]` with two integers from 0 to 1000.
The worker maps each axis to the pixels of the submitted screenshot.
The upper left corner is `[0, 0]`.
The lower right corner is `[1000, 1000]`.
The worker rejects proposals if tool validation changes the arguments.
The model selects each action from the screenshot and the goal.

The worker also uses two components from `server-go/internal`.
The [QMP connection](src/alma-qmp.mjs) adapts the request queue in `computeruse/conn.go` to one VM socket.
The [screen loop](src/alma-screen.mjs) adapts `screenlive/input.go` and `screenlive/pump.go`.
The loop checks public access again after capture, before inference, and before input.
The driver releases held keys on cancellation and never repeats input after a lost connection.

The coordinator has a separate Pi Durable conversation with these desktop tools.

- `desktop_task_start`
- `desktop_task_status`
- `desktop_task_result`
- `desktop_task_cancel`
- `desktop_task_resume`

The coordinator receives task handles, status, and bounded result summaries.
It receives no screenshot bytes, input controls, or private intervention tickets.
An admission receipt does not prove completion.
Worker verification remains a reported result until separate evidence supports the requested outcome.
See [the coordinator skill](../personal-agent/src/skills/desktop/SKILL.md).

## Start the worker

Use an ordinary host user.
Keep the configuration file private, with mode `0600` and one link.
Use absolute paths for the configuration file and its filesystem fields.
Keep sockets below `/run/user/<uid>/` in a private directory owned by that user.

The configuration fields are:

| Field | Purpose |
| --- | --- |
| `stateDirectory` | Private task journal, evidence, and operator key directory |
| `rpcSocket` | Private Unix socket for coordinator task requests |
| `qmpSocket` | Operator-configured QEMU monitor socket |
| `vncSocket` | Operator-configured QEMU VNC socket |
| `fixtureEndpoint` | Loopback HTTP endpoint for the anonymous fixture monitor |
| `modelsFile` | Private Pi model file that lists the permitted visual models |
| `providerId`, `modelId` | Optional pair that selects the visual model for this worker |
| `thinkingLevel` | Optional Pi thinking level for this worker |
| `operatorPort` | Loopback operator port; `0` selects an available port |
| `assetsDirectory` | Local noVNC assets directory |

Run this command from this integration directory:

```sh
node src/main.mjs --config /absolute/private/worker.json
```

The worker reports its operator port and the operator key file path.
Keep the key outside coordinator requests and logs.
[The entry point](src/main.mjs) owns configuration validation and startup behavior.

### Visual model selection

The worker uses only chat models in `modelsFile` that explicitly list `image` in `input`.
The provider or model must specify the `openai-completions` API and a base URL.
The provider must supply a literal API key in the private model file.
The worker does not run credential commands or follow redirects.

The worker first checks `providerId` and `modelId` in the worker configuration.
If both are absent, it reads `defaultProvider` and `defaultModel` from `settings.json` beside `modelsFile`.
Without either selection, the file must contain exactly one compatible model.
An incomplete or incompatible selection stops the worker before it sends a screenshot.

The worker uses `thinkingLevel`, then Pi's `modelThinkingLevels["provider/model"]`, then `defaultThinkingLevel`, in that order.
Pi limits the selected level to the model's capabilities.
The worker keeps both files unchanged.

### Guest installation

Guest provisioning belongs to `scripts/provision-cm5.sh` and `guest/`.
Those components have separate host acceptance requirements.
Their presence does not prove VM installation, acceleration, or device acceptance.
Do not activate a production service from this prototype procedure.

## Private intervention and recovery

Private takeover stops new model observations and invalidates the current execution epoch.
The worker drains pending work and releases input before operator access becomes ready.
Private operator input and pixels do not enter model history or stored screenshot evidence.
Only the authenticated operator interface can authorize private resumption.
Resumption requires the current ticket and revision, followed by a fresh observation.
The coordinator resume tool can resume only an ordinary interrupted task.
It cannot confirm login, MFA, or human verification.

Cancellation drains pending execution and releases input.
It does not undo an action already sent.
Restarted tasks do not automatically replay actions.
A dispatched action without a confirmed result requires independent reconciliation.
A persistence failure isolates the runtime until recovery.
Status and result APIs cannot expose an uncommitted success.
See [the runtime scenarios](features/xfce-agent.feature) and [QMP scenarios](features/qmp-desktop.feature).

## Verification scope

Run local automated checks with:

```sh
pnpm test
```

The [worker tests](tests/model.test.mjs) use Pi Durable and a local model simulator.
The [delegation harness](../personal-agent/scripts/test-desktop-delegation-live.mjs) runs the Pi Durable harness and Code Mode sandbox.
It uses the resident port of Alma tool analysis and the tool filter for each turn.
The coordinator can send one authorized operation with the exact arguments to the socket.
Each phase uses a new conversation in memory.

### Live model check with simulated input

The [live check](scripts/test-delegated-vision-live.mjs) uses the selected visual provider for both the coordinator and a separate worker process.
The worker generates two colored controls and sends only the generated frames to its model.
The input controller sends events to the simulated display.
The check does not access the operator desktop, a VM, a camera or a microphone.

Use a private directory and a [visual model file](#visual-model-selection).
The following command makes live model requests that can incur charges.

```sh
node scripts/test-delegated-vision-live.mjs --live --directory "$PRIVATE_DIR" --models-file "$MODELS_FILE" --lifecycle
```

The default check tests task admission, visual input and the verified result.
The `--lifecycle` option also tests interruption, status, recovery and cancellation during a private wait.
The report contains model usage, action types and tool names.
The check removes the temporary state and images after the run.
This check does not establish device acceptance.

### Device checks

The standalone delegation fixture accepts `--synthetic`, `--socket`, `--directory`, `--request`, and `--phase`.
The `--synthetic` option selects Pi's test provider for the coordinator.
The independent socket service owns worker inference.
The request argument names a JSON file.
Phases are `start`, `status`, `result`, `cancel`, and `resume`.

The [device harness](scripts/test-anonymous-loop-live.mjs) tests the fixture, private takeover, cancellation, and pending-decision recovery.
The default configuration uses a synthetic coordinator and the configured visual provider.
The `--synthetic-worker` option uses a fixed fixture plan without model calls.
That option cannot establish visual model capability.

Use `--live-coordinator` to test the configured model as both the text coordinator and the visual worker.
This option makes additional requests that can incur charges.
Do not combine this option with `--synthetic-worker`.

```sh
node scripts/test-anonymous-loop-live.mjs --config "$WORKER_CONFIG" --directory "$PRIVATE_DIR" --live-coordinator
```

Use a fresh private output directory for each run.
The harness records public frames and bounded task receipts.
It does not record the private VNC stream.
See [the current handoff](CONTEXT.md) for device status and remaining acceptance work.
