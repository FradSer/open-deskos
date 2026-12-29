# SAG2 verification

The [memory contract](CONTRACT.md#sag2-memory) describes the private database and the original conversation evidence.
Get `longmemeval_s_cleaned.json` from the [LongMemEval dataset release](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned).
Run the test from the Personal Agent directory.

```sh
pnpm test:memory:live --dataset=/absolute/longmemeval_s_cleaned.json --question=aae3761f
```

The test checks note creation, search, replacement, removal and restart in a temporary SQLite database.
It removes the test state after the run.
The test reads all original sessions for one public question.
It gives each session an opaque identifier before it searches the original passages.
It uses reference labels only after retrieval.
The report gives the statement count, recall time and reference session coverage.

Pass `--answer-model=provider/id` to select an authenticated Pi model.
The answer deadline defaults to 45000 milliseconds.
Use `--answer-timeout-ms` to set a limit from 1000 to 180000 milliseconds for the selected model.
The report records that limit in `timeoutMs`.
The [reader](../scripts/history-eval-durable.mjs) opens an isolated Durable session.
The reader uses the resident evidence projection, history instructions, and bounded `history_search` tool.
Only the scorer can read the reference answer.
For a short test, use `longmemeval_oracle.json` from the same release.
This subset excludes unrelated sessions and cannot measure full-bank retrieval.
The reader requests one JSON object with an `answer` field.
This format lets the test detect a partial reply even when the provider reports a normal stop.
The local report includes the reference answer, the reply time, and the answer if available.
Keep this report private.

## Read the result

Check `recalledReferenceSources` against `referenceSources` for the initial retrieval.
One quotation from a session counts toward coverage. The reader can still miss a required fact from that session.
Compare `recalledLabeledReferenceSources` with `labeledReferenceSources` to check quotations from messages that have an answer label.
Each matching quotation must come from the same speaker in that session.
A matching excerpt can omit part of the answer.
Check `turns` for each stream status, Pi stop reason, tool call count, and available output token count.
The test exits with an error if the final turn has no valid answer.
Use `answerStatus` to identify a truncated stream, an output limit, an unfinished tool request, or an incomplete answer.

The value `complete` confirms only that the reader received a complete answer field.
The `correctness` field gives `exact_match` for matching text or the exact decimal form of a safe integer.
A failed generation gives `not_scored`.
For `needs_review`, compare the answer and the reference before you record a result.
For totals, check each completed event and exclude planned events.
