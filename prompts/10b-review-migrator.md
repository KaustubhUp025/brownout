# Step 10b: fixes from an outside review, part 2 (migrator, verifier, output files)

Fix exactly these, each with a test that fails without the fix. Keep functions small; the SonarQube
gate (duplication, complexity) must stay green.

1. **Too many paid agent runs, and lost costs.** `--max-attempts N` means N extra attempts after the
   first, so 0 means exactly one run. Today the retries in `executeTirionSubagentAttempt` (exit 75) and
   the boundary retries in `migratorWorkflow.ts` multiply: N = 2 can start 7 agent runs. Make N one
   shared limit: at most N + 1 agent runs in one migration, whatever the reasons for retrying. The
   result, the ledger's `run_tirion completed` record and the pull request text must show the sum of
   the cost of all runs of this migration. `night/cost.ts` already adds up `tirion.finished` records:
   do not count anything twice there.
2. **A crash while saving the patch loses the checkpoint.** `migrator_save_patch` saves its own data
   under `runKey`, the key of Omega's checkpoint, and each overwrites the other. Remove that: no tool
   may write to `runKey`. Remove the reuse checks on `runKey` that can never be true then. Instead make
   `save_patch` safe to repeat: first put the clean clone back on its fix branch at `baseSha`, then apply
   the approved change set and commit. Test: the process dies after the commit and before the next
   checkpoint; resuming gives one commit on `baseSha` with the right files, pushes it, opens one pull
   request and does not run the agent again.
3. **No paid run for a diagnosis that can only end in needs-human.** `unusableReason` must also stop a
   diagnosis whose fix surface has no item of kind `dependency`, with the same reason text as
   `needsHumanReason` gives, before any sandbox or model call.
4. **One SonarQube hiccup fails `verify`.** In `src/verifier/sonar.ts`, `waitForGate` must keep polling
   through a network error, a request timeout, HTTP 429 or 5xx, and a gate that is not there yet (404),
   until its deadline. The final error names the last problem. HTTP 401 and 403 still fail at once.
   None of these may ever count as a passed gate.
5. **Local paths in result files.** `scout-*.json` (`manifestPath`) and `diagnosis-*.json`
   (`canaryResultPath`) contain absolute paths. Write them relative to the working directory, with `/`,
   and hide a path outside it with the existing helper. Reading such a file back, and an older file with an
   absolute path, must still work.
6. **Wrong words in the fix pull request.** It says "eligible for automated merge", but Brownout never
   merges. Say that a person must merge it. In that text, make `@name` from logs or the agent's summary
   harmless the same way `src/guard/run.ts` does, sharing one helper.
7. **Too much output is not a timeout.** In `src/util/exec.ts`, Node also sets `killed` when a command
   exceeds `maxBuffer` (`err.code` is then `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`). Report
   `CommandTimeoutError` only for a real timeout, and keep the original error otherwise.

Run `npx tsc --noEmit` and only the test files you changed (`npx vitest run <files> --maxWorkers=1`),
then stop. Do not change files under `test/fixtures/keep-a-changelog*`, `runs/`, `docs/` or
`.github/`. Do not commit or push.
