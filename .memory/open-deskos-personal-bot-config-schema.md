---
name: "open-deskos-personal-bot-config-schema.md"
description: "integrations/personal-bot/src/personal-config.mjs: `ODK_PERSONAL_BOT_CONFIG` JSON allows only `profile`, `skillPaths`, `memoryFile`, `didi` (plus `browser` after the desk-browser change); unknown keys fail, `coding` may declare none of the personal keys, `skillPaths` is ≤32 unique absolute `.md` paths, and errors collapse to one generic message."
type: project
---
`integrations/personal-bot/src/personal-config.mjs` declares `PersonalConfig` as `{profile: 'coding'|'personal', skillPaths: string[], memoryFile?: string, didi?: {environment: 'sandbox'|'production', keyFile: string}}`, and `loadPersonalConfig(env)` returns `{profile: 'coding', skillPaths: []}` when `ODK_PERSONAL_BOT_CONFIG` is unset, otherwise parsing the JSON at that path.

Validation restricts the JSON to the keys `profile`, `skillPaths`, `memoryFile` and `didi`, requires `profile` in `coding`|`personal`, requires `skillPaths` to be at most 32 unique local absolute `.md` paths, requires an absolute `memoryFile` for the personal profile, requires `didi.environment` in `sandbox`|`production` with an absolute `keyFile`, rejects those personal keys on the `coding` profile, and rejects reuse of the config path or memory file as a skill or key path.

Every validation failure is replaced by one message, `Invalid personal assistant configuration. Check …`, and invalid configuration reports an error instead of ready status rather than reflecting the input.

The desk-browser change extended the typedef and the accepted key set with `browser?: {executablePath: string, maxOutputChars?: number, timeoutMs?: number}`; the validator requires a local absolute `executablePath`, requires `maxOutputChars` and `timeoutMs` to be integers when present, rejects unknown sub-keys, and rejects `browser` on the `coding` profile.

How to apply: an operator config may carry only the keys this file lists, so a new profile key must be added to the allowed key list here before any config can carry it.