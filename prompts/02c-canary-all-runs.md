# Build step 2c: the Canary must track EVERY workflow run (bug found in live verification)

Read `prompts/00-brief.md`, then do `prompts/02b-gate-fix.md` (the SonarQube path-traversal fix and
the `any` cleanup) in this same session. Then fix this bug.

## Bug (verified against the GitHub API, not a guess)
In the live run, `canary_await_runs` in `src/crew/canaryWorkflow.ts` (around lines 251–256) keeps
only `listWorkflowRuns(...)[0]` per lane. A push of the canary commit triggers **every** workflow
that matches, so the real head SHAs have two runs each:

| lane | run | workflow | result |
|---|---|---|---|
| canary 65b86bb | 50267320903 | CSS Lint | success |
| canary 65b86bb | 50267321227 | CI checks | failure: `axe` failed at "Install Playwright Chromium", `test (3.3)` success |
| control 012702f | 50267330346 | CSS Lint | success |
| control 012702f | 50267330276 | CI checks | success: `axe` success, `test (3.3)` success |

Brownout picked only "CSS Lint", reported a single `stylelint PASS` row, and missed the real
environment regression. The tests passed only because the fake client returns one run per commit.
Your earlier summary called this "verified". In future, compare the live result against the
expected outcome and say so plainly when they differ.

## Fix
1. **Track the set of runs per lane, not one run.**
   - A run counts if it is on the lane's head SHA and its event is `pull_request` (or `push` on
     that branch).
   - Because runs appear at different times, the set is **settled** only once it has not changed
     for a configurable settle window (default 90 s, at least 2 consecutive polls).
   - Checkpoint the growing list of run ids (with workflow names) **before** polling any of them
     for completion, so a resume keeps polling the same set.
   - Then poll until every run in the set is completed, or the timeout.
2. **Collect jobs across all runs.**
   - Match jobs between lanes by `(workflow name, job name)`.
   - The results table and JSON include the workflow name on every row.
   - A job present in only one lane is reported as `missing-in-<lane>`, not dropped.
3. **Version the run key** (`canary:v2:<repo>:<sha7>:<from>-><to>`) so the stale v1 checkpoint from
   the buggy run is not resumed. Do not delete anything under `runs/`; those are real logs.
4. **Tests.** Make the fake client support several runs per SHA, appearing at different times, with
   mixed outcomes. Reproduce the table above exactly (same workflow names, jobs and conclusions)
   and assert that the verdict is `axe: environment-regression`, `test (3.3): pass`,
   `stylelint: pass`. Keep the pull-the-plug test; it must also cover a kill during the settle
   window.
5. **Live.**
   - Run `npx tsx src/cli.ts canary --repo KaustubhUp025/keep-a-changelog --to ubuntu-26.04
     --from ubuntu-24.04`. It must reuse the existing branches and PRs #3/#4 (same base SHA), pick
     up all four existing runs, and produce the real verdicts.
   - Run it a second time to show `resume.reused` and that nothing new was created.
   - Compare the result with the table above and state whether it matches.

Done when `npm run build` and `npm test` pass, the live run matches the real data, and the scout
still ranks `axe` HIGH. Do not commit. Summarize, including any mismatch.
