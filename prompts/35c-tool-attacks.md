# Step 35c: attacks, task text and pull request text

Read `prompts/35-removed-npm-tools.md`; steps 35a and 35b are in place. This run builds items **6 and 7** and every test of
the list "Tests" that does not exist yet. In this order, and save after each:

1. **Attacks** in `test/addedTool.test.ts`: the whole attack list, each one through the boundary's own path and, separately,
   through `decide` with a correct-looking migration result. Use one table and two small runners. When one gets through,
   repair `src/recipes/addedTool.ts` and say so in your final text.
2. **The verdict:** with every other check green it is `review`, nothing is armed, `brownout/guard` is not `success`, and an
   auto-merge that was armed already is disabled (fake client's write log, as in `test/armGuard.test.ts`). The claims
   `npm-upgrade` and `removed-npm-tool` on each other's diffs never give `pass` for a new dependency.
3. **Task text** (item 6) in `src/migrator/taskTemplate.ts` by recipe; the text for `npm-upgrade` stays byte-identical. Keep
   the sentence about one command at a time. If a run is repeated for a SonarQube finding, `remediationTask.ts` stays as is.
4. **Pull request text** (item 7), and the sentence about cost in the README's command table.

**You have about 9 minutes: write the first change within your first 8 requests, and save often.** Give every `.sort()` you
add a compare function (SonarQube S2871); leave existing ones alone. Touch no file that this step does not need. Do not
loosen `test/noFakesInSrc.test.ts` or any existing assertion. Do not run vitest; you may run `npx tsc --noEmit`. No commit
or push.
