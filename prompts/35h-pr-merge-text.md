# Step 35h: the fix pull request says truthfully who may merge it

The fix pull request always says "Brownout never merges: a person must merge this PR". Since Brownout arms GitHub's
auto-merge into `ready/<label>`, that is misleading for those. Lane A decided the wording below.

**Write the first change within your first 6 requests.** Read `src/migrator/prBody.ts`, `src/crew/migratorWorkflow.ts` lines
775 to 805, `src/github/ready.ts`, `test/taskTexts.test.ts` from "the pull request text", and `test/migrator.test.ts` lines
145 to 200 and 340 to 370.

1. **`src/crew/migratorWorkflow.ts`:** work out `prBase` with `fixPrBase` before `renderPrBody`, and pass it in as `prBase`.
   The pull request is still created with that same value. Nothing else changes there.
2. **`src/migrator/prBody.ts`:** `PrBodyInput` gets the required `prBase: string`. The merge sentence is:
   - recipe `removed-npm-tool`, whatever the tier and base: "Brownout never merges: a person must review and merge this PR."
     The existing notice about the new dependency stays;
   - tier `human-review`, any base: exactly the text of today;
   - tier exactly `auto` and `isReadyBranch(prBase)`: `*Tier: auto. Brownout does not merge this itself. If SonarQube and the
     Merge Guard both pass, GitHub's auto-merge may merge it into \`<prBase>\`, never into \`main\`. Otherwise a person must
     decide.*` on one line, with the base sanitized like the other values;
   - everything else: exactly the text of today, "a person must merge this PR".
   The auto-merge sentence must never appear in the first, second and fourth case.

Tests, with the exact sentences:
- `test/taskTexts.test.ts`: one case for each of the four above, `removed-npm-tool` and `human-review` also with a `ready/`
  base. The exact-text test for `npm-upgrade` keeps its text, with base `main`.
- `test/migrator.test.ts`: in the existing test with `["ready/ubuntu-26.04", true]`, check that the body of the created pull
  request has the auto-merge sentence for the ready base and "a person must merge" for the other one. Existing assertions stay.

Touch no other file, and nothing in `src/guard`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
