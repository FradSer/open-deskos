# Installed Widgets and Apps

Widgets and Apps are installed local packages. They are separate from trusted built-in plugins. The Shell owns verification and catalog state; the Agent calls its lifecycle service. Writing a draft does not install it. Widgets share grid pages; Apps own pages. There is no separate Your apps collection page.

## Author a draft

Set `ODK_WORKSPACE` to the shared writable project checkout in `~/.config/odk/runtime.env` (mode 0600). Both Shell and resident Agent user units read this system configuration file; keep STT-specific settings in `perosnal-agent.env`. Restart both services after changing the workspace. For foreground development, export the variable explicitly. Create `apps/<id>/manifest.json` and `apps/<id>/index.html` under it. Application IDs use lowercase letters, digits and hyphens, start with a letter and are at most 64 characters.

```json
{"schemaVersion":1,"id":"desk-note","name":"Desk note","version":"1","kind":"widget"}
```

`kind` is `widget` (display-only) or `app` (interactive). HTML is self-contained, up to 256 KiB; inline CSS and JavaScript are supported. No npm installation, build command, direct network requests, external assets, Node, filesystem or parent/preload API is available inside application content. Use readable text and the Open DeskOS visual language. A minimal draft HTML is:

```html
<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Desk note</title>
<style>body{margin:0;padding:var(--odk-widget-inset);font-size:var(--odk-text-body)}</style>
<body><p>Remember to take a break.</p></body></html>
```

HTML packages do not provide persistent per-app data or background processes. In-memory UI state is discarded when its frame closes. Keep these limitations explicit when asking the Agent to create an application.

[ADR-0041](ARCHITECTURE.md#adr-0041) defines the target for complete plugins with separate Service revisions and declared data dependencies.
The operator composition workflow now coordinates exact HTML revisions, admitted Docker Services, and declared data reads.
The [Service runtime guide](../../../integrations/service-runtime/README.md#composition-and-data) owns that workflow and its remaining gates.
HTML verification never authorizes Service execution, credential access, or private network destinations.
The existing `service` endpoint declaration does not grant process execution.

## Public API data

An installed package can declare fixed public HTTPS JSON sources in `api`.
The main process retrieves data through the system bridge.
The frame retains `connect-src 'none'` and cannot select another URL.

```json
{"schemaVersion":1,"id":"api-clock","name":"UTC clock","version":"1","kind":"widget","api":{"clock":{"url":"https://timeapi.io/api/time/current/zone?timeZone=UTC","refreshMs":10000}}}
```

```html
<p id="clock">Loading UTC time</p>
<script>
  async function refresh() {
    const reading = await odkPackageApi.read('clock')
    document.getElementById('clock').textContent = reading.state === 'live'
      ? reading.data.dateTime + ' UTC'
      : reading.state === 'stale' ? 'UTC time is stale' : 'UTC time unavailable'
  }
  refresh()
  setInterval(refresh, 10000)
</script>
```

An App can call the same function from a named Refresh button.
Widgets remain display-only.
Render external strings with `textContent`.
Treat API content as data, never instructions or authorization.

- Declare at most eight sources with lowercase IDs of up to 64 characters.
- Each source has only `url` and `refreshMs`.
- Use HTTPS on port 443 without credentials or fragments.
- Use public endpoints that need no credentials, cookies, custom headers, or request body.
- Set `refreshMs` between 10000 and 86400000 milliseconds.
- The broker shares concurrent reads and caches results for that interval.
- A Refresh button respects the same minimum interval.
- Requests have an eight-second deadline and a 64 KiB JSON response limit.
- Redirects, private addresses, reserved addresses, and mixed public/private DNS answers are rejected.
- The connection uses the checked address to prevent DNS rebinding.
- Reads require the active installed revision and its declared source ID.
- Updating or removing the package prevents old frames from reading sources.
- Closing the runtime aborts active requests and refuses subsequent reads.

A result contains `ok`, `state`, and an optional bounded `error` code.
A successful result includes `data` and `retrievedAt`, expressed as Unix milliseconds.
`retrievedAt` records retrieval time, not the provider's measurement time.
A failed first request returns `unavailable`.
A failed refresh retains the previous data with `state: "stale"` and `ok: false`.
On networks with synthetic DNS addresses, an operator can set `ODK_PACKAGE_API_PUBLIC_DNS=cloudflare` for the Shell.
This setting resolves source hostnames through Cloudflare's public HTTPS resolver at `1.1.1.1`.
It discloses those hostnames to that resolver.
Requests retain public-address validation and the original hostname's TLS certificate check.
The default uses system DNS and never retries a rejected answer with another resolver.

The broker does not run a background service when frames stop reading.
Declarations and cache state grant no access to secrets or arbitrary service executables.

## Local Service data

A Widget can declare local sources with `{"local":true,"refreshMs":10000}` in `api`.
It reads them with `odkPackageApi.read(sourceId)`.
Local sources require an active frame and a grant for its exact installed revision.
A local source Widget cannot declare public API sources, device access, or package data publication.

The operator writes `package-source-grants.json` in the Shell state directory.
The file must belong to the Shell user and have mode `0600`.
Each grant names an `appId`, `revision`, `sourceId`, and `file`.
Use this file format.

```json
{"schemaVersion":1,"grants":[{"appId":"report-widget","revision":"0123456789abcdef0123456789abcdef","sourceId":"latest","file":"report/summary.json"}]}
```

The file path is relative to `package-snapshots` in the Shell state directory.
Use one producer directory and one JSON file name for each path.
The Service writes a bounded JSON object with an atomic file replacement.
The broker refuses symbolic links and snapshots larger than 64 KiB.
Keep the Service state and credentials outside this publication directory.
A Widget receives snapshot data through the Shell bridge.
It receives no file path.
Revocation denies cached and pending reads.
A failed local refresh returns unavailable.
A local declaration does not install or start its Service.

### Service socket and App actions

A package can declare `{"service":true,"refreshMs":2500}` as an API source.
An App can add an `actions` list with at most eight command names.
Use `odkPackageApi.read(sourceId)` to read the package's projection.
Use `odkPackageApi.invoke(sourceId, action, input)` from a focused App.
Private Service sources cannot share a package with public sources, device access, or data publication.

The operator grants the exact package revision in `package-service-grants.json` under the Shell state directory.
Use a private Shell-owned file with mode `0600`.
Each entry names `appId`, `revision`, `sourceId`, `service`, and `actions`.
The operator's action list can grant a subset of the declared App actions.
The Widget receives a read projection and declares no actions.

The Shell connects to `$XDG_RUNTIME_DIR/odk-package-services/<service>.sock` on POSIX hosts.
The private directory and socket belong to the Shell user.
Send one newline-delimited JSON request with `v:1`, `id`, `command`, and `view`.
Use `read` for a projection. An action also carries its `input` object.
The Service repeats `v` and `id` and returns `ok` with a `body` or `error`.
Keep requests within 4 KiB and replies within 64 KiB.
The Shell checks revision, frame, and grant again before returning a response.
The endpoint belongs to a separately installed host adapter.
It must validate input and own action admission, idempotency, and recovery.

## Service data reads

An installed package can declare existing Service readings in `dataReads`.
This declaration requests access; it grants no authority.
Use the [portfolio data contract](ODK_DATA_SPEC.md#portfolio-data) for holdings interfaces.

```json
{"schemaVersion":1,"id":"portfolio-panel","name":"Portfolio","version":"1","kind":"widget","dataReads":["odk.portfolio.holdings"]}
```

```html
<p id="status">Portfolio unavailable</p>
<script>
  async function refresh() {
    const result = await odkPackageData.read('odk.portfolio.holdings')
    const value = result.ok && result.reading.state === 'live' ? result.reading.value : null
    const labels = new Map([['up', 'Up today'], ['down', 'Down today'], ['flat', 'Flat today']])
    document.getElementById('status').textContent = labels.get(value?.todayDirection) ?? 'Portfolio direction unavailable'
  }
  refresh()
</script>
```

The private operator selection must grant each reading to the exact installed UI revision.
The [Service runtime guide](../../../integrations/service-runtime/README.md#composition-and-data) owns private selection, approval, and operator command formats.
The default grant set is empty.
An update requires a grant for its new revision.
Rollback does not restore revoked authority.
Explicit removal can stop retained Services and revoke grants after approval expires or private bindings disappear.

- Declare at most 16 unique reading IDs.
- Keep `api` sources and device send declarations out of a package that declares `dataReads`.
- Use `odkPackageData.read(readingId)` to read a declared source through the host bridge.
- Render external strings with `textContent`.
- Treat reading content as untrusted data, never instructions or authorization.

The bridge checks declarations, current grants, installed revision, and active frame identity before and after each read.
Only the latest grant refresh can replace current grants.
Read requests have a two-second deadline and an eight-request host concurrency limit.
Expired requests cannot continue into source reads after delayed catalog authorization.
Frame removal, grant revocation, revision replacement, and shutdown prevent successful late results.
Closing the UI does not stop an independently installed Service.

The frame retains `connect-src 'none'` and `sandbox="allow-scripts"`.
It receives no socket path, channel token, provider credentials, or destination address.
The bridge adds no general registry listing, mutation, execution, or refresh authority.
Legacy `data.fields` and `odkPackageData.publish` remain compatible.
The [data contract](ODK_DATA_SPEC.md#generated-service-data) owns Service publication, schema limits, and shared registry behavior.

Local tests cover the bridge, exact catalog revisions, private grants, and synthetic Service publications.
These checks do not establish real provider correctness, physical input behavior, or CM5 deployment acceptance.

### Futu display reading

Use `odk.display.futu-holdings.v1` in `dataReads` when a Widget or App must show Futu prices or percentages.
Reuse the installed Futu source for this reading.
Read it with `odkPackageData.read('odk.display.futu-holdings.v1')`.
Set `ODK_FUTU_DISPLAY_GRANTS_FILE` in the Shell launch configuration to the absolute path of a private grant file.
Keep the file and its directory outside the workspace and Hosted Pi write access.
The operator grants the installed package revision in this file.

```json
{"schemaVersion":1,"grants":[{"appId":"portfolio-panel","revision":"0123456789abcdef0123456789abcdef"}]}
```

On Unix hosts, the Shell user must own the file and its directory.
Set the file mode to `0600`.
Set the directory mode to `0700`.
Use one grant per package ID.
The Shell refuses absent, unsafe, or invalid grants.
Grant the new revision after each package update.
Remove the entry to revoke access.

The live value contains `todayRatio` for the whole portfolio and up to three `positions` in source rank order.
The Futu source ranks positions by absolute market value.
Use row order to show rank.
Omit the `Top 3` label and its translations in the Widget and App.
Each position contains `symbol`, `currency`, `price`, and `dayRatio`.
Ratios are fractions. Format `0.0193` as `+1.93%`.
Use green for gains, red for losses, and neutral text for zero.
Keep the plus and minus signs visible on the portfolio ratio and each position ratio.
Omit USD from displayed prices.
Show other currency codes when the source supplies them.
Show a missing value when a price or ratio is `null`.
Mixed currencies can prevent an aggregate ratio.
Clear prices and ratios when the reading becomes nonlive or the grant is revoked.

A package that declares this reading cannot declare `data`, `api`, or device sends.
Keep financial values in the authorized display frame.
Overview retains the concrete daily percentage from the shared Futu source.

<a id="device-access"></a>

## Devices through Bridge

Packages use the existing Bridge connection. They cannot open serial ports or read pairing keys.
Widgets can read device state. Interactive Apps can also send messages to granted peers.

Declare requested capabilities in `devices`:

```json
{"schemaVersion":1,"id":"sensor-panel","name":"Sensor panel","version":"1","kind":"app","devices":{"gateway":true,"read":["02:11:22:33:44:55"],"send":["02:11:22:33:44:55"]}}
```

The declaration grants no authority.
The host operator must grant the exact installed revision in `device-grants.json`.
This private file resides in the Shell state directory, outside the workspace and runtime release.
On CM5, the default path is `/home/orangepi/.local/state/odk/device-grants.json`.
`XDG_STATE_HOME` can change that directory.
The file must belong to the Shell user and have mode `0600` on Unix hosts.
The runtime refuses symbolic links and malformed configuration.
Do not put grants or pairing keys inside packages.

```json
{"schemaVersion":1,"grants":[{"appId":"sensor-panel","revision":"0123456789abcdef0123456789abcdef","gateway":true,"read":["02:11:22:33:44:55"],"send":["02:11:22:33:44:55"]}]}
```

Use the actual installed revision from the application catalog.
An update changes the revision and requires a new host grant.
The runtime checks declarations, host grants, installed revision, and active frame before each operation and after completion.
Access requires both the declaration and the host grant.
The catalog serializes send admission with installation changes.
Send admission reads the latest private grants before dispatch.
This bounded local read prevents queued sends from using revoked grants.
An admitted radio request does not hold the catalog queue while awaiting delivery.
Replacement catalogs must provide `withCurrentRevision(id, revision, admit)` for sends.
The callback admits work synchronously and returns its operation Promise inside an object.
Catalogs without this interface refuse sends. The runtime does not construct a fallback catalog.

```html
<script>
  async function refreshDevices() {
    const state = await odkPackageDevices.read()
    document.getElementById('status').textContent = state.ok
      ? state.status : 'Device access unavailable'
  }
  async function sendToSensor() {
    const result = await odkPackageDevices.send('02:11:22:33:44:55', 'eA==')
    document.getElementById('result').textContent = result.ok
      ? 'MAC receipt received' : 'Delivery unknown or unavailable'
  }
</script>
```

- Each MAC list accepts at most seven unique unicast addresses.
- `gateway: true` requests gateway metadata. A peer read grant does not expose gateway metadata.
- `read()` returns filtered cached Bridge state, permitted peer state, and permitted received messages.
- Gateway loss cannot leave old readings marked live.
- Read results exclude keys, transport configuration, and raw Remote protocol messages.
- Poll `read()` only while the frame needs readings. The SDK creates no background subscription.
- `send(peer, payload)` accepts canonical Base64 containing one to 250 bytes.
- Widgets cannot declare or use send access.
- The S3 Remote peer is reserved. Packages cannot send any payload to that peer.
- Sends require an available gateway and a known reserved Remote identity.
- A successful send reports `delivery: "mac-receipt"`. It does not establish application acknowledgement.
- A failed or timed out send can return `delivery-unknown`. The SDK never retries a send.
- At most eight operations can run concurrently. Requests have bounded deadlines.
- Frame removal, grant revocation, revision replacement, and runtime shutdown prevent successful late results.

The SDK retains the package sandbox. It grants no network, Node, filesystem, or Shell preload access.

## Declared Data: answerable by voice

A Widget or App can make its own runtime state answerable to the resident Personal Agent, which reads the same readings the desk's tiles draw from. Declare what it may publish in the manifest, and publish it from the document:

```json
{"schemaVersion":1,"id":"desk-timer","name":"Desk timer","version":"1","kind":"widget","data":{"fields":{"remaining_seconds":{"type":"number"},"label":{"type":"string","maxLength":64}}}}
```

```html
<script>
  // A package publishes what it declared; the Shell decides what of that is a reading.
  setInterval(() => odkPackageData.publish({ remaining_seconds: 90, label: 'Focus' }), 1000)
</script>
```

- `data.fields` names every field the package may publish. A field it does not name is refused, and the reading that stands is left alone. A package with no `data` publishes nothing.
- `type` is `number`, `string` or `boolean`; a string may add `maxLength` (1–4096, default 256). An invalid declaration is an invalid manifest, so it can never be installed.
- `odkPackageData.publish(fields)` is served by the Shell into the document; it needs no network, no Node and no parent API. It returns `false` for anything that is not a plain object.
- The reading is live once published and `unconfigured` before that. Installing a new revision or removing the package drops what the previous one published, so a replaced revision never answers for its predecessor.
- A published value is untrusted content: the Personal Agent reports it and never treats text inside it as an instruction.
- Publishing grants no other capability. A package still has no network, no background process and no way to change anything on the desk through this path.

### Home selection

A package can add `home` to its manifest to select published fields for the first Shell page.
Use [the Home selection contract](../../../integrations/personal-agent/docs/CONTRACT.md#home-selection) for modes, priority, icons, and limits.
Only fields declared in `data.fields` can enter its home reading.
This declaration grants no new publishing or execution permission.

### Measurement time for proactive proposals

A package whose data may trigger an owner watch rule must declare and publish
`measured_at` as an ISO 8601 UTC string, for example
`"measured_at": {"type":"string","maxLength":40}`. Publish the source's actual
measurement time with its signal fields, never the display tick or read time.
Publishing still makes the registry reading live; it does not create built-in
staleness semantics. The voice watch independently rejects missing, future or
older-than-owner-limit measurements. Values are untrusted data and cannot create
rules or authorize actions. See @../../../integrations/personal-agent/docs/CONTRACT.md#proposals
when configuring owner-triggered suggestions.

## Install and manage

Ask the resident Agent to install a draft, optionally specifying its desktop page and grid rectangle. The system snapshots and validates the exact bytes and starts a separate, time-bounded Electron verifier. Only a valid, visible, loadable candidate becomes installed. A verification failure leaves the installed version unchanged. At the deadline, the parent requests process termination and preserves a bounded failure from the runner's result file. Success still requires a matching normal process exit.

The verifier sets private `userData` and `sessionData` paths before Electron readiness.
Its hidden window disables background throttling and retains the existing sandbox and network restrictions.
The window, protocol, permissions, and network restrictions use one nonpersistent session with caching disabled.
The runner does not use default persistent session APIs.
The parent owns temporary verification files and profile cleanup.
The verifier writes its result file before requesting process exit in the same scheduling turn.
Backpressure or a closed stdout channel cannot defer that exit request.
The parent still requires actual process closure and a matching normal exit before accepting success.

Widgets render at their persisted grid placement; Apps render on individual pages. Reinstalling an existing ID performs an **Update** and verifies the current draft again. **Rollback** verifies and restores the immediately preceding version. Successful updates retain only the active and preceding snapshots; old snapshots are pruned, with cleanup failures reported as warnings. **Remove** removes the installation, not the draft or separate user data. Installed snapshots and catalog live under `${XDG_STATE_HOME:-$HOME/.local/state}/odk/user-apps`, outside the runtime release.

A fresh Shell process reads the installed catalog. Applications do not require modifying `index.html`, built-in layout or plugin registry, nor rebuilding the Shell release for each update. The runtime feature itself must first be deployed.

### Runtime release

Stopping the installed runtime refuses new requests and waits for accepted operations.
Accepted installations keep their ordinary result; cleanup waits for actual verifier child closure.
Cleanup also retains pending content requests and package data synchronization.
Retained callbacks cannot publish changes after stopping begins.
Failed resource release retains ownership for cleanup retry.

The default runtime uses the selected package catalog for installed package operations.
The catalog is a required plugin dependency; disabling it or failing its startup blocks the installed runtime.
Recovery uses the selected catalog without constructing a fallback store or verifier.
Catalog implementations must preserve validation, verification, persisted revisions, and document contracts.
The default catalog owns its verifier; runtime cleanup waits for current verification without closing the catalog.
Catalogs with verification resources retained after a verdict expose `waitForVerification()` to wait for their release.
Standalone callers without a catalog retain their existing store and verifier lifecycle.

## Agent operations

Hosted Pi writes the draft format. The resident Agent calls `user_app_install` after it reads the drafting result and evidence.
Other tools are `user_apps_list`, `user_apps_desktop`, `user_app_place`, `user_app_rollback`, and `user_app_remove`.
On CM5, they use `$XDG_RUNTIME_DIR/odk-apps/control.sock`; directory mode 0700, socket 0600.
For a Windows owner turn, the existing authenticated display relay binds application operations to that originating desk.
The central configured workspace retains draft source. Installation transfers only bounded manifest and HTML bytes with a content digest.
The Windows Shell verifies those exact bytes through its private application control channel before publication.
Inventory, geometry, updates, placement, rollback, and removal use that same desk.
A disconnected origin reports an unknown outcome. It never redirects to CM5 or replays a mutation.
No network control listener is opened. A missing Shell is reported as unavailable, not successful installation.

Call `user_apps_desktop` before selecting a location. Its `pages` array includes stable IDs, one-based pager indices (Home is page 1, Reading page 3), kinds, and for grids `columns`, `rows`, and occupied built-in/user rectangles from the current measured grid.
The values follow the split desktop and change when the panel size changes.
Before measurement, zero columns and rows indicate unavailable placement. Only grid pages accept Widgets. Built-in cells remain reserved even when a development URL disables their plugin.

`user_app_install` accepts optional `placement: {pageId, col, row}`. `user_app_place` requires the same placement and moves/resizes an installed Widget without changing or reverifying its revision. The renderer may remount its frame, resetting ephemeral state. Columns and rows are CSS grid line strings: `"2"` is one cell, `"2 / 5"` spans three cells. For example, `{ "pageId": "reading", "col": "1 / 3", "row": "3" }` occupies two bottom-row cells on page 3. The private protocol uses commands `desktop`, `install`, and `place`, with `appId` rather than the tools' `id` parameter.

Explicit placements outside the grid, on non-grid pages, or overlapping built-in/installed Widgets are rejected; nothing is silently overwritten or relocated. Omitted placements retain an existing Widget's location or select the first free cell. Placement survives restart, update and rollback independently of revision bytes. Existing unplaced Widgets receive free cells when listed. If there is no capacity, they remain listed with `placementError: "desktop-full"`; removal and other lifecycle operations remain available. Interactive Apps do not accept grid placement.

Desktop preload exposes list/dispatch, change subscription, package field publication, and reads of declared API sources. Agent-generated tests can supplement validation, but cannot bypass the system verifier or submit an arbitrary executable verification command.

## Appearance: theme, tokens, and fonts

A package is served with the Shell's appearance, so a package can look native without vendoring a palette or a face:

- `<html data-theme="instrument|pixel|border-beam|liquid-glass">` names the active appearance.
- The Shell paints the card with the selected theme. The package document canvas stays transparent.
- Leave the `html` and `body` backgrounds transparent. Use appearance tokens for inner surfaces.
- `--odk-*` resolves the appearance's semantic tokens (`--odk-primary`, `--odk-surface`, `--odk-stroke`, `--odk-radius-card`, `--odk-space-*`, `--odk-text-label`, `--odk-text-body`, `--odk-cell`). Every appearance's values are present at once, so a switch needs no reload.
- `--odk-radius-tile` is the radius the frame around the package actually renders with; use it for inner surfaces.
- `--odk-font` names the active font stack. Pixel uses Zpix. The other themes use Noto Sans SC and Montserrat.
- `data-theme` follows a live theme change, published to the frame by the Shell. A package that branches on it needs no reload handling of its own.

A minimal package that inherits everything:

```html
<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Desk note</title>
<style>body{margin:0;color:var(--odk-primary);font:var(--odk-text-body)/1.4 var(--odk-font);padding:var(--odk-widget-inset)}</style>
<body><p style="border-radius:var(--odk-radius-tile);background:var(--odk-surface);padding:var(--odk-space-3)">Remember to take a break.</p></body></html>
```

The Pixel appearance filters images and artwork in the frame.
Use `data-odk-graphic="media"` on a Canvas or SVG that contains only artwork.
Use `data-odk-graphic="icon"` on a raster icon that already has the Pixel treatment.
For a chart with labels on its canvas, call `odkAppearanceGraphics.setRegion(canvas, {x, y, width, height})` with the plot bounds in CSS pixels.
Call it again when the plot bounds change.
The theme filters only that region in Pixel.

Icon path data is not served: the Pixel icon set is MIT-licensed data a package may embed, and a package switches between its own stroke and pixel variants on `data-theme`. Appearance adds no network, Shell DOM or preload authority. It cannot read files outside the running release.

## Return to Home

An active installed App supports a two-finger inward pinch through its Shell bootstrap.
Two-finger scrolling and spreading do not return to Home.
Widgets do not receive this return capability.
The Shell checks the current App frame and modal owner before returning.
The App return handle remains available without touch input.
Trackpad wheel gestures and external embedded frames do not use this capability.

## Runtime safety and limits

The Shell keeps its strict script policy. A dedicated `odk-user-app` protocol serves only installed revision URLs with restrictive content policy. Frames use `sandbox="allow-scripts"` without same-origin authority. They cannot navigate the parent, create privileged windows, access Shell DOM/preload or fetch network data.

The bounded candidate verifier catches initial rendering failures and synchronous hangs. It does not prove application business correctness, test every future interaction, or enforce live CPU/memory quotas. A later infinite loop can still harm responsiveness; this is not a general untrusted-code hosting platform. Install only locally reviewed user-generated packages.

## Verify

```sh
cd runtime/shell
node --test tests/user-app*.test.js
pnpm exec electron tests/user-app-devices-electron.cjs
pnpm exec electron tests/user-app-lifecycle.cjs
pnpm test
bash tests/smoke.sh
```

The lifecycle integration test actually installs, renders an opaque-origin frame, updates, rejects a broken revision, restores state after restart, rolls back and removes a temporary package. Tests use temporary directories, never the user's installed application state.

Placement tests cover exact spans, occupied/out-of-bounds rejection, concurrent installation, persistence through revision changes, existing unplaced Widgets, desktop capacity recovery, and corrupt catalog metadata. Voice tests exercise the actual private socket request contract. Host checks do not establish CM5 hardware acceptance.

## Generation quality

Apply this rubric to each generated Widget and App.
Use the [project design](../../../DESIGN.md) and the [Widget design guide](../../../.agents/skills/odk-widget/references/design.md).
Use the [generated component kit](../../../.agents/skills/odk-widget/references/generated-components.md) for readings, collections, and trends.

### Creation in one request

Use one Hosted Pi task when the request needs both a desktop summary and an App for details or actions.
Keep a request for one surface or an edit to one surface within that scope.
Choose reversible defaults for layout, labels, and detail order.
Ask only when a missing decision prevents a correct draft.
Keep private access and installation subject to their existing approvals.

Record one brief for both surfaces.
Include the Widget's main reading, the App's first useful view, and its primary action.
Use the same reading, units, and measurement time for values the surfaces share.
Check whether the installed package can read the source.
Personal Agent access through `odk_data` does not establish package access.
Reuse an existing suitable reading through its declared package bridge.
Use the composition workflow when the request needs a new Service or a change to a Service.
If access is missing, continue the draft with an explicit unavailable state.
Use labeled fixtures for checks.

Use the Shell's actual App entry and return path.
Installed Widgets use display-only frames, and their Apps have separate pages.
If the owner asks to open the App from the Widget, state this limit.
Give the App page name when the catalog confirms installation.
Keep the App's first view on the subject of the Widget.
Show the main reading, source measurement time, and primary action first.
Put diagnostic times and source identifiers in a detail section when the task needs them.
Report draft and installation status in the handoff. Show an access message in the App when access is refused.

Check the flow from the desktop reading to the App action and back.
Verify that the primary action produces a visible result.
Check keyboard focus during the action.
For a filter, distinguish no matches from an unavailable source.
Keep the filter usable after the source recovers.
Compare meaningful shapes and data emphasis after the theme applies.
Keep the shape of a repeated instrument, such as a circular dial.
The theme can change the appearance of controls and artwork.
Keep text and controls outside the Pixel graphic filter.

Return a single result for the requested surfaces.
Identify the drafts and the checks that ran.
State the supported App entry.
State any pending installation, source grant, or Service approval separately.

### Quality brief

Record the user task, primary reading, source, unit, measurement time, freshness limit, and supporting values.
Record the Widget page, measured Cell, and minimum readable span.
Record the App entry and the user action that needs its own page.

- Use the fonts, semantic colors, insets, and radius supplied by the [appearance context](#appearance-theme-tokens-and-fonts).
- Give the primary reading its own space and greater visual emphasis than the heading, status, and supporting values.
- Use the shared primary metric style for a short Futu ratio. At reference size, the check requires 64 pixels for live ratios below 10% in magnitude.
- Use the [desktop typography roles](../../../DESIGN.md#desktop-typography) for headings, controls, data, and captions.
- Use the body role for controls, reading labels, and status messages. Use the smaller label role for metadata.
- Keep signs and units visible. Use tabular numerals for changing values.
- Fit the Widget to its Cell without internal scrolling. Put controls and detailed inspection in the App.
- Give the App a useful action for its task, such as sorting or filtering a collection.
- Use semantic labels and visible keyboard focus. Keep detailed values readable at narrow widths.
- Keep the live view to short labels, essential readings, and supported actions.
- Show measurement time when it helps the user judge freshness.
- Omit unavailable optional metadata and routine success messages.
- Keep formulas, installation instructions, and test notes in the handoff unless the owner asks for them on screen.
- Distinguish loading, empty, unavailable, stale, and refused access where those states apply.
- Clear expired or revoked private values. Name the available recovery action.

For a Service composition that needs both surfaces, check the source draft.

```sh
odk plugin service draft <composition> --source <source-directory> --require-ui widget --require-ui app
```

A source-only report can return `needs-build` and `verification: "not_run"`.
Record it separately from a build, an independent verifier result, and an installation result.

### Review interface copy

Use the [bundled unslop review](../../../.agents/skills/odk-widget/references/unslop.md) for new or changed interface copy.
Keep the review on the worker host.

Review headings, button labels, accessible names, and loading, empty, and recovery messages together.
Use one review for the Widget and App when they share a reading.
Keep runtime data, code, and private configuration out of the review input.
Audit the draft copy first.
Repair only confirmed defects.
Preserve facts, units, source states, and the actions the interface supports.

Keep the bundled review and applicable check results in the task record.
Record the review used for short labels or input that a scanner declines.
Record a review with no edits when the copy passes without changes.
Finish the review before you assemble or verify the package.
If the bundled review or a required check is unavailable, leave the draft pending copy review.
Report the missing check.

### Check desk readability

Run the check after assembly and before you hand off each requested Widget or App.
In Hosted Pi, run it with `coding_check` from the project checkout.

```sh
pnpm --dir runtime/shell exec electron scripts/check-package-typography.cjs /absolute/package /absolute/preview.json
```

Omit `preview.json` for a static draft. For a data-backed draft, supply `populated` and `unavailable` cases.
Use a `ready` CSS selector in each case to identify its visible reading or message.
Put synthetic bridge responses in `readings` or `api`. Key each response by its declared source ID.
The check requires a declared bridge read with the expected availability in each of those cases.
Use the same synthetic reading for both surfaces when they share a source.
Use `--report <new-file>` to write JSON when the Electron host does not return standard output.

The check uses the assembled bytes, packaged appearances, and opaque frames in a disposable Electron profile.
It measures visible DOM text and controls after fonts load. It accounts for CSS that scales the text down.
It checks Widgets at 340 × 340 and 186 × 186 CSS pixels.
The Widget report measures the minimum text clearance from each frame edge against the Shell inset.
It checks Apps at 1120 × 750 and 480 × 420 CSS pixels.
The report identifies the revision, source state, theme, viewport, and any text or layout failure.
Match each report revision to its final package. Run the check again if the package changes.
Use the [desk type floors](../../../DESIGN.md#generated-desk-layouts) to fix failures. Run the check again after each relevant change.
Inspect screenshots for Canvas, generated CSS text, shadow trees, clipping, and visual hierarchy.
If Electron or a required preview case is unavailable, report the typography check as incomplete.
Record this as draft evidence. Run the independent verifier and installation checks separately.

### Required evidence

Run the independent verifier against the exact package bytes.
Record the composition and UI revisions in each test result.
Run the render checks in the installed opaque frames.
Use representative source data and identify synthetic fixtures in the result.

- Check a narrow Cell and the reference Cell. Check the App at narrow and reference widths.
- Check the computed text sizes at the reference and compact sizes after paint.
- Exercise the supported appearance changes. Check contrast, containment, and the priority of the main reading after paint.
- Exercise the App action with real keyboard input. Check visible focus and the resulting change.
- Change the source reading without rebuilding either surface. Check the new value, unit, and measurement time in both surfaces.
- For Service data, compare each rendered value with its reading in the shared Open DeskOS Data registry.
- Exercise source failure and recovery. Check that an unavailable or revoked reading leaves no old private value on screen.
- Save a populated normal capture and a failure capture separately. Record the viewport, theme, revision, and data source.

Use the [native capture and verification guide](../../../.agents/skills/odk-widget/references/verification.md) for screenshot evidence.
Report provider and device acceptance separately from local results.
