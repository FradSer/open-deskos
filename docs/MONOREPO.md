# Repository projects

This repository contains independently installed projects and named subsystems.
[monorepo.json](../monorepo.json) owns their paths, owner scopes, commands, and declared dependencies.
The root runs repository checks with Node built-ins. It has no pnpm workspace.
Each Node package retains its own manifest, lockfile, and installation policy.
The native Shell also has a [Go module](../runtime/shell/go.mod) and [dependency checksums](../runtime/shell/go.sum).
Research sources remain outside the active project inventory.

## Commands

Run these commands from the repository root.

```sh
node tools/repo.mjs list
node tools/repo.mjs check
node tools/repo.mjs affected --since HEAD
node tools/repo.mjs run recommendations test
node tools/repo.mjs run recommendations typecheck
node tools/repo.mjs run personal-agent test
node tools/repo.mjs run agent-gateway test
node tools/repo.mjs run shell build
node tools/repo.mjs run shell fast
node tools/repo.mjs run shell geometry
node tools/repo.mjs run shell matrix
```

The affected command includes changed projects and their declared consumers.
The run command uses each project's declared directory and argument list.
Install dependencies in each project before you run its checks.
Install the Shell and Personal Agent dependencies separately for the full headless test suite.
Registered pnpm commands disable automatic dependency installation.
Manual commands report their requirements and return a nonzero status without execution.
Device operations retain their separate authorization requirements.

Use the Node entry directly. The pnpm `repo` shorthand selects a different built-in command.

## Boundaries

The check validates project registration, owner scopes, package names, and independent lockfiles.
It checks each registered Go module path and the presence of its checksum file.
Recommendation consumers import only `integrations/personal-agent/src/recommendations/index.mjs`.
The inventory declares the subsystem's reviewed host peers and external packages.
The Shell service cannot import backend source modules or backend packages directly.
The check examines JavaScript and TypeScript imports, exports, require calls, and literal dynamic imports.
Computed imports and runtime behavior require separate review.
`recordedDynamicLoaders` records the existing shared Shell loader for manual review.

## Native Shell checks

The [repository workflow](../.github/workflows/repository-checks.yml) checks project boundaries and runs the headless Go and Node tests.
It runs `go vet`, builds the Linux Shell, and compiles Windows x64 and Linux arm64 binaries.
Cross-compilation does not verify the application on those hosts.

The `geometry` command checks the native layout without a display.
The `matrix` command runs geometry checks before graphical acceptance tests.
The [nightly workflow](../.github/workflows/nightly-matrix.yml) runs this command with GTK 4, WebKitGTK 6, and a virtual X server.
Use `smoke` for a startup check in a graphical session.
Device acceptance and real-model checks remain separate.

## Recommendation ownership

The recommendation subsystem remains inside the Personal Agent installation and release boundary.
Its test and type-check commands can run independently of the full resident suite.
[Unified architecture](../integrations/personal-agent/docs/UNIFIED_ARCHITECTURE.md#recommendation-subsystem) owns runtime responsibilities and injected ports.
[CONTRACT](../integrations/personal-agent/docs/CONTRACT.md) owns proposal, authorization, source, and state contracts.

Pi Durable remains the execution foundation for owner turns and recommendation model sessions.
The package manifest owns pinned Pi versions.
Recommendation extraction does not change state paths, socket messages, action identifiers, or release installation paths.

An independently installed recommendation package is a later step.
That step requires host ports and a verified production dependency closure in each release artifact.
