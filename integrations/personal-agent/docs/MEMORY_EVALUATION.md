# SAG2 verification

The [memory contract](CONTRACT.md#sag2-memory) describes the private database and the original conversation evidence.
Get `longmemeval_s_cleaned.json` from the [LongMemEval dataset release](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned).
Run the local replay from the Personal Agent directory.

```sh
pnpm test:memory:live --dataset=/absolute/longmemeval_s_cleaned.json --all
```

Use `--all` for local retrieval across the complete question bank.
This mode rejects an answer model.
It prints one JSON record for each question and a summary with the median and 95th percentile retrieval times.
A question with no retrieved statements still counts in the summary.

Use `--question` to select one question.

```sh
pnpm test:memory:live --dataset=/absolute/longmemeval_s_cleaned.json --question=aae3761f
```

The test checks note creation, search, replacement, removal and restart in a temporary SQLite database.
It removes the test state after the run.
The test reads all original sessions for each selected question.
It gives each session an opaque identifier before it searches the original passages.
The reader excludes exchanges that exceed the resident limit of 32 KiB for both messages together.
It uses reference labels only after retrieval.
The report gives the statement count, recall time and reference session coverage.

Pass `--answer-model=provider/id` to select an authenticated Pi model.
The answer deadline defaults to 45000 milliseconds.
Use `--answer-timeout-ms` to set a limit from 1000 to 180000 milliseconds for the selected model.
The report records that limit in `timeoutMs`.

To request a strict JSON Schema, set `ODK_PI_JSON_SCHEMA_MODEL` to the exact `provider/id` from `--answer-model`.
Use this option only if the provider supports structured responses with `openai-completions` or `openai-responses`.
The single-question report includes `jsonSchema` set to `true` only when the selected model and API meet these conditions.
The host still checks the reply before it assigns a score.

The [reader](../scripts/history-eval-durable.mjs) opens an isolated Durable session.
The reader uses the resident evidence projection, history instructions, and bounded `history_search` tool.
Only the scorer can read the reference answer.
For a short test, use `longmemeval_oracle.json` from the same release.
This subset excludes unrelated sessions and cannot measure full-bank retrieval.
The reader requests one flat JSON object with only the `answer` field.
Use a nonempty string for the answer, including a numeric result.
With an active schema, the reader omits the format example after the question.
This format lets the test detect a partial reply even when the provider reports a normal stop.
The local report includes the reference answer, the reply time, and the answer if available.
Keep this report private.

## Read the result

Check `recalledReferenceSources` against `referenceSources` for the initial retrieval.
One quotation from a session counts toward coverage. The reader can still miss a required fact from that session.
Compare `recalledLabeledReferenceSources` with `labeledReferenceSources` to check quotations from messages that have an answer label.
The evaluator checks the session, the speaker and the original message index for each quotation.
Identical text from a different message does not count.
The model receives no message indices or reference labels.
A matching excerpt can omit part of the answer.
For the full bank, compare `completeSessionRecall` and `someSessionRecall` with `questionsWithReferences`.
Questions without reference sessions count toward `questions` and latency only.
Compare `completeLabelRecall` with `fullyLabeled`.
Only questions with labels for every reference session qualify for this second comparison.
For complete coverage, the reader must quote at least one labeled message from each reference session.
Each session counts once, even if several messages have labels.

With an answer model, `afterSearch` measures coverage across the preview and all subsequent search results.
Its `searches` count includes empty searches.
Its `addedStatements` count excludes repeated quotations.
Check `turns` for each stream status, Pi stop reason, tool call count, and available output token count.
The test exits with an error if the final turn has no valid answer.
Use `answerStatus` to identify a truncated stream, an output limit, an unfinished tool request, or an incomplete answer.
For an incomplete answer, `answerFormatError` identifies invalid JSON, extra or duplicate fields, a wrong type, or missing text.
The category `nested_answer` means that the entire string contains another JSON object with only the `answer` field.
The evaluator rejects this reply without extracting or scoring the inner value.
The error category contains no reply text or provider field names.
A format failure does not trigger another model request.

The value `complete` confirms only that the reader received a complete answer field.
The `correctness` field gives `exact_match` for matching text or the exact decimal form of a safe integer.
A failed generation gives `not_scored`.
For `needs_review`, compare the answer and the reference before you record a result.
For totals, check each completed event and exclude planned events.

When two passages may describe the same event, compare the participants, objects, dates and state.
Keep the original reference score.
Record any disputed event count separately.

## Compare retrieval changes

Record the dataset revision and the code revision.
Reserve an independent set of conversations before you adjust the ranking.
Use the same dated sources, privacy filters and [history limits](../src/history-evidence.mjs) for each version.
Measure gains and losses on the same questions.
Report the median and 95th percentile retrieval times.
Report initial coverage, cumulative coverage and answer quality separately.
Keep the first answer when you retry a failed request.
Run the [history tests](../tests/history-evidence.test.mjs) to check withdrawal and reset behavior.

## Limit retrieval to the question time

The default replay includes sessions after the question.
Add `--as-of-question` to `--all` or `--question` for a separate comparison.

```sh
pnpm test:memory:live --dataset=/absolute/longmemeval_s_cleaned.json --all --as-of-question
```

The test checks all selected dates before it reports results.
The preview and subsequent searches include only sessions from the question minute or earlier.
The evaluator keeps the original session numbers, reference counts and labels.
If all sessions occur later, the question still counts and has zero hits.

In this mode, `asOfQuestion` is `true`.
The `sessions` and `statements` counts include only the available data.
The fields `excludedSessions` and `excludedReferenceSources` count later sessions and later reference sessions.
The summary gives both totals across the selected questions.
Compare `questionsWithExcludedSessions` and `questionsWithExcludedReferences` to see how many questions lost history or reference evidence.
