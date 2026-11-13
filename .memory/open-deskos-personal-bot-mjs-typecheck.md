---
name: "open-deskos-personal-bot-mjs-typecheck.md"
description: "integrations/personal-bot runs `pnpm typecheck` as `tsc -p tsconfig.json` over its `.mjs` sources: undeclared ad-hoc `BrowserError` fields and an untyped destructured options object failed with `TS2339`, and declaring the fields plus a JSDoc `@param` object type made the same typecheck pass."
type: project
---
`integrations/personal-bot` typechecks its `.mjs` sources with `pnpm typecheck`, which runs `tsc -p tsconfig.json`.

Observed failure: the new browser module produced five `TS2339` diagnostics — `outcomeUnknown`, `timedOut` and `aborted` did not exist on type `BrowserError`, and `signal` did not exist on the command options type — and that command exited 1.

Correction observed: declaring `outcomeUnknown`, `timedOut` and `aborted` as class fields on `BrowserError` and typing the options object with `@param {{mutation?: boolean, signal?: AbortSignal}}` made the same `tsc -p tsconfig.json` run finish with no diagnostics.

How to apply: in this package's `.mjs` sources, declare ad-hoc error-class properties as class fields and annotate destructured option objects with a JSDoc `@param` object type, then re-run typecheck.