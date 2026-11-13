---
name: "open-deskos-personal-bot-intent-gate.md"
description: "Open DeskOS Personal Bot routing: `src/intent-routing.mjs` `intentAllows` permits only `COMMON` tools, `ROUTE_TOOLS[intent]`, `didi_` tools under `ride`, or extension tools under `extension`; a new capability is an `extension` tool unless its names join a dedicated intent, and `guardIntentTools` reserves each non-read-only call once per turn by argument hash."
type: project
---
`intentAllows(tool, intent)` returns true only for a truthy intent other than `clarify` when the tool is in `COMMON` (`skill_read`, `memory_read`), listed in `ROUTE_TOOLS[intent]`, `didi_`-prefixed under `ride`, or an extension tool under `extension`.

`isExtensionTool(tool)` is `!CORE_TOOLS.has(tool.name) && !tool.name.startsWith('didi_')`, so a newly registered capability is classified as an extension tool and is reachable only through the `extension` intent until its names appear in a `ROUTE_TOOLS` list.

`guardIntentTools(tools, getIntent, getTurn)` wraps each `execute`: it throws `Capability unavailable for this Jev intent` when the current intent does not allow the tool, and for tools whose `annotations.readOnlyHint` is not `true` it rejects a repeat of the same tool name plus SHA-256 of canonicalized arguments within one turn, clearing the reservations when `getTurn()` changes.

The observed integration added a named `browse` intent and put the browser tool names in `ROUTE_TOOLS.browse`, next to the existing `ride: []` and `clarify: []` entries.

How to apply: when a capability must be callable outside the generic extension workflow, register its tool names under its own intent and `ROUTE_TOOLS` entry; mark `readOnlyHint: true` only on genuinely repeatable reads, because every other tool is reserved once per user turn.