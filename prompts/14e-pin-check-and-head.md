# Step 14e: pin the SonarQube check to its app, and arm only the verified commit

Two fixes from a security review of step 14. Keep the S2871 fixes already in the working tree.

1. **Pin the SonarQube required check.** In the `brownout-ready` ruleset made by `src/crew/readySetup.ts`, the
   required check `SonarCloud Code Analysis` gets `integration_id: 12526` (the SonarQube Cloud GitHub App, read
   from a real check run), so no other actor can satisfy it. `brownout/guard` is posted with the user's token, not
   an app, so it stays unpinned. A `--require` context has no integration unless it is the SonarQube one. Include
   `integration_id` in the comparison that decides whether the ruleset must be updated, so an existing ruleset
   without the pin is updated once.
2. **Arm only the verified head.** `enableAutoMerge` passes `expectedHeadOid` with the fix SHA the Guard checked to
   `enablePullRequestAutoMerge`, and `armIfPassed` gives it `record.fixSha`.

Tests: the ruleset body has the integration id on the SonarQube context only; an old ruleset without it is updated
once and a second run changes nothing; the arming call carries the fix SHA as `expectedHeadOid`. Do not loosen the
no-merge safety tests in `test/noFakesInSrc.test.ts`; update the mutation check there only if the mutation text
changes. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
