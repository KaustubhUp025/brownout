# Step 18: the night re-checks merged fixes and the healthy control instead of idling

Once every target is handled, a night only logs `cycle.unchanged` (`src/night/run.ts`, in `target()`), hour after hour.
A 6-hour log of that proves little. A real nightly chore would keep checking that what it fixed stays fixed on both
runner images, and that a repo known to be healthy is still healthy (the control). This step adds that recheck. It
costs no model money: it is the existing canary (GitHub Actions on our own forks) run again. Files: `src/night/run.ts`,
`src/night/types.ts`, `src/night/stages.ts`, `src/night/commands.ts`, `src/report/facts.ts`, `src/report/document.ts`,
and the tests named below.

1. **What is re-checked.** At the end of each cycle, after `pollProvenance`, for every target:
   - every fix whose provenance watch is final `merged` (step 16): re-check the branch it merged into (the
     `ready/<label>` base from the provenance), at that branch's current head;
   - the **healthy control**: a target whose last canary stage result has every job `success` on both images and no
     regression. Re-check its `baseRef`.
   Nothing else is re-checked. A target that failed, is quarantined, or has a fix not yet merged is not.
2. **How often.** Each ref is re-checked at most once per slot of `--recheck-hours` (a new night option, default 3,
   must be positive), where `slot = floor((now - night start) / recheckHours)`. The first slot starts at night start, so
   a merged fix gets its first recheck in the first cycle after the merge. Keep, in the target's saved state, the
   last slot checked per ref, so a resumed night does not run a slot twice.
3. **Running it.** Add `recheck(context, ref)` to `NightStages` (`src/night/types.ts`). In `src/night/stages.ts` it runs
   the existing canary workflow on that ref, with the run key `recheck:v1:<repo>:<ref>:<sha7>:<slot>`, so the slot
   gets fresh GitHub runs while a resume inside the same slot finds the saved checkpoint and does not start the runs
   again (as the canary stage already does). It returns `{ ref, sha, jobs: [{ name, fromResult, toResult }], file }`
   and writes its result file through `writeEvidence` like the other stages. No model call, no PR, no Guard.
4. **Recording it.** Append `cycle.recheck { repo, ref, sha, slot, kind: "merged-fix" | "control", jobs, file }`.
   Compare with the same ref's previous recheck in this night. If a job that was `success` on the `to` image is now
   not `success`, also append `recheck.regressed { repo, ref, sha, job, before, after }`. A recheck that throws appends
   `recheck.failed { repo, ref, slot, reason }`. It does **not** make the cycle `failed` or count towards
   `failedInRow`, and the next slot tries again.
5. **Time.** Don't start a recheck when less than 30 minutes are left before the deadline; append `recheck.skipped`
   with the reason. An interrupt (SIGINT, the abort signal) during a recheck behaves as during any stage.
6. **Report.** A "Re-checks" section: one line per ref, giving the number of rechecks, the last result on each image,
   and any `recheck.regressed` as an attention line at the top. Keep the escaping in `src/report/render.ts` unchanged.

Tests (follow `test/night.test.ts`, `test/fakes/nightScenario.ts` and `test/fixtures/runNightChild.ts`; the fake
`recheck` must be counted so tests can assert how often it ran):
- a night with one merged fix and one healthy control: in slot 0, each is re-checked exactly once, even across
  several cycles in the same slot; in slot 1 (advance the fake clock past `recheckHours`), each is re-checked once more;
- a target with an unmerged fix, a failed target, and a both-fail target are never re-checked;
- a recheck where a job turns from `success` to `failure` on the `to` image appends `recheck.regressed`, and the report
  shows it in the attention line;
- a recheck that throws appends `recheck.failed`, the cycle outcome is not `failed`, and the next slot runs it again;
- less than 30 minutes left: `recheck.skipped`, and no recheck runs;
- a SIGKILL during a recheck (the child fixture), then a resume: the same slot is not run twice (the fake counts one
  start for that run key), and no duplicate branches or PRs are created;
- `--recheck-hours 0` or a non-number is refused, like the other night options.
Assert real effects: the counts of fake recheck runs, the ledger events and their fields, and the report text, not only
that something did not throw. Do not loosen the no-merge safety tests in `test/noFakesInSrc.test.ts`. Don't use
`.sort()` without a compare function (SonarQube S2871); keep every function under SonarQube's cognitive complexity
limit (15). Don't run vitest; you may run `npx tsc --noEmit`. No commit or push.
