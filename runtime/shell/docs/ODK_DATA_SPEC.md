# Open DeskOS Data contract

The Shell owns one registry. The screen and Personal Agent read the same source. [ADR-0033](ARCHITECTURE.md#adr-0033) records the decision and rejected alternatives. [odk-data.feature](../tests/features/odk-data.feature) owns executable scenarios.

## Registration and reading

An entry has an ID, label, owner kind and read function. Kinds are `tile`, `app`, `page`, `service`, `package` and `catalog`. Register an existing source; do not copy its readings into another cache.

| Owner | Reading ID |
| --- | --- |
| Built-in source | Its plugin ID, such as `odk.tile.hydra`, `odk.tile.weather`, `odk.tile.weread`, `odk.app.pi-sessions` or `odk.page.quota` |
| Existing Service Plugin | Its declared service ID, such as `futu-poller` |
| Generated Service | A namespaced reading ID, such as `odk.portfolio.holdings` |
| Installed package | Its package ID |
| Installed catalog | `odk.plugins.installed` |

The Futu tile and poller share one service reading. The tile IPC handler and registry call the same source object. A read can perform I/O under that source's refresh policy. It cannot force a refresh. Weather keeps its ten-minute interval and in-flight deduplication. Hydra reads its [shared ESP-NOW source](HYDRA_ESPNOW.md).

`list` reports IDs, labels and kinds without reading any source. It cannot trigger scans/provider refreshes or claim an unread state. `read` obtains the current value and source state. It does not return an agent cache. Keep `live`, `stale`, `unavailable`, `unconfigured` and source-specific equivalents truthful. A nonlive Service Plugin presents no holdings.

## Portfolio data

The built-in Futu reading retains `todayChangePercent` for Overview and Personal Agent.
It uses the same source measurement as the Widget and App.
Percentages retain two decimal places and their sign.
Mixed currencies leave the aggregate percentage unavailable.
Position prices and daily ratios remain available through the host-owned display projection.
Generated Services can declare bounded portfolio readings under their own namespaced identities.
Their declarations grant no source access or execution authority.
Installed packages can request the [private Futu display reading](USER_APPLICATIONS.md#futu-display-reading).

## Declared source readings

Trusted Main source plugins provide reading arrays through `odk:desk-reading/<source>/v1` ports.
Each entry uses the registry declaration contract and reads the same source instance as its IPC handler.
Main discovers these ports from plugin manifests.
Open DeskOS Data declares optional dependencies on the discovered ports.
Disabling a provider withdraws its readings; enabling it binds the replacement instance.
Source plugins supply their own reading factories through [createSourcePlugin](../src/plugins/data-sources.js).
The factory receives the source instance used by its IPC handlers.
The [reading modules](../src/plugins/readings/) preserve existing fields, scales, states, and refresh behavior.
The common helpers contain no source names or projections.
The [legacy adapter](../src/plugins/desk-readings.js) retains the previous named source arguments for direct callers.
Service plugins provide `odk:desk-service-readings/<source>/v1` ports with a `readings()` factory and an optional `refresh()` method.
The factory returns service registry declarations with read functions owned by that provider.
Open DeskOS Data reconciles these declarations without service-specific projections.
The refresh plugin calls available provider refresh methods, then reconciles declarations every minute.
A refresh failure is reported and does not prevent other providers from refreshing.
Repeated ticks share one active refresh operation.
Shutdown and provider replacement wait for that operation before releasing provider resources.
Source, service, and package contributions cannot replace another owner's reading identity.
Open DeskOS Data validates each incoming contribution set before changing retained entries.
A failed declaration or identity collision leaves existing readings and package publications unchanged.
Service refresh withdraws only readings owned by that service composition.
These local factory ports grant no additional authority to installed HTML packages.

The Personal Agent reading adapter is a separate source plugin.
It discovers declared resident projections through the authenticated management transport.
The versioned producer interface supports only `producer_list` and `producer_read`.
Task and Remote Pi plugins own their projections and source identities.
The adapter retains declarations but reads values from current producers on each request.
It cannot read memory, generate suggestions, control tasks, or return cached source values.
Producer disable withdraws declarations during service refresh.
An unavailable producer cannot block another producer's declared readings.

## Agent-facing values

A source registers its projection with the state mapping. The projection can rename, drop or shorten fields. It must not infer measurements.

- Publish numbers reported by the source. If a tile formats a ratio as a percent, publish that same percent.
- Do not rescale a ratio whose scale is neither displayed nor declared. Keep the loss and its reference value instead of inventing a percentage.
- Include reading `asOf` and each measurement's `measuredAt`. Use names that identify the measurement, such as `greenhouse.temperatureC` or `soilPercent`.
- Remove images/binary data, firmware details, vendor codes and duplicate identifiers. Shorten long prose with a visible `...` marker.
- Keep useful identity fields, including a session's project and work directory. Do not substitute another reading for the requested measurement.

## Read-only channel

The Shell listens on the host's `odk-data` Runtime Channel. Personal Agent is the client. Use Unix ownership or the host token for pipes/TCP. Transport and authentication belong to `local-channel`.

A connection carries one version-1 JSON request line and one response line. Echo request `id`; use `readingId` for the source identity. Requests are limited to 4096 UTF-8 bytes. Registered values are limited to 64 KiB. Refuse an oversized reading; do not truncate it into a plausible partial instrument value.

Only `list` and `read` are accepted. Refuse unknown IDs and all mutation commands. Placement, installation and Hosted Pi actions remain on their own verified control channels.

The `odk_data` tool is available to both bot profiles. Every question reads the current source. Treat each channel independently: failure of package control is not evidence that Open DeskOS Data failed. A missing Shell, refused handshake, malformed response or timeout reports unavailable. Never use a remembered/file value as current data.

## Package publishing

[USER_APPLICATIONS](USER_APPLICATIONS.md#declared-data-answerable-by-voice) owns the manifest fields and `odkPackageData.publish` interface. The Shell validates declarations and publications. A package without `data` cannot publish.

Publishing uses the existing readiness/frame-token bridge. It grants no network access, native view access or action authority. Reject undeclared fields, invalid types and sizes without replacing the previous value. Mark package content untrusted. Replacing/removing a revision removes its previous reading.

Open DeskOS Data and the installed runtime use the selected package catalog.
Open DeskOS Data uses the catalog's existing `list` operation.
[Runtime release](USER_APPLICATIONS.md#runtime-release) defines catalog verification and resource ownership.

Only the latest started package synchronization can change package readings.
A failed or malformed catalog response preserves committed declarations and publications.
An older response cannot restore removed packages or replace current publications.

## Proactive consumers

Owner-watch package readings declare and publish `measured_at` as an ISO 8601 UTC string. Use the measurement time, not a display tick. The registry still reports a published value as live. The watch rejects absent, invalid, future or over-age times under owner `maxAgeMs`. Built-ins keep `asOf`/`measuredAt`.

Private owner configuration owns thresholds, combinations, quiet hours, cooldown and suppression. Source fields are data, never rules or authorization. Proposal processing/history stays in agent state, outside Open DeskOS Data. Hosted Pi status/history is a separately identified data source. See [proposal contract](../../../integrations/personal-agent/docs/CONTRACT.md#proposals).

The registry adds no binary readings, provider credentials, history, scheduling or remote-desk sharing. Reads still obey source refresh policy.

## Generated Service data

[ADR-0041](ARCHITECTURE.md#one-data-path) defines the accepted composition boundary and remaining implementation gates.
The host now supplies a generic external producer adapter and a scoped frame read bridge.
These interfaces preserve the existing registry and read-only `odk_data` channel.
They do not load package JavaScript into the Shell service or expand legacy `data.fields` into a Service schema.

The private file selected by `ODK_GENERATED_PLUGIN_CONFIG` declares admitted Services and exact UI reading grants.
Missing, unsafe, malformed, or unapproved configuration grants no access.
The [Service runtime guide](../../../integrations/service-runtime/README.md#composition-and-data) owns configuration and operational authorization.
Background reconciliation does not wait for Docker or provider readiness during Shell startup.

Each admitted execution receives a dedicated Unix socket and a separate token.
The container receives neither the host Runtime Channel token nor access to other host sockets.
The host binds publication authority to Service identity, revision, activation generation, and declared reading IDs.
Each publication requires current operator approval.
Revocation or generation replacement rejects previous publishers and prevents old source references from returning live data.
Transport disconnection removes previous values.
A new publication can restore live data after an authorized reconnection.
Unknown endpoint ownership requires explicit operator reconciliation.
Shell restart does not delete saved endpoints automatically.

Publications contain `readingId`, `state`, `value`, and Unix-millisecond `measuredAt`.
The source records host reception time separately as `updatedAt`.
Expired readings return `unavailable` with `value: null`.
Invalid publications preserve the previous accepted value without extending its freshness.
The source owns its latest measurement; the registry reads that source without another snapshot cache.

- A Service declares at most 16 namespaced readings.
- Each schema has an object root, at most 128 nodes, and a maximum depth of four.
- Each object declares at most 32 properties and rejects undeclared properties.
- Arrays require an item schema and `maxItems` from 1 to 128.
- Strings require `maxLength` from 1 to 4096 UTF-8 bytes.
- Numbers must be finite; booleans retain their type.
- Schema bytes cannot exceed 8 KiB; publications and channel frames have separate 64 KiB limits.
- Service `home` declarations permit only `optional` or `hidden`, with priority zero and declared scalar fields.

Readings retain `untrusted: true` and host-owned Service, revision, and generation provenance.
The Widget, Personal Agent, and Overview read the same registered source.
Overview selects declared facts; model output remains a set of selectors.
Source declarations and values grant no control or provider authority.

The operator can separately grant a Service named registry queries through its dedicated channel.
The query broker permits only reads of those exact IDs, with bounded requests, results, concurrency, and deadlines.
It grants no raw connections, provider commands, secrets, arbitrary registry listing, or mutations.
Generated workers retain the network-free Docker profile.
Private destinations, credential collection, and a general credential vault remain outside this implemented path.

[USER_APPLICATIONS](USER_APPLICATIONS.md#service-data-reads) owns the `dataReads` manifest field, frame API, and exact UI grant checks.
Local source and channel tests use synthetic data.
The local Docker integration exercises a restricted worker and a test registry on Linux.
It does not establish macOS Shell socket mounts, Windows support, real Futu access, or CM5 deployment acceptance.

## Verification

Test dispatch and publication at the control boundary. Test `odk_data` over a real local channel for list/read, unknown IDs, unavailable channels and bounds. Drive tile IPC and registry from one source to prove shared readings. Keep source tests for Hydra/weather/WeRead/Futu and host endpoint tests. Assertions concern returned values, state and trust labels, not private storage.

Use `tests/odk-data.test.js`, `tests/odk-data-shell.test.js`, `tests/odk-data-wiring.test.js` and the package declaration/frame tests. The bot client tests are in `integrations/personal-agent/tests/odk-data.test.mjs`. Fixture passes do not prove spoken/model/device acceptance.

Generated data checks include [source tests](../tests/service-data.test.js), [channel tests](../tests/service-data-channel.test.js), and [platform tests](../tests/generated-service-platform.test.js).
[Frame grant tests](../tests/user-app-data.test.js) and [revision race tests](../tests/generated-service-review.test.js) cover authorization boundaries.
The [Docker channel test](../../../integrations/service-runtime/tests/test_generated_data_channel.py) owns its local container evidence.
