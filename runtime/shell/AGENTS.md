# Shell agent rules

## Structure

- `cmd/odk-shell/` owns MyGo startup, native windows, Panel bounds, smoke checks and document mounts.
- `internal/desk/` owns desk composition, appearance, Apps, input and Cell measurements.
  `assets/layout.json` defines placement.
  Keep each Widget within its declared span.
- `internal/agentui/` renders the Personal Agent.
  Use the same text, status, option and action controls for all generated content.
  Keep business decisions in the resident service.
- `internal/service/` connects desktop views to `src/service.js` over private process pipes.
  `src/platform/` owns host paths, endpoints, Pi executable rules and process sources.
  Keep the other behavior shared across CM5, Windows x64 and macOS.
- `internal/mobile/` uses the Android host through Open DeskOS Link.
  Follow @docs/ANDROID_HOST.md for Android builds and checks.
- `internal/packages/` owns untrusted HTML documents and verification.
  Keep the document session temporary.
  Keep host bindings out of the document.
  Check each grant against the active revision.
- `native/odk-process/` is an optional Windows process reader.
  The Shell must start if the reader fails to load.
- `scripts/start-kiosk.sh`, `scripts/cm5-install.sh` and `scripts/cm5-acceptance.sh` own CM5 launch, deployment and device acceptance.

Read @docs/AI_PLUGIN_GUIDE.md for built-in contracts.
Read @docs/USER_APPLICATIONS.md before you change installed packages.
Use @../../.agents/skills/odk-widget/SKILL.md and its applicable references for Widget and App changes.

## Interface

Use @../../DESIGN.md and the host preferences from MyGo.
Keep changes to the optional themes separate from the System appearance.
Use @docs/ARCHITECTURE.md#adr-0028 for Cell rules.
Keep the primary reading and its unit together.
Show missing or stale data explicitly.
Scroll the page when the Widgets need more space.
Keep keyboard and touch available without a Remote or camera.

## Verification

Define scenarios in `tests/features/` before you change behavior.
Use `gofmt` for Go and two spaces for JavaScript.
Run the applicable checks in this directory.

```sh
node --test tests/<affected>.test.js
go test ./...
pnpm test:fast
pnpm geometry
pnpm run preview:home
pnpm smoke
pnpm test:acceptance
pnpm test
pnpm run build:native
```

Check changed layout, type and input at compact and desktop sizes.
Use the interactive host session for the window and document checks.
Use @README.md for Linux tests with a virtual display.
Declare Windows test exceptions in `tests/not-ported.js`.
Use temporary directories for isolated state.
Do not put test data in a live user profile.

## Operation

Read @README.md for controlled releases.
Keep the active release immutable.
Write drafts to `ODK_WORKSPACE`.
Verify each generated package before installation.
Live `./run.sh` reads configured services and user state.
A candidate needs `release.json`, a host receipt from `node scripts/release-host-preflight.js --run` and activation smoke.
Use `scripts/cm5-stage-release.sh` and `scripts/cm5-acceptance.sh` for authorized CM5 work.
Report physical presentation, touch and graphical startup separately from host checks.

Read @docs/WINDOWS_HOST.md before Windows SSH, transfer, deployment, GUI tasks or capture.
Follow the Session 0, hash verification and private state rules.
Report Windows acceptance separately.
