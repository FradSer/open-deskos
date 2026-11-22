# Widget and App verification

Use [shared changes](#shared-change-coverage), [generated content](#generated-content-evidence), [native capture](#native-capture), and [verification commands](#verification-commands) for task-specific gates.

Read this before verification. Use isolated harnesses for source and renderer checks.
CM5 is the reference host; Windows and macOS share the Shell.
Verify platform-sensitive changes on each affected real host before claiming its acceptance.
Inspect harness behavior before execution.
In isolated harnesses, do not show foreground windows, steal focus, use production credentials, or affect production services.
Report a blocker when isolation is unavailable.
Check existing authorization before deployment, activation, service operations, or live hardware capture.
Reuse authorization within its stated scope; this skill grants none.
An authorized device capture uses the active interactive session and preserves user input.
A Windows SSH process in Session 0 does not prove interactive Session 1 rendering.

## Evidence and difficult states

Test the final candidate through its actual composition.
For plugin replacement claims, also apply [plugin replacement](plugin-replacement.md).
Separate source checks, DOM assertions, rendered geometry, operational health, and user acceptance.
A successful component or process does not establish the user's completed task.
A fixture pass does not prove live-source recovery or physical input.
Capture device evidence on the affected host; transfer it to the task evidence directory.
Record the candidate identity, active release, source authority, and measurement time.
A running service does not establish fresh data or correct model output.
When surfaces disagree, compare entity, scope, source revision, measurement time, units, and formatting.
Test delayed and reversed refresh completions before changing polling intervals.
Label fixture images as examples.
Screenshots support explanation; they do not replace runtime assertions.

## Spacing verification

Capture the previous and final layouts with the same readings, theme, viewport, and interaction state.
After fonts load, measure the rendered gaps between the affected elements and groups.
For example, measure the gap before supporting rows or between a search field and the table header.
Check the measurements against the layout goal for that surface.
At reference sizes, check that all required readings and controls fit.
At compact sizes, check the reflow, text containment, and access to controls.
Include a long reading or label and an unavailable state when the change affects them.
Check the relevant keyboard actions again when control spacing changes.
For generated packages, measure the assembled revision. Record that revision with the captures and checks.

## Source continuity

For repeated collection items, inspect the source collection, retained sample, selection weights, and repeat cycle separately.
Test uneven item counts across many entities; a larger cache alone does not prove varied selection.
Compare synchronization time with display time before claiming fresh data.
Check active credential availability without printing credentials.
Distinguish retained offline content from successful provider synchronization.

For required images, assert decoding through live and retained-cache paths under the actual content policy.
Sample distinct image types and metadata paths, including imported items when supported.
Compare painted pixels when a theme must alter media; a filter declaration alone does not prove its effect.
Preserve the original aspect ratio and source identity.

For refresh defects, measure content and frame bounds while a delayed response is pending and after it settles.
Keep readable content during loading; preserve focus and page position when the response is unchanged.
Check automatic refresh while long content is being read.
Distinguish intentional new content from incidental layout movement.

## Shared-change coverage

Map consumers of changed layout budgets, typography, tokens, or data owners before choosing checks.
Assert how much space each affected region gains or loses.
Measure affected Cells, density, containment, and touch targets across target sizes.
Include normal and replacement paths that inherit the changed contract.

## Normal design previews

Use populated, representative readings for normal design review.
Keep success previews separate from failure, stress, and recovery captures.
Do not change shared failure fixtures to make a preview look complete.
Check that every visible data surface has its expected values, units, and labels.
Derive summary facts and component readings from one consistent fixture snapshot.
Populate conversation previews with representative messages, not a transcript of test actions.
Assert decoded images, visible readings, font readiness, and cross-surface consistency before capture.
Capture each supported theme and the applicable reference and compact dimensions.
Assert actual heading visibility, accessible names, header insets, reading containment, and retained layout spans.
Assert the primary reading's visual priority against supporting readings after fonts and theme styles settle.
Use component-specific comparisons of text size, weight, and occupied space; presence and containment alone cannot establish hierarchy.
Assert the primary reading's share of the lane it may fill; a ratio to captions passes while the numeral under-fills its own container.
Hold one value's lane share across Cell sizes, so no responsive or theme rule shrinks the primary reading.
Include compact Cells, long values, and each inherited theme in the affected surface harness.
Apply the same hierarchy contract to independent replacement surfaces.
When a component needs a deliberate type-role exception, reconcile its feature contract with the shared contract before changing the gate.
Test the absence of removed headings as well as the presence of useful ones.
Enforce heading decisions in shared harnesses across themes and compact Cells, including independent surfaces that share the visual contract.
Do not substitute fixture values for real readings when presenting device screenshots.

When a component lacks a data channel, identify any preview-only display as simulated.
Record the missing product capability separately; a populated preview does not implement it.
Scope fixture controls to the preview and verify their removal after capture.
Never fill missing production data with preview values.

For Shell Home success previews, use [the isolated harness](../../../../runtime/shell/tests/home-preview.cjs).
Its synthetic Camera frame needs no hardware capture or external image provider.
Use the failure harness separately for unavailable states and interaction recovery.

## Generated content evidence

Verify each affected production path with the same relevant facts and generation settings.
A curated proposal preview cannot prove ordinary chat, retained history, or failure recovery.
Record the route, model settings, sanitized outcome, validated tree, persisted message identity, and receiving renderer.
Distinguish model output, projection, fallback, persistence, relay, and final rendering.
Compare the same payload at its owner and display host when delivery crosses hosts.
Select cases for the task: short replies, long documents, code, comparisons, or unavailable facts.
Reuse authorized model and run limits.
Record generation failures and fallback reasons without private input or credentials.
Check expiry, retry, and duplicate delivery for generated actions.
Label synthetic facts and historical presentations.
Preserve user history unless the task authorizes its regeneration.

## Native capture

DOM readiness and a paint event do not prove that a native image contains the current frame.
Use `tests/helpers/native-page-capture.js` for the shared Electron capture handshake.
Inspect the actual frame in the acknowledged image that the helper returns.
Reuse that image for pixel checks and saved captures.
Do not add another image readback after a valid capture.
Record requested and settled DOM, grid, native content, and image dimensions with their scale.
Keep native fonts, zoom, and gutters in the evidence.
Resolve viewport emulation and window-manager clamping before attributing dimension failures to theme loading.
Name captures by scenario, theme, width, height, and state; record candidate identity in their manifest.
When hosts disagree, inspect selected fonts and glyph metrics before changing geometry or acceptance limits.
Do not repair capture failures with blind sleeps, repeated full runs, relaxed assertions, or GPU bypasses.
Use isolated scenarios to diagnose batch capture failures under the same native graphics settings.
Keep that evidence separate from live theme-switching acceptance.

## Theme interaction coverage

Inventory visible Shell controls and identify each control's frame owner before checking a shared theme.
Include resident panels, built-in Apps, dialogs, and controls that appear after interaction.
Compare rendered edges, fills, reflections, and focus markers against each role's accepted material.
Adjacent controls can have different fill and transparency requirements.
Check default, hover, pressed, selected, disabled, busy, recording, and invalid states where applicable.
Verify pointer, keyboard, touch, and source recovery after the appearance change.
Check reduced transparency, increased contrast, and forced colors separately.
Keep integrated fields and transparent hit targets under their existing container frame.
Wire reusable assertions into the existing shared harness, rather than a screenshot-only path.
Shared stylesheets or token names do not establish rendered parity.
When equal Widget/App typography is required, compare actual font sizes with identical content, including expanded and compact continuations.

## Difficult states

Use deterministic success, unavailable, malformed, slow, unauthorized, empty, corrupt-cache, and stale-cache fixtures for external data.
Include long English/CJK, extreme values, missing units, and partial readings.
Check Instrument, Pixel, Border Beam, and Liquid Glass themes where inherited.
Exercise keyboard, touch, reduced motion, and screen-reader feedback for interactive Apps.
Check focus, wrapping, overflow, actual text sizes, and reachable recovery controls.
Remove temporary stress routes.
Update every affected verification layer when displayed information changes.

## Density

`tests/helpers/widget-density.js` measures text, SVG outlines, and meters.
The standard resolutions are `1920x1280`, `1920x1080`, `960x640`, `480x854`, and `320x480`.

| Measurement | Meaning | Standard limit |
| --- | --- | --- |
| `fill` | Visible element envelope / inner frame | 54–70%; target 62% |
| `occupied` | Geometric union of element boxes / inner frame | ≥20% |
| `emptyBand` | Largest vertical empty band / frame height | ≤28% |

Read current profiles in `tests/widget-density.cjs`; do not copy old numeric examples.
A nonstandard profile must name its justification.
A measurement limitation covers content that the collector cannot see, such as canvas-painted figures.
Only that class may set `maxEmptyBand` above 0.45.
A single-reading instrument has one numeral and at most one detail line.
Two or more text rows cannot claim sparse-by-design status.
Multi-row text keeps `minOccupied >= 0.12` and `maxEmptyBand <= 0.45`.
Only documented thin-cell telemetry may use a lower occupied floor.
A few short rows in an empty card do not qualify.
Restructure content when these constraints fail.
Do not widen tolerance or lower a floor to fit the measured output.
Do not enlarge supporting readings to satisfy density when that change displaces the primary answer.
Change acceptance criteria only for a changed requirement or justified product constraint.

Wait for Montserrat, Noto Sans SC, and Zpix fonts before measurement.
Allow two animation frames and the harness settle period after theme changes.
Mock each invoked preload/IPC endpoint in the isolated density harness.
Missing mocks must not turn intended live fixtures into unconfigured placeholders.
Verify remote-asset bounds, CSP, and actual Electron loading.

## Fixture controls and execution scheduling

Identify every fixture control that changes time, motion, fonts, provider responses, or process scheduling.
For rendered comparisons, record viewport, device scale, page zoom, and font readiness before each measurement.
Apply startup controls before the runtime consumes them; confirm the resulting document state.
Verify each control through observable state before using its measurements.
Successful injection does not establish that the document policy permits the control or that the intended element receives it.
Keep fixture controls scoped to their comparison and remove them afterward.
Verify removal before subsequent assertions in the same document.
Use separate checks for product behavior suppressed during a static comparison.
Do not weaken production policy, motion behavior, or measurement tolerances to repair a fixture.

Before costly suites, classify affected-check failures against the accepted baseline and current feature contract.
Separate implementation regressions, obsolete expectations, and harness failures.
Update obsolete assertions only when an authoritative requirement confirms the replacement.
Preserve unrelated failures; run remaining independent checks without treating them as a complete-gate pass.

For coordinated processes, define each readiness checkpoint and the work required before it can occur.
Bound checkpoint waits and observe child termination while waiting.
Preserve the initiating failure and available child diagnostics before cleanup.
Stop dependent mutations and assertions after a required phase fails.
Continue independent scenarios only with their own isolated state.
A checkpoint timeout establishes an incomplete phase; it does not identify a product defect or justify increasing the timeout.

Investigate intermittent failures through their reported errors and execution conditions.
Retain the failing boundary's actual verdict before fixture cleanup or a generic assertion hides it.
Distinguish completed assertions, verified resource release, and actual process closure.
None of these observations substitutes for the others.
A sequential pass alone does not identify the cause of a concurrent failure.
A controlled experiment can establish a possible cause without proving an earlier unobserved failure's cause.
Keep that distinction explicit when historical rendering inputs were not recorded.
When changing test scheduling, retain explicit concurrency scenarios for the affected runtime contracts.
Run the resulting standard command before reporting its gate as passed.
Report scheduling changes and their verification cost separately from product changes.

Read failures across the complete command output before summarizing progress or final results.
Recent output alone cannot establish that earlier checks passed.
Record the final exit status, pass count, failure count, skips, and candidate identity.
Keep a failed shared gate unresolved after a focused rerun passes.
Use the rerun to narrow the investigation; clear the gate only with a successful complete rerun on the applicable candidate.

## Verification commands

Run from `runtime/shell`.
Start with affected tests, then applicable shared gates.
List applicable gates and their inputs before costly checks.
Run affected and shared renderer checks before freezing a release candidate.
Freeze all scoped source, fixtures, and tests before the final content-bound suite.
Check that receipt digests cover every input the gate reads.
Record uncovered inputs in the candidate manifest.
Invalidate prior receipts when any input changes, including test-only edits.
Await transfers and mutations before dependent checks.

| Tier | Required evidence |
| --- | --- |
| Focused repair | Reproduce the defect; run affected deterministic tests and a representative renderer check |
| Shared interface delivery | Run applicable composition, theme, density, navigation, build, and release checks once on the final candidate |
| Device acceptance | Check the activated candidate and relevant real services or input on the affected host |

Do not repeat unrelated full suites for every spacing edit.
Keep physical input, microphone, live-model behavior, and learning experiments separate when they exercise different boundaries.
After an external failure, check health and use bounded retries; record a persistent blocker instead of restarting unrelated steps.

| Built-in | Installable package |
| --- | --- |
| `node --test tests/<focused>.test.js` | `node --test tests/user-app*.test.js` |
| `node --test tests/pixel-icons.test.js` | `pnpm exec electron tests/user-app-lifecycle.cjs` |
| `pnpm styles` | Package-specific behavior and sandbox checks |
| `pnpm exec electron tests/widget-app-styles.cjs` | `pnpm test` |
| `pnpm exec electron tests/widget-density.cjs` | `bash tests/smoke.sh` |
| `bash tests/smoke.sh` | |

Use `pnpm e2e` for applicable shared composition, navigation, interaction, or theme delivery.
For Widget composition, also use `tests/home-preview.cjs --widget-grid` and the affected surface harness.
Keep complete-gate failures open until the complete applicable command passes.
Report passed commands, candidate identity, test scope, and unverified device/assistive-technology checks.
Provide the authorized deployment workflow with the exact candidate manifest and all affected runtime components.
Require readback of active roots and source digests from every requested host.
Require the last accepted rollback to survive candidate revisions under the authorized backup policy.
Record backup location, retention count, and accepted rollback identity in the handoff result.
Match completion claims to service checks, live delivery, and actual desktop evidence from the same candidate.
