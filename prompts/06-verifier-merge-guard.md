# Step 6: honest GitHub reads, the Verifier and the Merge Guard

Principle for this whole step: **missing evidence blocks.** An error, an empty list, a timeout or a
mismatched commit is never treated as success.

## Part A: no canned data and no swallowed errors in `src/github/gh.ts`

1. `readFile` and `listWorkflowFiles` fall back to `test/fixtures/` for keep-a-changelog when a request
   fails. A live run could then report on canned data. Remove both fallbacks. Nothing in `src/` may
   refer to `test/`; extend `test/noFakesInSrc.test.ts` to check that. Tests that relied on it must use
   `FakeGitHubClient` or inject the fixture themselves.
2. `listWorkflowRuns`, `getRunJobs` and `getJobLog` return an empty result on any error. Only a real 404
   may do that for `getJobLog`; every other error must be thrown after the existing retries.
   `listWorkflowFiles` must throw too.
3. `getRunJobs` reads one page. Read all pages.
4. In `src/crew/canaryWorkflow.ts`, `canary_await_runs` carries on when the completion deadline passes.
   It must fail with a clear message. Also remove the duplicated `workflow completed` ledger entry.

## Part B: Verifier

`brownout verify --migration <file>`, as an Omega workflow with checkpoint and resume, like the
others. Input: a migration result with outcome `done`.

1. Read the fix PR from GitHub. Its head commit is the **fix SHA**. The base commit must match the
   migration result.
2. Create two single-commit branches on top of the fix SHA, `tm/verify/<fixsha7>/<label>`, for the old
   and the new image. Only `runs-on` changes. Open draft PRs against the default branch, because the
   target's CI runs only for those.
3. Wait for the runs to settle and finish, then collect every job.
4. Read the SonarQube gate for the **fix PR** through `api/qualitygates/project_status`, with
   `SONAR_TOKEN`. Accept it only if the analysis is for the fix SHA; wait for it with a deadline. Never
   log the token.
5. Write `runs/<date>/verification-<repo>-<fixsha7>.json`: fix SHA, both commits, every job with its
   conclusion and URL on both images, the gate status with its analysed SHA, and timestamps.

Reuse the branch, PR, polling and collection code in `canaryWorkflow.ts` by extracting shared
functions. Do not copy it: SonarQube allows at most 3% duplicated new lines. Canary behaviour, branch
names and reuse of existing PRs must not change.

## Part C: Merge Guard

`brownout guard --verification <file> --migration <file> --canary <file>`. Deterministic, with no
model call. The decision is a pure function in `src/guard/` that takes the evidence and returns
`{ verdict: "pass" | "review" | "block", checks: [{ id, status, detail }] }`. Reading evidence is
separate from deciding.

Read the real diff between base and fix SHA from GitHub. Do not trust file lists in the result files.

**Block** unless all of these hold:

- The fix PR is still open and its head is exactly the verified fix SHA.
- The set of jobs is not empty, is identical on both images, and includes every job of the original
  canary run. Every one concluded `success` on both images. `skipped`, `neutral`, `cancelled` and
  missing all block.
- The job that originally regressed is present and passed on the new image.
- The SonarQube gate is `OK` for the fix SHA.
- Only files allowed by the existing boundary rules changed; nothing under `.github/`; no test
  removed, skipped or weakened; no downgrade, prerelease or script change; the lockfile audit passes.
  Reuse the rules in `src/boundary/`.
- At most 10 changed files, and at most 400 changed lines outside `package-lock.json`.

**Review** when nothing blocks but an existing rule gives a `tierReason`, such as a major version or a
new dependency. Otherwise **pass**.

Write `runs/<date>/guard-<repo>-<fixsha7>.json` and print a table with one line per check. With
`--comment`, post one receipt comment on the fix PR and update it on later runs. Without the flag, post
nothing. **This step never merges, approves or marks a PR ready**, and contains no code that can.

Exit codes: 0 pass, 2 review, 3 block, 1 error.

## Tests

- Guard: a table of cases for each rule above. They must include: a real forward bump passes; a lazy
  pin of `runs-on` to `ubuntu-24.04` blocks; a downgrade blocks; a deleted or skipped test blocks; a
  missing job, an empty job list and a skipped job each block; a head that moved after verification
  blocks; a gate that is `OK` for another commit blocks; a major bump gives review.
- Verifier with `FakeGitHubClient`: happy path; a failure on the new image; a run that never finishes;
  a GitHub error during collection; kill and resume without opening duplicate PRs.
- Part A: a failing GitHub request throws, and never returns fixture content or an empty list.
- No guard or verifier code calls a merge endpoint or a model provider.

Do not touch `sandbox/`, `docs/`, `runs/` or `test/fixtures/keep-a-changelog*`. Do not weaken, skip or
delete any test. Run `npm run build` once, then stop. Do not run the test suite, do not commit and do
not push. List each change, and say plainly if anything was not done.
