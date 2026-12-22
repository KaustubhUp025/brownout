# Step 15: a fail-closed Guard status: pending first, arm while pending, then success

A real run on 2026-12-22 (keep-a-changelog PR #8): the Guard passed, the SonarQube gate was green, but GitHub refused
`enablePullRequestAutoMerge` with "Pull request is in clean status", because every required check was already green.
The PR stayed open and unmerged. GitHub accepts arming only while the PR cannot merge yet, so the Guard now holds its
own required status at `pending` while it decides and arms, and turns it green last. Files: `src/github/gh.ts`,
`src/guard/arm.ts`, `src/guard/run.ts`, `test/fakes/FakeGitHubClient.ts`, and the tests named below.

1. **Status states and disarming in the client.** `CommitStatusInput.state` (`src/github/gh.ts`) becomes
   `"pending" | "success" | "failure" | "error"`. Add `disableAutoMerge(repo, prNumber)` to `GitHubClient`, calling the
   GraphQL mutation `disablePullRequestAutoMerge(input: { pullRequestId: $id })` through the existing `graphql` and
   `nodeId` helpers. The fake (`test/fakes/FakeGitHubClient.ts`) records `disableAutoMerge <repo> <n>` in `writes`,
   keeps a `disarmed` list like `armed`, and sets `pr.autoMerge = false`.
2. **Pending before the checks.** In `runGuard` (`src/guard/run.ts`), right after the ledger is opened and before
   `readGuardEvidence`, post `brownout/guard` = `pending` on the fix SHA ("Merge Guard running 14 checks", target
   URL = the PR) and append the ledger event `guard.status` with `state: "pending"`. If anything throws after pending
   was posted (evidence, decide, arming, writing the record), run the failure path of item 4 with the description
   `Merge Guard ERROR: <short reason>` and state `error`, then rethrow. A throw before pending was posted changes nothing on GitHub.
3. **On a pass** (`src/guard/arm.ts`), in this order, while `brownout/guard` is still pending:
   1. read the PR; if the base is not a `ready/` branch, the PR is not open, or the head is not `record.fixSha`, it is
      **not armed** (go to step 3.4) and a draft PR is **not** marked ready;
   2. mark a draft ready, then `enableAutoMerge(repo, pr, record.fixSha)`;
   3. read the PR again; only if `autoMerge` is true is it armed. GitHub documents no guarantee that `auto_merge` is
      set at once, so read up to 5 times, 2 seconds apart, through an injectable `sleep` (tests pass a no-op; no real
      timers in tests). Then post `brownout/guard` = `success` (the current description) and append `guard.armed`
      (armed, with the number of reads) and `guard.status` (success). Never post success before this confirmation;
   4. **pass but not armed** (step 3.1, a refused or thrown arming call, or `autoMerge` still false): post
      `brownout/guard` = `error` with the description `PASS_NOT_ARMED: <reason>` (at most 139 characters), and post a
      second, non-required status `brownout/verdict` = `success` with the description of `guardStatus(record)`, so the
      verdict is reported honestly while nothing can merge. Append `guard.armed` (not_armed, with the reason) and
      `guard.status` for both statuses. Export `VERDICT_CONTEXT = "brownout/verdict"` next to `GUARD_CONTEXT` in `src/github/ready.ts`; it is never added to the ruleset.
4. **On review or block, and on any exception after pending:** post `brownout/guard` = `failure` (`error` for an
   exception) **first**, then read the PR; if `autoMerge` is true (armed by this run or an earlier one) call
   `disableAutoMerge` and append `guard.disarmed`. A failure of the disarm call is recorded in the ledger and the record
   (`disarmError`), and does not hide the original verdict or exception. Never arm on this path.
5. **Record and output.** `GuardRecord` keeps `status` (the final `brownout/guard` status), and adds
   `verdictStatus?` and `disarmed?: boolean`. `renderTable` prints the final state, armed or the PASS_NOT_ARMED reason,
   and "auto-merge disabled" when it disarmed. `armIfPassed` and `guardStatus` stay exported (used by
   `test/readySetup.test.ts`); split the code into small functions so no function exceeds SonarQube's cognitive
   complexity limit (15).
6. **Safety test.** In `test/noFakesInSrc.test.ts` the only GraphQL mutations in `src/github/gh.ts` become
   `disablePullRequestAutoMerge`, `enablePullRequestAutoMerge` and `markPullRequestReadyForReview`, and
   `disableAutoMerge` joins `enableAutoMerge` and `markReadyForReview` as callable only from `src/guard/arm.ts`. Change
   nothing else in that file.

Tests: in `test/armGuard.test.ts` (it runs the real verifier and Guard against `test/fakes/FakeGitHubClient.ts` and
`test/fakes/verifierScenario.ts`; `test/guard.test.ts` covers `decide` only, so leave it alone unless a type changes;
keep `test/readySetup.test.ts` passing), assert with the order of `gh.writes`:
- a pass on a `ready/` base: `createCommitStatus … brownout/guard pending` → `markReadyForReview` →
  `enableAutoMerge` → `createCommitStatus … brownout/guard success`, and arming happens before any success status;
- a pass on a default-branch base: pending → `error` (PASS_NOT_ARMED, names the base) plus `brownout/verdict success`;
  no `markReadyForReview`, no `enableAutoMerge`; the PR stays a draft;
- GitHub refuses arming, or `autoMerge` stays false after 5 reads: pending → `error` PASS_NOT_ARMED, never `success`;
- `autoMerge` false on the first read and true on the third: armed, then `success`;
- a block: pending → `failure`, never armed; and a PR armed by an earlier run is disarmed after the failure is posted;
- an exception after pending (make `getPullRequest` or the evidence read throw): `error` is posted, an armed PR is
  disarmed, and `runGuard` rejects with the original error;
- the ledger has `guard.status` for pending and for the final state, `guard.armed`, and `guard.disarmed` when it disarmed.
Update the `merges()` helper in `test/armGuard.test.ts` so it also excludes `disableAutoMerge`, and keep asserting that no
real merge call is made. Don't loosen the no-merge safety tests in `test/noFakesInSrc.test.ts` beyond item 6. Don't use
`.sort()` without a compare function (SonarQube S2871). Don't run vitest; you may run `npx tsc --noEmit`. No commit or push.
