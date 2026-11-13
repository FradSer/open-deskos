---
name: "open-deskos-agent-browser-cli-json-contract.md"
description: "agent-browser CLI: every command accepts `--json` and prints `{success,data,error}`, but failures still exit 0 (unknown ref, unresolvable host, unknown subcommand), `--max-output` had no effect under `--json`, and `--content-boundaries` adds a `_boundary {nonce,origin}` sibling or nonce-bearing page-content markers in text output."
type: project
---
With `--json` the CLI prints one document with top-level `success`, `data` and `error` fields; `open --json` reports `url`, `title`, `targetId` and a `lifecycle` object inside `data`, and `read --json` reports `content`, `url`, `finalUrl`, `truncated`, `source` and `contentType`.

Exit status does not report CLI failure: an unknown ref returned success false with data null and the error `Unknown ref: e999`, an unresolvable host returned `Navigation failed: net::ERR_NAME_NOT_RESOLVED`, and an unknown subcommand printed plain `Unknown command: bogus-command` — each exited 0, so a caller must parse `success`/`error` and treat non-JSON output as failure.

Under `--json`, `--max-output` did not bound the reading: `read --json --max-output 150` reported `truncated: False` with 917 characters of content, whereas `read --max-output 200` without `--json` truncated the text and appended `[truncated: showing 200 of 917 chars. Use --max-output to adjust]`; a caller that needs a bound must truncate the returned content itself.

`--content-boundaries` behaves differently per output mode: with `--json` it adds a sibling `_boundary` object carrying `nonce` and `origin` next to `data` without changing the payload, while in text mode it wraps the content between `--- AGENT_BROWSER_PAGE_CONTENT nonce=… origin=… ---` and `--- END_AGENT_BROWSER_PAGE_CONTENT nonce=… ---` lines.

How to apply: parse the JSON envelope instead of the process exit code, do not rely on `--max-output` to bound a `--json` reading, and keep the returned nonce and origin with the page text so the content stays labelled by provenance.