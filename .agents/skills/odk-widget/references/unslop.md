# Unslop for interface copy

Use this review after drafting interface copy and before package assembly.
This review includes text from the `unslop` 2.3.0 entry and core contract by claytonkim.
See the [source and license](../vendor/unslop/LICENSE) for the bundled text and scripts.

## Review rules

> Audit first.

> Quote the smallest defective span and explain the contextual defect: formulaic
> framing, empty or inflated abstraction, unsupported rhetorical certainty,
> opaque or mixed metaphor, misleading heading, needless repetition, or clear
> internal contradiction or ambiguity.

> A scanner match alone never authorizes an edit. Protect literal, domain-valid,
> quoted, attributed, accurately caveated, or genre-natural uses.

> Edit only sentences with confirmed findings, using the smallest repair. Copy
> every other sentence byte-for-byte in its original order and paragraph. With no
> findings, return the source exactly.

> Preserve facts, quantities, dates, names, quotations, citations, code, units,
> scope, uncertainty, attribution, register, and meaning.

## Check the draft

Use the interface copy scope in `runtime/shell/docs/USER_APPLICATIONS.md`.
Keep authored copy in temporary UTF-8 files for the checks.
Group the copy by language.
Run the bundled phrase scan for English copy from the project checkout.
In Hosted Pi, run the commands with `coding_check`.

```sh
uv run --offline --no-project python -B -X utf8 .agents/skills/odk-widget/vendor/unslop/banned_phrase_scan.py /absolute/copy.txt
```

Read the JSON findings.
An exit code of `1` with findings calls for contextual review.
If the scanner declines the input, record the reason.
Review non-English copy directly in its intended language.
Review short labels in context.
Check the source state, supported action, visible label, and accessible name.
Confirm the wording in the rendered preview after assembly.

If you change copy, scan the revised English copy again.
Compare the original and revised text with the bundled preservation check.

```sh
uv run --offline --no-project python -B -X utf8 .agents/skills/odk-widget/vendor/unslop/validate_preservation.py /absolute/before.txt /absolute/after.txt
```

Inspect warnings for changes to meaning.
Repair lost facts or changed source states before assembly.
Record the applicable check results and confirmed changes in the task.
If required evidence is missing, leave the draft pending copy review.
