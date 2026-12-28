# Signed plugin revisions

## Current scope

The [native store](../src/native-plugin-store.js) verifies and stages local bundles.
The [selection manager](../src/native-plugin-manager.js) records the revision for the next desktop startup.
The [loader](../src/native-plugin-loader.js) accepts two types of selection.

| Host | Selection | Effect |
| --- | --- | --- |
| `shell-service` | Trusted CommonJS plugin | Adds a service plugin or replaces an existing implementation |
| `shell-ui` | Replacement declaration for a custom appearance | Supplies validated colors to the MyGo desk and installed packages |

The Shell compiles [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views) into the executable.
A signed revision cannot install a view, change the desktop layout or supply a UI factory.
Installed HTML Widgets and Apps have a [separate package contract](USER_APPLICATIONS.md#install-and-manage).

A signature authenticates the listed files.
It grants no capabilities and provides no isolation.
Review the publisher, code and requested permissions before selection.

## Signed bundle

The bundle directory contains `bundle.json`, `manifest.json` and all listed files.
The descriptor in `bundle.json` must contain exactly these fields.

| Field | Value |
| --- | --- |
| `schemaVersion` | Integer `1` |
| `keyId` | Publisher identifier from the independent policy |
| `replace` | Boolean replacement flag |
| `files` | Array of `{ path, sha256 }` records in ascending path order |
| `signature` | Base64 representation of the Ed25519 signature |

The signed payload starts with the UTF-8 prefix `Open DeskOS native bundle v1\n`.
The prefix ends with a single line feed.
Append compact JSON with the fields `schemaVersion`, `keyId`, `replace` and `files` in that order.
Preserve the field order in each file record.
The revision ID is the lowercase SHA-256 digest of the payload.

Include `manifest.json` in the inventory.
Exclude `bundle.json` from that list.
Use relative paths with forward slashes.
The store rejects links, case conflicts, reserved Windows names, unlisted files and unnecessary directories.
The inventory permits 64 files, 4 MiB per file and 16 MiB in total.
The descriptor and manifest each have a 16 KiB limit.

## Store behavior

`createNativePluginStore({ stateDir, keyring })` requires an absolute directory and an explicit keyring Map.
The CLI stores revisions under `plugins/native/revisions` in the [Host state directory](../src/platform/index.js).

| Operation | Behavior |
| --- | --- |
| `stage(source)` | Verify the source, copy it to a private directory, validate the copy and publish the revision |
| `read(revision)` | Verify the current publisher policy, signature, inventory, hashes, revision and declaration |
| `snapshot(revision)` | Perform the same checks and return the verified file bytes |

The store preserves the source and reuses an identical verified revision.
A rejected candidate leaves earlier revisions intact.
A path returned by `read` can change after verification.
The startup loader uses the captured bytes from `snapshot`.

## Selection management

`createNativePluginManager({ store, configPath })` uses the [saved revision records](CONFIGURATION.md#native-revision-selection-records).
Installation and update require `trust: true` and an exact grant for each declared permission.
The operator supplies these separately from the package.
An ID cannot have both a development link and a signed selection.

Update verifies the current selection and the new candidate.
Both must have the same ID, host, kind, replacement flag and port declarations.
A change of revision retains one previous selection with its own grants.
Rollback verifies both records against the current publisher policy and exchanges them.
Removal clears the selection and preserves stored revisions, source files and other preferences.

Each change checks the expected selection under the configuration lock.
A conflicting change stops the operation.
These commands leave running plugins unchanged.

## Service startup

Set `ODK_NATIVE_KEYRING` to the local [publisher policy file](#publisher-policy-file).
The [desktop service](../src/service.js) skips disabled selections and excludes external selections in smoke mode.
It checks current trust, identity, grants and revision bytes.
Selected plugin namespaces must be distinct from other signed and development selections.

The [composition](../src/plugins/main-composition.js) validates dependencies before startup.
A rejected selection or composition can leave the built-in implementation in place.
A factory failure during startup follows the [Host lifecycle](AI_PLUGIN_GUIDE.md#supplied-context).
Check current state with `odk plugin diagnose <id>`.

The loader reads relative CommonJS `.js`, `.cjs` and JSON modules from captured files.
It supports directory entry points, extension resolution and circular dependencies.
Bare imports use Shell runtime dependencies.
The supplied `require` implements only part of the Node module API.
Use [service declarations](AI_PLUGIN_GUIDE.md#service-declaration) with `create(ctx)`.
Service code has process authority and can access external files.

## Appearance startup

A signed appearance requires `replace: true` for an existing custom theme.
It uses the same [declaration](CONFIGURATION.md#appearance-declarations) as a development selection.
The service validates the declaration and shares its colors with the native desk and installed packages.
An appearance cannot load an entry module, an external stylesheet or a font.
System keeps the platform appearance.

## Native CLI

Run the [Plugin CLI](../scripts/odk-plugin-cli.js) on a desktop Host.
Supply one `--grant <capability>` per permission for installation or update.
Get separate authorization before rollback or activation.

| Command | Result |
| --- | --- |
| `odk plugin native install <path> --keyring <file> --trust` | Verify and select a new bundle |
| `odk plugin native update <id> <path> --keyring <file> --trust` | Select a compatible revision |
| `odk plugin native inspect <id> --keyring <file>` | Verify one saved selection |
| `odk plugin native list --keyring <file>` | Check each selection independently |
| `odk plugin native rollback <id> --keyring <file>` | Exchange the current and previous selections |
| `odk plugin native remove <id>` | Clear a selection even when the revision is unavailable |

Mutation results report `effect: selection-only`.
List results use `verified` or `unavailable`.
An unavailable selection causes a nonzero exit status without hiding other results.
These results describe stored selections only.

Only `shell-service` supports [activation](RUNTIME_PLUGIN_REPLACEMENT.md#signed-service-activation) and [restoration](RUNTIME_PLUGIN_REPLACEMENT.md#built-in-service-restoration) during operation.
The [verification guide](PLUGIN_COVERAGE.md#local-checks) lists the relevant local tests.

## Publisher policy file

The [policy reader](../src/native-plugin-policy.js) requires a separate local file.
The file contains `schemaVersion: 1` and a `publishers` object keyed by publisher ID.
Each publisher record contains exactly three fields.

| Field | Value |
| --- | --- |
| `publicKey` | Ed25519 public key in SPKI PEM format |
| `identities` | One to 64 distinct, exact plugin IDs |
| `hosts` | One or both of `shell-service` and `shell-ui`, without duplicates |

The file permits up to 16 publishers and 64 KiB.
An empty `publishers` object revokes all publishers.
The reader rejects private keys, file links, malformed records and unsupported hosts.
