# Open DeskOS Shell

Linux, Windows x64 and macOS run the same Electron Display Shell in `runtime/shell/`. Orange Pi CM5 (RK3588S, Linux arm64) is the reference host. Its default HDMI content size is 1920×1280. The platform layer owns host differences.

Use [root PRODUCT](../../PRODUCT.md) for product scope, [CONTEXT](CONTEXT.md) for terms, and [ARCHITECTURE](docs/ARCHITECTURE.md) for decisions. [WINDOWS_HOST](docs/WINDOWS_HOST.md) owns Windows operations. The systemd, GPU and release commands below are CM5/Linux operations.

The internal package ID is `@odk/shell`. Deployment must transfer required profile state before activation. The Apple P4 USB companion remains separate research. S3 Remote, P4 camera/microphone and C6 hardware gates never block base installation or direct input.

## Development

```sh
cd runtime/shell
pnpm install
pnpm styles
./run.sh
ODK_SHELL_KIOSK=1 ./run.sh --kiosk
bash tests/smoke.sh
pnpm test
pnpm test:fast
pnpm test:acceptance
pnpm test:matrix
pnpm run e2e
pnpm exec electron tests/widget-app-styles.cjs
pnpm exec electron tests/widget-density.cjs
pnpm exec electron tests/page-indicator.cjs
pnpm exec electron tests/pixel-font.cjs
pnpm exec electron tests/pi-sessions-states.cjs
pnpm exec electron tests/capture-sheet.cjs
```

Use `pnpm test:fast` for local checks. It runs Node contract files that do not start a graphical Electron process. It uses eight workers on most hosts. The CM5 reference host uses four workers so kiosk services keep room. Set `ODK_TEST_FAST_CONCURRENCY` to override that number. Use `pnpm test:acceptance` for Electron fixture checks. It keeps two workers to protect the CM5 Mali GPU. `pnpm test` and `pnpm preflight` still run every test file.

Use `pnpm test:matrix` for the full rendering matrix. Revision acceptance runs one representative combination in each Electron process by default. The full-matrix gate restores every Cell, theme, size, and reading state. It also compares complete consumer sets across all four revisions. The nightly workflow and a manual dispatch run this gate. CM5 device acceptance keeps a manual `pnpm test:matrix` run. The nightly workflow does not run on the device.

Linux/macOS use `./run.sh`; Windows uses `run.ps1`. Use `node tests/smoke.mjs` for the shared smoke checks. `tests/smoke.sh` is the CM5 wrapper. Live startup reads configured services and user state; it is not an isolated fixture test.

The Pi state capture harness asserts fixture DOM states before writing screenshots and `manifest.json`. Screenshots support review; DOM assertions decide the result. It defaults to this checkout. To inspect an installed release:

```sh
ODK_SHELL_ROOT=/opt/odk/current ODK_CAPTURE_DIR=/tmp/states \
  electron tests/pi-sessions-states.cjs
ODK_SHEET_DIR=/tmp/states ODK_SHEET_OUT=/tmp/states/sheet.png \
  electron tests/capture-sheet.cjs
```

## Themes and geometry

Pixel uses the unchanged local Zpix v3.2.0 WOFF2 for Latin/CJK text without synthetic bold. Personal/education terms differ from commercial terms. Keep the original [Zpix notice](src/renderer/fonts/ZPIX-NOTICE.md) and obtain the author's commercial license when required.

Border Beam uses local CSS inspired by [Libraries.dev](https://github.com/Jakubantalik/Libraries.dev/tree/main/packages/border-beam). No React dependency is added. New installs default to Pixel. Development can select `odkTheme.set('border-beam')` or `odkTheme.set('instrument')`; the selection persists. Reduced motion stops border movement; hidden windows pause it. Run `pnpm exec electron tests/border-beam-theme.cjs`. CM5 drawing performance requires device evidence.

All themes retain page, focus and hit areas. State Bar paging uses dots/bars. Pi and page capsules are 44px high. Run `pnpm geometry` after Widget composition, placement or type changes. Widgets adapt to Cells and preserve type floors. Apps can scroll; glanceable Widgets cannot.

Run `pnpm exec electron tests/home-preview.cjs --widget-grid` to check every registered Widget in shared three-by-three grids. The harness preserves each declared card span and the first Home Overview row. Geometry and E2E include this check. Its report and captures use an isolated temporary directory.

Density checks run in E2E. To collect focused measurements:

```sh
pnpm exec electron tests/widget-density.cjs --state=live --sizes=1920x1280,480x854
pnpm exec electron tests/widget-density.cjs --date=2026-12-31T23:59:00
pnpm exec electron tests/widget-density.cjs --report-only --output=/tmp/widget-density.json --capture-dir=/tmp/widget-density
pnpm exec electron tests/hydra-style.cjs --density-report-only
```

The content-box target is 62%, with an eight-percentage-point tolerance. Union occupancy must reach 20%; the largest full-width vertical gap is at most 28%. Measure tight text/SVG/meter boxes, not empty containers or backgrounds. Do not count overlaps twice. These are visual boxes, not glyph-pixel coverage.

A fixed clock makes runs repeatable. `--date` changes it; `--capture-dir` saves Home and individual Widget images. A violation returns nonzero. `--report-only` collects the failure and still reports `ok:false`; it never establishes acceptance.

Hydra comparison mode reports composition and density separately. `--density-report-only` does not establish density acceptance.

Wayland startup adds `--ozone-platform-hint=auto`; root startup adds `--no-sandbox`.

## Data, control and voice

[Open DeskOS Link](docs/ODK_LINK.md) owns reporting and separately authenticated Hosted Pi control. A Console disconnect does not end its Hosted Pi. Monitoring does not grant control; accepted delivery does not prove completion. The [optional SSH source](docs/ODK_LINK.md#optional-mac-ssh-source) uses a pull scan. A failed selected source does not become local data or idle state.

[Installed packages](docs/USER_APPLICATIONS.md) own draft format, verification, placement and revision lifecycle. Drafts use writable `ODK_WORKSPACE`; the active release stays immutable. Writing a file does not install it.

[Personal Agent](../../integrations/personal-agent/README.md) owns coordination. CM5 owns Personal Agent inference, transcription, memory, and Overview. Windows runs only the display client and microphone relay through a dedicated SSH alias. It has no local model fallback. See [Windows setup](docs/WINDOWS_HOST.md#personal-agent). [Deployment](docs/PERSONAL_AGENT_DEPLOYMENT.md) owns host setup. [Voice feedback](docs/VOICE_FEEDBACK.md) owns recording, restore and streaming behavior. Live microphone, provider and model checks need separate authorization and evidence.

## CLIProxyAPI on Linux

Configure the CM5 user session:

```sh
export ODK_CLIPROXY_URL=https://cliproxy.internal.example
export ODK_CLIPROXY_MANAGEMENT_KEY_FILE=/etc/odk/cliproxy-management.key
```

The Shell reads quotas from CLIProxyAPI's existing authentication files. It does not copy OAuth tokens or read macOS Keychain. Prefer a management key file with mode `0600`. `ODK_CLIPROXY_MANAGEMENT_KEY` remains a temporary environment form. Keep keys and authentication files out of Git and logs.

Remote management requires HTTPS. Plain HTTP is allowed only for `127.0.0.1`, `::1` or `localhost`. Requests and provider token replacement stay in main/CLIProxyAPI. The renderer receives only sanitized account, plan, quota and reset fields; CSP denies remote connections and preload never exposes tokens. A failed provider leaves its card unavailable without stopping other accounts.

## Peripherals

The [C6 Gateway contract](docs/C6-GATEWAY.md) defines pluggable ESP32 devices, NanoC6 USB/ESP-NOW, and development from firmware through host adapters to Widgets/Apps.
It separates accepted design, implementation, and device evidence.
The current Devices host extension requires no new firmware for the C6 USB gateway or S3 Remote.

The [P4 runbook](../../peripherals/esp32-p4-camera/README.md) owns wiring, build and firmware gates. P4 exposes standard UVC MJPEG and UAC audio. It performs no face recognition, expression analysis or biometric storage. Camera/microphone acceptance stays separate from base Shell installation.

For a native MIPI DSI extension, verify the exact carrier, panel and kernel together. HDMI plus third-party MIPI is not yet accepted as two independent displays.

- Confirm controller, lane mapping, FPC contact direction, power rails/sequences, reset and touch support. Never guess negative-voltage requirements.
- Require a Linux DRM panel driver and a matching device-tree configuration. A similar controller name is not a compatible driver.
- Verify independent HDMI/MIPI outputs with `modetest -c` or `xrandr` on the target kernel, DTB and desktop. Host tests cannot accept the wiring or panel.
- The recorded [BOE Linux driver source](https://codebrowser.dev/linux/linux/drivers/gpu/drm/panel/panel-boe-bf060y8m-aj0.c.html) is a driver reference, not a purchase recommendation or CM5 integration proof. Use the exact CM5 carrier manual for connector/pin-mux authority.

## Approved CM5 deployment

Use [release control planning](docs/RELEASE_CONTROL.md) before a future authorized publication.
The unified planner and legacy `--dry-run` options only report decisions.
They do not reserve capacity or authorize deployment. Legacy execution has not migrated to mandatory admission.

Run from the repository root after deployment authorization:

```sh
# From the development checkout: verify the host suite, stage, activate, then verify on CM5.
cd runtime/shell && node scripts/release-host-preflight.js --run
bash runtime/shell/scripts/cm5-stage-release.sh

# Optional, only after the camera hardware acceptance gate:
# bash runtime/shell/scripts/p4-camera-acceptance.sh

ssh cm5 'cd /opt/odk/current && bash scripts/cm5-acceptance.sh'
```

The graphical autostart imports display variables and starts `odk-shell.service`. The service resolves the active release and restarts after exit. Its log is `~/.local/state/odk-shell/launcher.log`.

Composition validation requires `schemaVersion:1`. Extra declared fields such as tile `minCell` are valid; a missing schema version fails. `tests/runtime-release.test.js` covers both cases.

## Controlled runtime update

The installer builds a versioned release and creates `/opt/odk/current`. A candidate needs valid `release.json`: schema version 1 and an ID matching its directory. The staging host must hold a passing test receipt for the candidate's content digest (`node scripts/release-host-preflight.js --run`); staging refuses without it. The device then checks dependency integrity and the style build, and the activation smoke must pass before the transaction is accepted. Failed post-activation kiosk/smoke restores the previous release.

Run the standalone updater from the runtime directory only for an approved activation:

```sh
sudo ODK_RUNTIME_ROOT=/opt/odk \
ODK_CANDIDATE_RELEASE=/opt/odk/releases/<release-id> \
ODK_KIOSK_USER=<kiosk-user> \
ODK_KIOSK_UID=$(id -u <kiosk-user>) \
ODK_KIOSK_HOME=/home/<kiosk-user> \
node scripts/update-runtime.js
```

Only one transaction can update pointers. State, rollback selection and per-user migration markers live under `/opt/odk/state/`. Runtime rollback excludes system packages, kernel, host desktop and experiment services.

Successful activation returns `pruned: []` and a read-only `plannedGc` report. It does not delete historical releases.
Unknown process, service, or recovery observations block reclamation candidates.

### SSD deployment backups

`scripts/deployment-backup.js` retains one encrypted deployment archive per configured host.
It verifies an extracted copy before it selects the new archive and removes the previous archive.
Creation or verification failure preserves the selected archive.
The archive includes file modes and symbolic links, including Windows junctions.
Small files use bounded parallel reads to reduce dependency verification time.
Keys stay in private host storage outside the backup directory.

On CM5, save this configuration as `/opt/odk/state/deployment-backup/config.json` with mode `0600`:

```json
{
  "schemaVersion": 1,
  "storageRoot": "/mnt/ssd",
  "backupRoot": "/mnt/ssd/odk-deployment-backup",
  "keyFile": "/opt/odk/state/deployment-backup/key",
  "sources": ["/opt/odk/current", "/home/orangepi/.config/odk"]
}
```

When this configuration exists, the updater requires a verified backup before it changes release pointers.
An unavailable SSD stops activation.
The Linux check requires the selected mount and rejects rotational disks and MMC devices.
The Windows check currently requires a writable NVMe volume.
The script never selects another volume automatically.

```sh
node scripts/deployment-backup.js create --config /opt/odk/state/deployment-backup/config.json
node scripts/deployment-backup.js verify --config /opt/odk/state/deployment-backup/config.json
node scripts/deployment-backup.js restore --config /opt/odk/state/deployment-backup/config.json /tmp/odk-restore
```

Restore requires a new destination directory.
It does not activate a release or replace live configuration.
Windows junctions retain their recorded target paths.
Restore the release to its recorded runtime directory before activation.
Keep the private key available for recovery.
A remaining `operation.lock` blocks concurrent or interrupted work.

For an authorized migration, `prune-legacy --config <file> <directory>` removes old entries from a `deployment-backups` directory.
It requires a valid SSD archive and refuses live process, task, service, or manual pin references.
This operation does not reclaim runtime releases, system images, firmware backups, or user data.
The reference-aware release planner continues to own historical release protection.

See [Windows operations](docs/WINDOWS_HOST.md#deployment-backups) for the Windows backup entry point.

`cm5-acceptance.sh` reports active/rollback releases, migrations, base Shell, peripheral services and hardware separately. A host/no-display report is diagnostic evidence, not physical CM5 acceptance.

Remote Bridge uses `$XDG_RUNTIME_DIR/odk-remote/bridge.sock`. Production does not support a socket override. Tests can use `ODK_SHELL_TEST_MODE=1` with an absolute `ODK_REMOTE_BRIDGE_SOCKET`.

## Tests without a display

```sh
xvfb-run -a --server-args="-screen 0 1920x1280x24" bash tests/smoke.sh
ELECTRON_DISABLE_SANDBOX=1 xvfb-run -a --server-args="-screen 0 1920x1280x24" \
  ./node_modules/.bin/electron tests/e2e.js
```

Host fixture checks do not establish physical touch, S3 Remote input, screen-reader announcements, GPU performance, live microphone or provider accuracy. Aggregate E2E acceptance requires every required subprocess to pass; scoped success never replaces a failed aggregate.

[ADR-0016](docs/ARCHITECTURE.md#adr-0016) records the Mali pair, BGRA channel patch, and software presentation path.
Run `sudo scripts/cm5-gpu-userspace.sh install` to build the matching glamor module and install Mali userspace.
Restart the graphical session after installation or removal.
Run `sudo scripts/cm5-gpu-userspace.sh verify` after the restart.
The source pins must match the installed Xorg package.
Update the source pins after an Xorg update.
Rebuild the module.
Check EGL, Xorg glamor, test colors, and the physical display separately.
Mesa GLX alone does not prove GPU acceptance.
