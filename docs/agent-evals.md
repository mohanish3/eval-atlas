# Agent evals

Eval Atlas includes a local CLI harness for suites with multiple trials, tool trajectories, and environment outcomes. Its design follows [Anthropic's agent eval guide](https://www.anthropic.com/research/demystifying-evals-for-ai-agents). Each trial has fresh scratch space and separately records the transcript, outcome, and grader checks. Use the browser app for its existing spreadsheet and dashboard workflows.

## Quick start

Use Node.js 20 or later. These commands require no npm install or database.

```sh
npm run evals -- new demo ../private-evals/suites/demo.json
npm run evals -- validate ../private-evals/suites/demo.json
npm run evals -- run ../private-evals/suites/demo.json --model swift \
  --trials 3 --k 2 --out ../private-evals/eval-runs/demo-swift.json
```

The default model endpoint is `http://127.0.0.1:8090/v1`. Set `EVAL_ATLAS_API_KEY` if the endpoint requires authentication. Use `--base-url` or `EVAL_ATLAS_BASE_URL` to select another OpenAI-compatible endpoint. Remote HTTPS requires the explicit `--allow-remote` flag and sends the selected input or judging evidence to that endpoint. Private suites and transcripts belong in a separately verified private repository or local directory.

Use the repo's `$author-agent-evals` skill when writing or porting cases. Add `--task <id>` for a focused check. Scores below threshold are evaluation results. Exit code 2 means some trials were ungraded or had runtime errors. The adjacent `.jsonl` journal records completed trial evidence as it is produced, and the JSON report contains the rollup.

## Suite format

- `schemaVersion` is `1`. The suite declares an `id`, `kind` (`capability` or `regression`), a positive `trials` count, and `tasks`.
- Each task specifies an `id`, `description`, `adapter`, `input`, and `graders`. IDs are stable within the suite. Optional `provenance` and `reference` fields can document the source and calibration answer.
- The `chat` adapter accepts ordered `messages`, `settings`, optional OpenAI-format `tools`, and `maxTurns` and `maxToolCalls`. `settings.max_tokens` is the shared generation budget across turns. Supply static mock responses by tool name in `fixtures`, or `fixtureSteps` with `id`, `tool`, `args`, `result`, and optional `after` and `repeat`. These tools operate on fixture data. Stateful progress is reflected in `outcome.completedSteps` and `outcome.invalidCalls`.
- `json-equals` checks a typed value in the final answer. `state-equals` checks data reported by the environment adapter. Both take `expected` and an optional string-key `path`. Omit `path` to check the whole object. `text` takes `match` (`equals`, `contains`, or `excludes`) and `expected`. `tool-call` checks `name` and optionally exact `arguments`.
- `model-rubric` takes `rubric`, optional `reference`, and `scope` (`answer`, `outcome`, or `transcript`, the default). Enable judging explicitly with `--judge <model>`. `human-rubric` reads `{taskId, trial, graderId, score, detail?}` rows from `--human-grades`. Missing judgments remain ungraded.
- Checks can set `weight` and `required: true`. A required check with zero weight gates pass/fail without changing partial credit. The task passes at its weighted `threshold` (default `1`) and when all required checks earn full credit. Missing judgments or infrastructure errors are counted separately from behavior failures.
- `passAtK` estimates at least one pass from `k` independent trials. `passAllK` estimates all `k` passing. Both use only tasks with `k` or more fully graded trials. The report includes coverage and mean weighted score.

## Local adapters and historical runs

An explicit `--adapter-file <trusted-module.mjs>` can export `adapters`, a map of adapter IDs to functions taking `(input, { suiteId, taskId, trial, model, scratch })` and returning `{ answer, transcript, outcome?, metrics? }`. Use `outcome` for observed files, database rows, or other state. The target receives `input` alone. The optional `grade(grader, task, record)` export handles `type: "adapter"` checks and returns a score in `[0,1]`, `null`, or `{score, detail}`. Keep adapter code reviewed and use the platform's sandbox for any untrusted candidate execution. Scratch isolation is per trial.

Use `--replay <records.json>` with rows containing `taskId`, `trial`, `answer`, `transcript`, and optional `model`, `outcome`, `metrics`, or `error` to grade existing evidence without calling the target. Use the original trial count or pass `--trials`. Record how the original environment and settings differ from a fresh run.

## Comparing two runs

Use the `compare` subcommand to diff two Eval Atlas report JSONs without re-running any suite:

```sh
npm run evals -- compare run-a.json run-b.json --out comparison.json --fail-on-regression
```

The command prints a readable per-task transition table (both pass, both fail, A-only pass, B-only pass, missing) and rollup deltas for meanScore, passAtK, and passAllK. Deltas follow the same eligibility rules as `summarize()`: a task counts toward pass@k/passAllK only when all its trials are graded. Fully ungraded or error tasks are never counted as regressions or improvements.

Flags:
- `--out <file>` writes the full comparison as machine-readable JSON while stdout stays readable.
- `--fail-on-regression` exits non-zero when any task passes in A and fails in B. Missing or ungraded rows are not regressions. Exit 0 when only improvements or no change occur. Comparing a report with itself yields zero deltas and exit 0.
