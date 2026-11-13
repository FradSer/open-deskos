---
name: "open-deskos-browser-capability-rollout.md"
description: "CM5 rollout state: the desk-browser capability passed 10/10 real-CLI checks on the device yet stayed inactive because the deployed `/opt/odk/current` personal-config accepted only `profile`/`skillPaths`/`memoryFile`/`didi` and the device profile likewise lacked a `browser` key, so enabling it needs the schema deployed first."
type: project
---
Observed: the desk-browser capability was driven on CM5 against the installed CLI and reported 10/10 checks passed, yet it was not activated there — the device profile keys were `['didi', 'memoryFile', 'profile', 'skillPaths']` with no `browser` key, the deployed `/opt/odk/current` copy of `personal-config.mjs` still accepted only `['profile', 'skillPaths', 'memoryFile', 'didi']`, and the deployed `agent.mjs` had no browser wiring.

Conditions: unknown keys are rejected and invalid configuration reports an error instead of ready status, so adding `browser` to the device profile before a release ships the updated schema would leave the running personal bot unable to start.

How to apply: enable a new personal-profile key in two steps — first deploy code that accepts the key, then add it to the device profile. Revisit when a deployed release carries the key validation or the device profile contains a `browser` key; this dossier records no such deployment or activation.

Also observed at that point: `git status` listed the new capability files as untracked (`src/browser/`, `src/skills/browser/`, `features/browser.feature`, `tests/browser.test.mjs`, `scripts/cm5-agent-browser.sh`, `tests/agent-browser-provisioning.test.js`) alongside another session's modified renderer file in the same worktree, all uncommitted.