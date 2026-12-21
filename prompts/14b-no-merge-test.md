# Step 14b: keep the no-merge safety test strict after the Guard learned to arm

Step 14 (`prompts/14-arm-not-merge.md`) changed a rule on purpose: the Guard may now ARM GitHub auto-merge, but
nothing may ever merge. The safety test "no verifier or guard code can merge, approve or ready a PR, or calls a
model" in `test/noFakesInSrc.test.ts` now fails on `src/guard/arm.ts`. Update that one test so it stays at least
as strict everywhere else:

1. Every file under `src/guard` and `src/verifier`, `src/crew/verifierWorkflow.ts` and `src/crew/laneRuns.ts` still
   must not match the old patterns, except that `src/guard/arm.ts` alone may mention `AutoMerge` and
   `ReadyForReview`.
2. No file anywhere under `src` may contain a merge call: the REST paths `/merge` or `/merges`, the GraphQL
   mutation `mergePullRequest`, or `gh pr merge` without `--auto`.
3. In `src/github/gh.ts` the only GraphQL mutations are `markPullRequestReadyForReview` and
   `enablePullRequestAutoMerge`.
4. `enableAutoMerge` and `markReadyForReview` are called only from `src/guard/arm.ts`.

Also make sure `test/armGuard.test.ts`, `test/twoKeys.test.ts`, `test/readySetup.test.ts`,
`test/migrator.test.ts` and `test/pin.test.ts` cover everything listed under "Tests" in
`prompts/14-arm-not-merge.md`; add what is missing.

Do NOT run vitest or any other long shell command: this machine is short of memory, and I run the tests myself.
You may run `npx tsc --noEmit`. No commit or push.
