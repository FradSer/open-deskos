# Live Personal Agent acceptance

This runner checks real-model behavior against synthetic reports and a local MCP server.
It does not establish production behavior or physical device acceptance.
The [implementation status](PERSONAL_AGENT_IMPLEMENTATION.md) owns the current verification state.

## Resident and delegation checks

Use temporary test accounts and a private Pi directory.
The following checks use synthetic inputs.
They do not activate the Shell or capture microphone or camera data.

| Command | Coverage |
| --- | --- |
| `pnpm test:resident:live --plan` | List the available resident cases without a provider request |
| `pnpm test:resident:live --live` | Check owner turns, speech recognition, application placement, widgets, Intent, packages, file reads, browser reads, completion, notes and history |
| `pnpm test:resident:live --live stop` | Stop a partial reply, verify the provider cancellation, and reject the old ID during a new turn |
| `pnpm test:resident:live --live memory history` | Check explicit notes and history across a resident restart with local SAG2 |
| `pnpm test:delegation:live --live` | Check a child, a direct conversation, a room, Hosted Pi, and the native gateway |
| `pnpm test:proactive:live --run` | Check suggestions and private source handling with test data |
| `pnpm test:proactive:live --run --corpus` | Check four Data Link suggestions and save the status frames for Shell |
| `pnpm test:overview:live --run --synthetic-only` | Check Home updates with test readings |

Append case names to select specific resident or delegation checks.
The speech case uses macOS `say` and `afconvert` to make a test recording.
For local transcription, set `ODK_STT_PORT` to the bridge port.
An explicit device-local `ODK_PERSONAL_AGENT_STT_URL` overrides a valid port.
An invalid port stops the voice check before transcription.
The test uses Aliyun only when you omit both settings.
Set `ODK_PERSONAL_AGENT_STT_MODEL` if the endpoint needs a model name other than `whisper-1`.
The browser case uses an isolated command fixture.
It checks exact random values from the page and the button label.
It opens no external page.
The Intent case uses Jev by default. The `fallback` case disables Jev.
Set `ODK_JEV_PROVIDER=disabled` to use the configured Pi model for both cases.
The resident check uses temporary SQLite and Pi Durable state.
It reopens the resident to verify saved notes, removal and conversation recall.
The delegation check uses `DASHSCOPE_API_KEY` with a temporary provider profile.
To test a custom model, set `PI_CODING_AGENT_DIR` to a private test directory.
Declare one `openai-completions` provider and one chat model.
Use a literal test key and an HTTPS or loopback endpoint.
The model-specific thinking level takes precedence over the Pi default.
Run `pnpm test:delegation:live --live --configured`.
The report distinguishes model requests from tool receipts.
A selected name alone cannot establish execution.
The [desktop check](../../xfce-agent/README.md) uses synthetic frames and a separate worker.

For a corpus run, set `ODK_PROACTIVE_LIVE_OUTPUT` to a new private directory.
The runner writes `corpus.json` only after all four checks pass.
Run the [capture script](../../../runtime/shell/scripts/capture-paradigms.cjs) from `runtime/shell`.

```sh
node scripts/capture-paradigms.cjs --corpus "$ODK_PROACTIVE_LIVE_OUTPUT/corpus.json" --out /absolute/private/captures
```

The preview uses the native MyGo conversation and the supplied frames.
System is the default.
Set `ODK_THEME=pixel` to inspect the same data in Pixel.
The check requires a ready provider, advice, evidence and a read-only next step.
It cannot execute a suggestion.
Keep the output in a private directory.

## Inspect the plan

Run this command from `integrations/personal-agent`.

```sh
pnpm test:agent:live --plan
```

Plan inspection makes no external requests.
It does not read provider credentials or require Docker.

## Select the evaluation layer

Daily checks use affected offline tests and, when necessary, one authorized targeted live scenario.
A deterministic service fix does not require a complete model evaluation.
Deployment acceptance uses the delivery core.

The default `core` mode covers six scenarios:

1. Install a staged Skill through a natural-language request.
2. Install a staged MCP connector through a natural-language request.
3. Create a saved identity with a name, role, and built-in avatar.
4. Execute a saved report and check its result and completion.
5. Restart the resident and check the saved identity, current result, completion, and a new full-entry experience read.
6. Execute a separate temporary child and check its result and completion.

Each installation and the saved identity need both a host check and a passing independent completion check.
The completion check must cite a successful change or a readback of the current ID and revision.
Quote the item ID or at least the first 12 characters of its revision.
A shared or ambiguous phrase cannot identify an entry.
A candidate inspection or an admission alone cannot confirm the change.
The runner stops if the model cannot verify the result, even when the host finds the installed item.
The report connector does not create automatic experience.
The runner adds a known synthetic experience entry before the restart.
The report identifies that entry as a host fixture.
The restarted child must read the full entry with the same ID and procedure.
Child acceptance binds the task handle, turn, identity, and identity revision before grading.
The child and parent must each return the expected result and pass separate completion checks.
The parent must cite the verified child response.
The receipt must match the admitted task, turn, identity, and full response.
A temporary assignment must leave the saved identities unchanged.
Saved-child activity must carry the expected avatar metadata.
Rendered avatar acceptance remains separate.

Targeted mode supports two fixed scenarios:

- `saved-report` prepares packages and an identity through host APIs, then checks one saved child's execution and completion.
- `provider-health` checks one fixed model response and one synthetic choice without tools.
  The runner sends at most two requests.

Targeted setup records `naturalLanguageVerified: false`.
The compatibility flag `--task-evaluation` selects targeted `saved-report`.

## Limits and isolation

The default per-run limit is 80 shared generation and Jev requests, including format corrections.
Use `--max-requests=N` to select an explicit allowance from 1 to 256 shared requests.
The operator must also retain any authorized aggregate limit across attempts.
The transport counts HTTP requests before dispatch.
It refuses redirects and disables SDK request retries.
By default, each generation request specifies a maximum of 2048 output tokens.
Use `--max-output-tokens=N` to select an explicit limit from 1 to 16384 tokens.
The configured model can reduce this limit.
The transport requires one output limit in the final HTTP payload.
It rejects a larger sampling override before dispatch.
The provider can report more tokens than requested, including reasoning.
Do not use the requested limit as a cost estimate.
For a cold-start comparison, keep the model, API, thinking level and limits unchanged.
Keep the same output format for each comparison.
To request strict JSON Schema, set `ODK_PI_JSON_SCHEMA_MODEL` to the full `provider/model` name.
Use this option only if the selected `openai-completions` or `openai-responses` endpoint supports it.
Only completion checks use the schema in the delivery core.
The tool selector always uses the Alma prompt and the native Pi request.
The live report records `calls[].jsonSchema` for those requests.
The host still validates the returned data and each citation.
The default setting uses the provider's native format.
Use a new output directory for each attempt.
Record retries separately, including attempts that fail before the first response.
Tool selection has a 25000-millisecond deadline by default.
Set `ODK_TOOL_ANALYSIS_TIMEOUT_MS` to an integer from 1000 through 180000 for a different provider deadline.
The turn budget increases by the same amount for deadlines above 25000 milliseconds.
The report records the provider deadline in `limits.analysisTimeoutMs`.
Plugin validation uses a 90000-millisecond timeout by default.
The runner validates `ODK_AGENT_PLUGIN_TIMEOUT_MS` and passes it through the private envelope.
Valid values range from 1000 to 180000 milliseconds.
The report records the effective value in `limits.pluginTimeoutMs`.
The resident and proactive checks use the same plugin timeout.
Their reports record it in `pluginTimeoutMs`.
The default run deadline is 15 minutes.
Use `--deadline-ms=N` to select an explicit deadline from 1 to 1800000 milliseconds (30 minutes).
This option does not change request, output, or plugin timeout limits.
Scenarios, validators, and scoring remain unchanged.
Budget exhaustion stops dependent stages without retry.
The limit counts requests; it is not a monetary cost limit.

The runner uses a read-only candidate mount and private temporary state inside Docker.
Only the new evidence directory is writable on the host.
MCP executes the local synthetic report server.
The run creates no production task, deployment, service, order, or capture.

The runner uses the configured custom model.
By default, `provider-health` uses `TYPESAFE_API_KEY` for the Jev choice.
Set `ODK_JEV_PROVIDER=disabled` to check the configured Pi model for generation and judgment.
In this mode, the runner omits the Jev credential and records `health.judgment`.
The SDK supplies missing model defaults without a credential lookup or network refresh.
The report identifies explicitly configured prices with `pricingKnown`.
Default zero prices do not prove free service.
The report retains `actualCharge: not_established`; token counts do not establish actual charges.
Supported model APIs are `openai-responses`, `openai-completions`, and `anthropic-messages`.
It refuses unsupported model configuration instead of selecting another provider.
Credentials enter the container through standard input.
Credentials and provider responses do not enter host logs or evidence.
The report retains request counts, token counts, stage outcomes, scores, and source fingerprints.
Pi reports uncached input, cache reads, and cache writes separately.
The report includes `promptTokens` only when Pi supplies all three counts.
Each generation call records the limit field, its value, and the recognized reasoning effort from the request.
`outputLimitExceededCalls` counts reported output totals above the requested limit.
`truncatedGenerationCalls` counts calls with a length stop.
These counts can differ.
Pi can report zero when the provider omits the reasoning count.
The report calculates `nonReasoningTokens` only if the reasoning count is positive and does not exceed the output count.
This difference can include tool calls and formatting tokens.
`headersMs` measures the time to response headers.
Generation `elapsedMs` includes the stream when Pi returns a result.
`phaseDurationsMs` measures elapsed time for each phase, including setup and cleanup.
Plugin diagnostics retain bounded statuses, receipt-match facts, and counts without generated explanations or receipt text.
Each completion check identifies its generation request by number, starting at one.
The request records whether the host supplied a format correction and whether Pi returned visible text.
Fixed host validation categories identify rejected structure, scope, citations, and lesson text.
Report grading identifies missing, multiple, invalid, or valid result markers without retaining answer text.
Tool diagnostics retain fixed capability identities and failure categories without source, arguments, or error text.
The report counts direct and nested tool results and errors separately for each round.
Only completed calls in the Code Mode result identify nested tools.
The controller compares source fingerprints before and after the run.
A changed source sample prevents a passed result.
Container results remain provisional until the host completes source validation.
Source validation failure preserves a failed result.
Dependency bytes remain outside those source samples.

## Run after authorization

This command makes external model calls and can incur charges.
Use a new private output directory.

```sh
pnpm test:agent:live --live --output=/absolute/new/evidence-directory
```

The command requires Docker and the selected Pi model.
The selected custom model must exist in the current Pi agent configuration.
The evidence directory contains `report.json`.
A failed run preserves partial counts and outcomes.
It does not retry a failed task automatically.

Use `--max-requests=N` and `--deadline-ms=N` to retain the remaining authorization budget after a failed attempt.
Explicit options must satisfy per-attempt limits and the remaining aggregate authorization.
Start each full attempt from the beginning.
Do not combine partial results from failed full attempts.
Include consumed requests and active execution time from all earlier attempts.
An unlimited aggregate authorization does not remove the runner's per-attempt safeguards.

Select a targeted scenario explicitly:

```sh
pnpm test:agent:live --live --mode=targeted --scenario=saved-report --output=/absolute/new/task-evidence
pnpm test:agent:live --live --mode=targeted --scenario=provider-health --max-requests=2 --deadline-ms=30000 --max-output-tokens=16384 --output=/absolute/new/health-evidence
```

The health command permits two requests within 30 seconds.
Its output allowance accommodates reasoning without changing the global defaults.
A health deadline or request limit is a resource failure, not external blockage.
Completed probe metadata remains in the failed report.

Core mode uses the pinned Node.js image and its SQLite FTS5 module.
Use `ODK_AGENT_LIVE_IMAGE` to select a compatible image.
The verifier checks the final generation request against the selected model before dispatch.
A health request cannot include tools.

## Stop after a failure

The runner never retries an SDK request, a complete turn, or a mutation automatically.
It records `stopPolicy`, the failed operation, its provider kind, and a bounded failure category.
A single failure has `externalBlocked: false`.
An unknown error or one rejected response does not prove persistent external blockage.

For each provider and operation, the operator can authorize one fixed health check and one explicit targeted retry.
Retry eligibility requires an explicit temporary condition: HTTP 429, 502, 503, 504, or a recognized temporary transport error.
Do not retry HTTP 451 automatically.
Do not replay a mutation to test availability.
Configuration, permission, authorization, resource, evidence, and quality failures are not external blockage.
A resource failure requires a separately authorized limit or smaller scope; it does not justify a hidden retry.

Record the original failure, health report, explicit retry report, and their hashes in private operation evidence.
Use `external_blocked` only when this bounded sequence establishes a persistent temporary external failure.
Keep provider kinds and operations separate.
A successful Jev probe cannot clear a failed model probe.
A fresh HTTP 200 proves only that probe's availability; it does not rewrite an earlier failure.
Do not restart the full workflow automatically or combine partial runs into a passed result.

Use `--host-relay` when Docker cannot reach a configured HTTP provider that the host can reach.
The container must resolve `host.docker.internal` to the host.
The temporary relay binds only to `127.0.0.1` and requires a random per-run key.
It forwards authenticated POST requests only to the configured provider path.
It preserves the provider authority and strips its private access key before forwarding.
The key remains in memory and enters the container through standard input.
The controller closes relay connections after the attempt.
HTTPS providers use the direct path.

## Interpret evidence

`realModel` and `realJev` identify actual inference.
These flags come from recorded requests, not the requested test mode.
`functionalPassed` refers only to the selected coverage.
`deliveryCorePassed` and `targetedPassed` identify the accepted layer after host source validation.
These fields remain false while host validation is pending or fails.
`offlineFixture: true` identifies the runner's scripted contract test.
The [memory evaluation](MEMORY_EVALUATION.md) records recall and answer quality on public data.

Run the zero-call contract checks with this command.

```sh
node --test tests/agent-live-contract.test.mjs tests/agent-live-provider-bound.test.mjs tests/agent-live-relay.test.mjs tests/agent-live-plugin-evidence.test.mjs
```

## Windows to Mac native Pi handoff

This separate test uses installed Windows tools and one temporary Mac Pi session.
It uses scripted model replies and no microphone.
The [Windows display](../../../runtime/shell/docs/WINDOWS_HOST.md#personal-agent) continues to use the central Personal Agent.

1. Obtain authorization for the two SSH connections and a disposable session.
2. Verify both SSH host keys through a trusted channel.
3. On the Mac, set `ODK_NATIVE_WINDOWS_HOST` to the Windows SSH destination.
4. Set `ODK_NATIVE_MAC_HOST` to the Mac SSH destination in the Windows target file.
5. In the Windows SSH login environment, set `ODK_TASK_TARGETS_FILE` to the absolute path of that private file.
6. Check that the `mac` target uses the selected Pi package's `session-control` executable and the approved project root.
7. On the Mac, run the following command from `integrations/personal-agent`.

```sh
ODK_NATIVE_WINDOWS_ACCEPTANCE=1 node --test tests/native-pi-windows-acceptance.test.mjs
```

The test accepts the native `current_session` endpoint, including targets that omit `endpointKind`.
The Mac uses the sibling `pi-packages/packages/open-deskos` directory by default.
Use `ODK_REAL_NATIVE_PACKAGE_DIR` to select a different package.
If set, `ODK_PI_PACKAGE_DIR` and `PI_ODK_PACKAGE` must agree with that selection.
The project root defaults to `/private/tmp/odk-session-demo`.
Use `ODK_REAL_NATIVE_PROJECT_ROOT` to select another approved root.

The session directory must match the directory that the Mac SSH login uses.
The test checks `ODK_REAL_NATIVE_RUNTIME_DIR`, then an absolute `ODK_SESSION_HOST_SOCKET`, then `$XDG_RUNTIME_DIR/odk/sessions`, then `$HOME/.local/run/odk/sessions`.
The project root and session directory must exist with mode `0700` under the Mac user's ownership.

The preflight checks the running `OdkDesk` and `OdkPersonalAgent` tasks, the display process and `release.json` before session creation.
Each request checks the same release and target configuration.
Record the release ID and the verified source revision separately from the test result.
If the release omits `sourceRevision`, verify the revision against the deployment record.
Do not replay a request with unknown delivery.

For an offline check, run `node --test tests/windows-native-probe.test.mjs`.
The PowerShell check uses simulated tasks and processes.
It requires Windows PowerShell or `pwsh`.

## Linux resident and Mac native Pi handoff

The separate provider test requires authorization for real model requests and a disposable native Pi session.
Use the same `ODK_REAL_NATIVE_PROJECT_ROOT` on both hosts.
The Linux helper checks `residentPid` against the main process of the user's `odk-personal-agent.service`.
It verifies the process owner, working directory and entry point under `$ODK_RUNTIME_ROOT/current`.
The runtime root defaults to `/opt/odk`.
If the process or release changes during these checks, the helper stops before provider startup.
