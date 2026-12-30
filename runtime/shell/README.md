# Open DeskOS Shell

Linux, Windows x64 and macOS run the same Display Shell from `runtime/shell/`.
[MyGo Native UI](https://mygo.run/docs/ui) draws the desk.
The Shell runs `src/service.js` as a local Node process for data and hardware services.
Orange Pi CM5 is the reference Linux arm64 host.
Its HDMI content size is 1920×1280.

[Product](../../PRODUCT.md) defines scope.
[Shell terms](CONTEXT.md) and [Architecture](docs/ARCHITECTURE.md) define the contracts.
[Windows operations](docs/WINDOWS_HOST.md) covers Windows.
The CM5 procedures below apply to Linux.

The package ID is `@odk/shell`.
Transfer the required profile state before activation.
S3 Remote, P4 camera, P4 microphone and C6 acceptance are independent of base installation and direct input.
The Apple P4 USB companion remains a research project.

## Development

Use the Go version in [go.mod](go.mod) or later.
Use Node and the pnpm version in [package.json](package.json).
Run these commands from the repository root on macOS or Linux.

```sh
pnpm --dir integrations/personal-agent install --frozen-lockfile
cd runtime/shell
pnpm install --frozen-lockfile
pnpm run build
./run.sh --version
./run.sh --smoke
./run.sh
```

The launchers use `bin/odk-shell` or `bin\odk-shell.exe` from the same installation.
Rebuild the executable after a Go or embedded asset change.
Live startup reads device settings and starts configured services.
Smoke and version checks skip `.env.local`.
Use `./run.sh --kiosk` for a Panel.

Run these checks in `runtime/shell`.

```sh
go test -mod=readonly ./...
pnpm test:fast
pnpm test:acceptance
pnpm smoke
pnpm geometry
pnpm run preview:home
```

`pnpm test` runs the fast and acceptance checks.
Acceptance opens a native window and exercises a mounted HTML package.
`pnpm run preview:home` saves synthetic examples in `dist/previews/`.
Append a directory path to select another output location.
See [Android](docs/ANDROID_HOST.md) for the shared mobile build.

Linux requires GTK 4.14 or later.
WebKitGTK 6.0 supplies the system web view for HTML packages.
The Display Shell cannot use GTK 4.8.
Check the version on the target before deployment.

## Themes and geometry

The default appearance follows the host.
Select **Appearance** in the desk toolbar to change the theme.
The Shell saves the selection in `appearance.json` under the user state directory.
Linux and macOS use `$XDG_STATE_HOME/odk` or `~/.local/state/odk`.
Windows uses `%LOCALAPPDATA%\odk`.

Set `ODK_THEME` for a session override.
The values are `system`, `pixel`, `instrument`, `border-beam` and `liquid-glass`.

```sh
ODK_THEME=pixel ./run.sh
ODK_SHELL_WIDTH=1280 ODK_SHELL_HEIGHT=776 ./run.sh
```

Pixel uses Zpix for Latin and CJK text.
Keep the [Zpix notice](assets/fonts/ZPIX-NOTICE.md), [open font license](assets/fonts/OFL-LICENSE.txt) and [native code licenses](assets/GO-LICENSES.txt).
Obtain the required commercial license for commercial use.

Each Widget adapts to its Cell.
Check the geometry after changes to composition, placement or type.
Check motion and input on each target host.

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

Remote management requires HTTPS. Plain HTTP is allowed only for `127.0.0.1`, `::1` or `localhost`. The Node service and CLIProxyAPI handle requests and provider tokens. The Display Shell receives only sanitized account, plan, quota and reset fields. A failed provider leaves its card unavailable without stopping other accounts.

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

Staging uses `rsync` on both hosts before the installer can run.
Check Node and Corepack on the kiosk.
Check GTK 4.14 or later and WebKitGTK 6.0 before activation.
On Debian 12, use the [separate CM5 graphics runtime](#separate-cm5-graphics-runtime).

The staging script installs the release and can activate services.
Get operator approval for deployment, service installation and activation.
Run these commands from the repository root on the development host.

```sh
node runtime/shell/scripts/release-host-preflight.js --run
bash runtime/shell/scripts/cm5-stage-release.sh
```

After activation, open a terminal in the CM5 desktop session as the kiosk user.
The acceptance script checks the services, processes and display of that user.

```sh
cd /opt/odk/current
bash scripts/cm5-acceptance.sh
```

Get separate authorization for the P4 camera check in `runtime/shell/scripts/p4-camera-acceptance.sh`.

The graphical session starts `odk-shell.service` with the display variables.
The service resolves the active release and restarts the Shell after exit.
The launcher writes `~/.local/state/odk-shell/launcher.log`.

### Separate CM5 graphics runtime

Get operator approval before you build, select or restore a graphics runtime.
Get separate approval for Shell deployment or activation.
The [builder](scripts/cm5-build-graphics.sh) creates a new directory under `/opt/odk/graphics`.
It keeps the host packages, kernel, drivers, services and current selection.
The Display Shell uses Debian 13 libraries in a private mount namespace.
The builder checks the host Mali driver against the pinned digest.
For a matching driver, it adds a Vulkan manifest under the private `usr/share/vulkan/icd.d` directory.
The manifest uses the read-only host library. The runtime supplies `libxcb-dri2-0`.
Without a matching driver, the builder omits the Mali manifest.
The local Node service uses the host libraries and tools.
The Shell uses the host GIO tool to open approved HTTPS links in the desktop browser.

Use a trusted `runtime/shell` directory on the CM5.
Make sure `/opt/odk/graphics/current` is absent or a symbolic link.
If the link exists, record its target with `readlink /opt/odk/graphics/current`.
Keep the previous directory for rollback.
Check that the Debian archive keyring contains the Debian 13 keys.
Check that the desktop user can create user namespaces.
Supply Debian 12 `bwrap`, `getcap`, `setcap` and backports `mmdebstrap` 1.5.6 in the root user's `PATH`.
Use the optional `ustc` argument for the USTC mirror.
Run the candidate check as the desktop user.
The direct call to `check` prevents an existing selection from changing the test.

```sh
candidate=$(sudo bash scripts/cm5-build-graphics.sh)
"$candidate/run" /usr/bin/python3 -I -c 'import runpy; runpy.run_path("scripts/check-mygo-libs.py")["check"]()'
```

Stop if the check fails.
Record the versions from `$candidate/packages`.
Select the candidate before staging.
Run the checks from the staged Shell in the normal desktop session.

```sh
sudo ln -sfnT "$candidate" /opt/odk/graphics/current
python3 -I scripts/check-mygo-libs.py
bash scripts/verify-release.sh
```

Use `MYGO_FRAME_STATS=all ./run.sh --smoke` to check the renderer.
Check for `drawn on the GPU` in the frame statistics.
The first frames can use the CPU while MyGo prepares Vulkan.
The smoke marker alone does not confirm GPU rendering or physical display output.

For an approved rollback, repeat the link command with the previous target.
If no link existed, run `sudo unlink /opt/odk/graphics/current`.
The next launch uses the host libraries if the link is absent.
Keep each directory until all processes that use it stop.

## Controlled runtime update

The staging host runs both Go and Node tests.
The receipt covers the candidate sources, assets, module files, launchers and integration inputs.
The host builds a Linux arm64 executable in a temporary directory.
Local desktop executables stay outside the transfer.

The installer checks GTK and installs production dependencies with the declared pnpm version.
It creates a versioned release under `/opt/odk/releases`.
The `release.json` file must have schema version 1 and an ID equal to the directory name.
The executable, launcher and service entry must belong to the release.

The device checks the service imports, executable version and architecture.
Activation requires a successful `--smoke` check with the exact `ODK_SHELL_SMOKE_OK` marker.
A failed restart or smoke check during an update restores the previous release.
The active pointer is `/opt/odk/current`.
Launch and verification do not build or install files in that release.

Run the standalone updater from the runtime directory only for an approved activation:

```sh
sudo ODK_RUNTIME_ROOT=/opt/odk \
ODK_CANDIDATE_RELEASE=/opt/odk/releases/<release-id> \
ODK_KIOSK_USER=<kiosk-user> \
ODK_KIOSK_UID=$(id -u <kiosk-user>) \
ODK_KIOSK_HOME=/home/<kiosk-user> \
ODK_KIOSK_NODE_BIN=<node-bin-directory> \
ODK_KIOSK_BIN_DIR=/home/<kiosk-user>/.local/lib/odk/bin \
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

Use a Linux host with GTK 4.14 or later.
For example, use an Ubuntu 24.04 test host with `libgtk-4-1`, `libepoxy0`, `libgl1-mesa-dri`, `xvfb` and `xauth`.
Include `libwebkitgtk-6.0-4` for HTML package checks.
Build the Shell before the following checks.

```sh
python3 -I scripts/check-mygo-libs.py
xvfb-run -a --server-args="-screen 0 1920x1280x24" ./run.sh --smoke
xvfb-run -a --server-args="-screen 0 1920x1280x24" bash scripts/verify-release.sh
```

A host check cannot establish physical touch, Remote input, accessibility announcements, GPU performance, microphone quality or provider accuracy.

[ADR-0016](docs/ARCHITECTURE.md#adr-0016) records the Mali pair and BGRA channel patch.
Get authorization before a driver change or session restart.
Run `sudo scripts/cm5-gpu-userspace.sh install` to build the matching glamor module and install Mali userspace.
Restart the graphical session after installation or removal.
Run `sudo scripts/cm5-gpu-userspace.sh verify` after the restart.
The source pins must match the installed Xorg package.
Update the source pins after an Xorg update.
Rebuild the module.
Check EGL, Xorg glamor, test colors, and the physical display separately.
Mesa GLX alone does not prove GPU acceptance.
