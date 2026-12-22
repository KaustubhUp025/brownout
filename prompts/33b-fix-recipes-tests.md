# Step 33b: the tests of step 33

Step 33's code is in place (`src/recipes/recipes.ts` and its callers). Read `prompts/33-fix-recipes.md` and write every
test in its list "Tests", in `test/recipes.test.ts` where possible. Reuse the fixtures and fakes of `test/guard*.test.ts`,
`test/boundary*.test.ts` and `test/migrator.test.ts`; do not copy them.

One more test, for a gap that step 33 named: a migration whose checkpoint was saved before recipes (its workflow input has
no `recipe`) resumes and finishes with `recipe: npm-upgrade`. If an unresolved `{{input.recipe}}` reaches the tools as text
or as `null`, treat it as absent there; any other unknown name must still stop the run.

**You have about 9 minutes: write the first test within your first 10 requests, and save the file often.** When a test
shows that the code of step 33 is wrong, repair the code and say so in your final text. Change or remove no existing
assertion.

Give every `.sort()` a compare function (SonarQube S2871). Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest;
you may run `npx tsc --noEmit`. No commit or push.
