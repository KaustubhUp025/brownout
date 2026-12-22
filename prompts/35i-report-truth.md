# Step 35i: two things the night report says wrongly

Night `20261222T142613Z-4597` ended with two misleading lines in its report. Lane A agreed to changes in `src/report/**`.

**Write the first change within your first 6 requests.** Read `src/report/document.ts` lines 30 to 110 and `armState`,
`MergedProvenance` and `Provenance` in `src/guard/provenance.ts`, `uncoveredJobs` in `src/report/facts.ts`,
`src/canary/canary.ts` lines 1 to 60, and in `test/report.test.ts` how the tests of merged and armed fixes are set up.

1. **The first line says a merged pull request "is waiting for your review".** For a Guard `pass`, the note of
   `attentionLine` must follow what the report knows, as `armState` does:
   - `result.fix` says `merged`: no note at all. The merge itself stays described under the target;
   - `record.armed === true` and not merged: "the fix pull request for <repo> is armed and GitHub has not merged it yet";
     when the merge state is `unknown` or was not read: "the fix pull request for <repo> is armed; its merge state was not
     read from GitHub";
   - not armed: the text of today, "is waiting for your review".
   A `merged` record whose head does not match or whose fork main moved must still get a note: "the merge of the fix for
   <repo> needs a look". The notes for `review` and `block` do not change.
2. **A target whose jobs fail on both images reads "Regressed jobs: none".** That hides that nothing was judged. In
   `regressions`, after the existing lines, add one item for each canary job whose verdict is neither `pass` nor
   `environment-regression`: "Not judged: <workflow> / <job>: <verdict>", then links to both runs as for a regressed job.
   For a job that failed on both sides also name both failed steps, "not recorded" when missing. When both are recorded and
   differ, add: "The failed steps differ, so a problem of the new image may be hidden here."
   When there is such a job and no regressed one, the existing line reads "Regressed jobs: none among the judged jobs."
   followed by the same detail as today. The section "Not covered" stays as it is.

All text goes through the existing escaping. The Slack summary uses the same first line, so it changes with it.

Tests in `test/report.test.ts`: every case of 1 (merged, merged with a moved main, armed and open, armed and unknown, not
armed); for 2 a both-fail job with different steps, with the same step, with no recorded step, an `incomplete` job beside a
regressed one, and a target with only `pass` jobs, whose text is unchanged. Existing assertions stay; if one contradicts this
spec, leave it and say so.

Touch no other file in `src/`. Give every `.sort()` you add a compare function. Do not run vitest; you may run
`npx tsc --noEmit`. No commit or push.
