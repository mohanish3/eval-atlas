---
name: author-agent-evals
description: Create, port, validate, and smoke-test agent evaluation suites for Eval Atlas, including model prompts, tool fixtures, memory workflows, and outcome graders. Use when adding or updating eval definitions in an evaluation repository.
---

# Author agent evals

1. Ask what behavior or state should be observable. Use `regression` for a known failure that should stay fixed and `capability` for a behavior whose reliability is being measured. Give every task a stable ID, clear input, and checkable success criteria.
2. Run `npm run evals -- new <suite-id> <suite.json>` from the Eval Atlas checkout. Write private fixtures and runs to the user's private eval checkout. Use [the suite format](../../../docs/agent-evals.md) for fields and examples.
3. Prefer code checks for facts, tool observations, and durable outcome state. Give independent checks their own weights, mark essential state checks required, and reserve model or human rubrics for judgment calls. Keep expected answers, grading rubrics, and references out of the target's messages. Supply inert fixtures for tools. Use a reviewed local adapter and isolated scratch state for memory or filesystem tests.
4. Validate with `npm run evals -- validate <suite.json>`. Run a focused positive and negative control or replay existing labeled evidence before expanding. Inspect the trial transcript, final outcome, grader details, and coverage. Treat `error` and `ungraded` as incomplete evidence.
5. When porting, keep case IDs, input ordering, tool fixtures, and grading criteria. Record source provenance and any grading or harness differences. Keep raw transcripts, credentials, and private input out of the public framework repository.
