---
name: odk-widget
description: >-
  Develop Open DeskOS Widgets and Apps for the MyGo desk on Linux, Windows, macOS and Android. Use when a request creates,
  redesigns, styles, refactors, debugs, or verifies a built-in tile/page/app/status plugin or an installable user Widget/App,
  including responsive layout, typography, icons, themes, truthful states, accessibility, density, native input and desktop package interaction.
metadata:
  short-description: Open DeskOS Widget and App design-development workflow
---
# Open DeskOS Widget and App development

Use this skill for interface implementation and verification.
Use separate workflows for commits, worktree recovery, release staging, service operations, and deployment.

## 1. Route the surface

| Surface | Required guide | Implementation |
| --- | --- | --- |
| Shell-owned tile, page, status, or App | `runtime/shell/docs/AI_PLUGIN_GUIDE.md` | Use MyGo views in `runtime/shell/internal/desk/` and `internal/agentui/`. Use `runtime/shell/assets/layout.json` for placement. |
| Installable desktop Widget or App | `runtime/shell/docs/USER_APPLICATIONS.md` | `ODK_WORKSPACE/apps/<id>/manifest.json` and self-contained `index.html` |

Read the selected guide in full before implementation.
Prefer an installable package for standalone user-created features.
Use a built-in plugin when the trusted Shell must own the capability or privileged platform access.
Widgets are display-only.
An App is interactive.
Put controls and multi-step tasks in an App/page.
Use the existing desktop service client or Android host for privileged operations.
Keep provider calls and credentials in their owning services.
Desktop packages use opaque frames with no direct network, Node, filesystem, native host or external asset access.
Closing a frame discards its in-memory state.
Draft files are not installation.
Use the supported installation lifecycle.

## 2. Product and architecture contracts

Read `PRODUCT.md`, `DESIGN.md`, and `runtime/shell/CONTEXT.md` before interface changes.
Their contracts and machine-readable rules override generic design advice.

For plugin extraction, replacement, or compatibility claims, read [plugin replacement](references/plugin-replacement.md) before implementation.
Use its ownership and evidence gates when a source change affects a Widget or App.

- Keep the desk interface calm and precise.
- Render truthful loading, empty, unavailable, unauthorized, stale, malformed, and error states. Never present them as live data.
- Built-in views use the MyGo palette and shared appearance rules.
- Default to System and respect platform preferences. Keep explicit custom theme selections across restarts.
- Installable packages use the documented Appearance Context tokens inside their frames.
- Use color for functional state. Follow the selected theme material, including Liquid Glass, with a readable fallback.
- For theme changes, include controls and composite inputs in the [surface-family contract](references/design.md#surface-family-consistency).
- Do not add unrelated glow, decorative tint, or another visual system.
- Keep primary readings, row values, and actionable states at least 14px in `secondary-strong` or brighter.
- Reserve 12px `secondary` for non-data captions. Keep all supporting text at least 12px.
- Use tabular numerals for changing values. Montserrat display numerals may use `letter-spacing: -0.02em`; Pixel/Zpix resets to `normal`.
- Pixel icons must use upstream [Pixelarticons](https://github.com/halfmage/pixelarticons) artwork. Retain MIT attribution: Copyright (c) 2019 Gerrit Halfmann.
- Do not substitute stroked fallback icons, another pixel set, handmade approximations, or raster icons.
- Preserve direct touch and keyboard use when optional services/peripherals fail.
- Isolate service failures. Preserve the active draft and local controls when the service disconnects.

## 3. Shape behavior with BDD

Write Given/When/Then in the affected `.feature` file.
Define title visibility, accessible names, insets, spans, and independent reading geometry in the existing shared Widget harness.
Define the primary reading, its supporting readings, and the lane the primary reading may fill before choosing display sizes.
Verify their rendered hierarchy across themes, Cell sizes, and replacement paths.
Keep these assertions active in normal and replacement paths.
For a bug, describe the failed visible state and add a failing test through a public interface.
Then implement, pass the test, and refactor.

Cover reachable success, loading, empty, unavailable, unauthorized, stale, malformed, and recoverable error states.
Include long English and CJK text at compact and wide sizes.
Check System in light and dark mode, then Pixel, Instrument, Border Beam and Liquid Glass where available.
Interactive Apps also cover keyboard, touch, reduced motion, and screen-reader feedback.
State the available action and what remains usable when a dependency fails.

## 4. Design-development workflow

Start this workflow after BDD-first scenarios and a failing test.
Read every linked reference in its assigned phase.
Read linked supporting documents when the selected surface exercises that concern.
All local links must resolve.
Project guides override general advice.

### Phase A: Design and implement

Read [design](references/design.md) for information, layout, typography, color, writing, accessibility, icons, and implementation patterns.
For composition changes, reconcile current user constraints before changing shared geometry.
For spacing changes, follow [spacing between groups](references/design.md#spacing-between-groups).
For rotating collections, images, or refresh behavior, use the [source continuity checks](references/verification.md#source-continuity).
Apply [shared-change coverage](references/verification.md#shared-change-coverage) when changing layout budgets, typography, tokens, or shared data.
For assistant interfaces, apply the [generated-content contract](references/design.md#generated-content).
Use existing product contracts and nearby implementations.
For new or changed interface copy, read [copy review](references/unslop.md).
For generated packages, read [shared components](references/generated-components.md).
Record a creation contract before editing: source, availability, identity, App entry, lifecycle, layout, typography, theme, recovery, and evidence.
Resolve title and icon choices per Widget; neither is mandatory.
Keep useful headings at the shared inset and center readings below them.
Omit redundant headings without leaving an empty header or removing the accessible App name.
Preserve accepted spans, page order, and the retained Overview unless the user changes them.
Preserve source meaning and recovery behavior.
For installable packages, follow the selected platform guide.
Keep the package document canvas transparent.
Use the documented `--odk-*` tokens for text, controls, and inner surfaces.

### Phase B: Test difficult states

Read [verification](references/verification.md) for stress states, density, font loading, service fixtures, safety, and evidence limits.
Run deterministic assertions against the final candidate.
For generated interfaces, verify the [actual message paths](references/verification.md#generated-content-evidence).
For shared appearance changes, apply the [interaction coverage gate](references/verification.md#theme-interaction-coverage).
For design review, capture a populated normal preview before using failure-state screenshots as evidence.
Apply the preview consistency and capability checks in the verification reference.

## 5. Verification

Follow [verification](references/verification.md) for the applicable commands and isolation rules.
For built-ins, run `pnpm --dir runtime/shell run geometry`.
Check the affected MyGo captures at the target sizes.
For desktop drafts, follow `runtime/shell/docs/USER_APPLICATIONS.md#check-desk-readability` in the checkout.
Run affected tests before applicable shared gates.
Use the verification tiers to avoid repeated unrelated checks.
Freeze gate inputs through the [verification sequence](references/verification.md#verification-commands) before costly final checks.
Verify the exact candidate on the affected host before claiming device acceptance.
Report unverified device and assistive-technology acceptance.
Do not relax density profiles to pass.

## 6. Post-creation interface review

Run this only after implementation and required verification are complete.
This review does not commit or deploy.
Read [review](references/review.md) for scope, evidence, severity, and report rules.
Classify introduced regressions separately from pre-existing findings.
Return corrections to the behavior/test workflow.
