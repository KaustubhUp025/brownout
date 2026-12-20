# Step 11c: finish the supervisor

Step 11b (`prompts/11b-supervisor.md`) stopped at its time limit. Finish it. What is there is good; keep its
structure. Work in this order, and run the tests of each part before the next one.

1. **A correction to the 11b spec.** An edit under `.github/` must not end the fix at once. It is a `boundary`
   failure: correct it and run again, as before step 11. Only when the supervisor stops (no run left, same
   failure twice, or the budget) and the last run's work still needs a person, return that result as
   `needs-human`, with nothing committed or pushed, instead of throwing. At most 10 violations go into the facts.
2. **Old tests.** The failures of the last full run are in `.brownout-state/step-11b-failures.txt`; fix every one,
   in the code if the code is wrong and in the test only if step 11b changed what is right. `migrator.test.ts`: the exit-75 test of `runTirionSubagent` becomes a test that it makes
   exactly one run; the retry is tested through the supervisor with an injected `wait`.
   "all retries share one limit" gets an injected `wait` and should need no other change. `realRepo.test.ts`,
   exit code 1: now two runs, then a stop, because the same failure came twice. Pass a `wait` in every test
   that can meet exit 75, so no test really waits.
3. **`night/cost.ts`.** Count each agent run by itself: pair `tirion.started` with `tirion.finished` by `runId`
   and `attempt`. Reported cost if above zero, else `assumedCostMicros`, else $0.05 (also for a run that never
   finished). `recordedUsd` holds reported money only, `countedUsd` all of it, `unknownRuns` the runs without a
   reported cost. Adapt its users and tests.
4. **The question to the model**, item 5 of 11b, with everything it asks for: `askForHint` in its own file,
   sharing the provider setup with `src/diagnoser/llmFallback.ts` through one helper; `markAsked` before the
   call; `llm.call` records, so that the night counts it; `mayPay` before it; `askedModel` in the ledger; the
   hint in the task text only. Let tests inject the provider. Without a key, go on without a hint.
5. **Task text.** Build the two example commands from the fix surface's dependency and `candidateVersion` when
   both pass `validateComponent` and a plain version check; otherwise keep the fixed examples.
6. **All tests listed in 11b**, including the rule test for `entrypoint.sh`, the redaction test for a
   `permission_fail` report that keeps its command, and the Docker test with five stopped runs.
7. Fix the indentation of the `mayPay` and `wait` lines in `migratorWorkflow.ts`.

Keep functions small; the SonarQube gate (duplication, complexity, reliability) must stay green. No test code
in `src/`. Run `npx tsc --noEmit` and the test files you changed (`npx vitest run <files> --maxWorkers=1`).
Docker tests cannot run here; say so. Do not change `.github/`, `runs/`, `docs/` or
`test/fixtures/keep-a-changelog*`. Do not commit or push. If time runs short, finish a part completely and
say which parts are left.
