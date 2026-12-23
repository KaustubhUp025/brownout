# Step 31b3: the last two test failures of the live drill

1. `test/noFakesInSrc.test.ts` ("src/ never refers to test/ or its fixtures and fakes") fails for `src/replay/attacks.ts`, because comments
   use one of its forbidden words. Reword the comments in `src/replay/attacks.ts`. No code change, and do not touch that test.
2. `test/drill.test.ts`, "leaves the real totals ...": the numbers are equal, but the check of the new sources is too narrow. New
   sources are also the Guard's own record of a drill commit (`guard-<repo>-<sha7>.json`) and its ledger lines (`guard:<repo>:<sha7>`).
   Accept a new source when it is a `drill-*` file, or when its file name or `runId` holds the first seven characters of a drill commit:
   take these from `fixSha` of the records and the baseline of the drill file that the test run wrote. Anything else must still fail.

Touch only these two files. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
