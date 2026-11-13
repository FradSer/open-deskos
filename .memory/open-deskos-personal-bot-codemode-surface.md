---
name: "open-deskos-personal-bot-codemode-surface.md"
description: "Open DeskOS Personal Bot codemode surface: `src/capabilities.mjs` `loadCapabilities` adds absolute-path modules whose default export returns uniquely named tools with an `execute` to `coreCapabilities`; tools declare `exposure: 'codemode'`; `sessionSettings` gives the personal profile only codemode and must never be reloaded because reload discards the overrides."
type: project
---
`integrations/personal-bot/src/capabilities.mjs` `loadCapabilities(paths = [])` builds the coordinator's tool list as `coreCapabilities(await loadTargets())`, then for each configured capability path requires an absolute path, imports the module, awaits its default export, requires the result to be an array, and rejects any tool without a `name` or `execute` function or whose name already belongs to a core, built-in or earlier capability.

Tools are `defineTool` entries declaring `name`, `label`, `description`, `exposure: 'codemode'`, `outputSchema`, a `namespace`, `annotations` and `executionMode`, with `list`/`status`/`history`-style reads using parallel mode and the reading hints while mutations use sequential mode and the mutation hints.

`sessionSettings(cwd, profile)` applies overrides with `defaultTools: [...(profile === 'personal' ? [] : ['read', 'grep', 'find', 'ls']), 'codemode']`, so the personal profile exposes codemode alone and the coding profile adds the four inspection tools.

That settings manager is deliberately separate from the resource loader's because `loader.reload()` calls `settingsManager.reload()`, which recomputes merged settings from storage and therefore discards `applyOverrides`; the source warns never to call `reload()` on the returned instance.

Why: a new capability reaches the model only through this loader, so the module path, default-export shape, unique tool names and codemode exposure are the registration contract rather than an arbitrary convention. How to apply: configure an absolute module path, return the tool array from the module's default export, and never reload the per-session settings manager.