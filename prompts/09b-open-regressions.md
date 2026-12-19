# Step 9b: an unfixed regression must be on the report's first line

`attentionLine` in `src/report/document.ts` can say "Nothing needs your attention." although the canary
found a regression and there is no fix for it, for example when the agent found no forward fix, a stage
was skipped, the deadline passed or the pull request was not verified.

For each result with at least one `environment-regression` in its canary data and no Merge Guard
verdict, add a note: how many jobs regressed in which repository, and either that there is no fix or
that its fix pull request was not checked to the end. A result whose canary data is missing must not
count as "no regression"; `problems` covers an unreadable file already, so do not say it twice.
"Nothing needs your attention." may then appear only when no regression is open, nothing failed and the
record is complete. The Slack text uses the same line.

Add tests for: no forward fix, a fix without a verdict, and a night with no regression. Update the
no-forward-fix case in `test/nightChain.test.ts` to check the first line. Run `npx tsc --noEmit` and
the test files you changed, once each, then stop. Change nothing else. Do not commit or push.