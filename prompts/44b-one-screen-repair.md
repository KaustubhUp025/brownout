# Step 44b: repair and finish the one-screen report

Step 44 works on the real night. One test fails, four texts say more than the data shows, and the safety tests are missing.

1. **The failing test**, `test/morning.test.ts` "writes the sentences to the text file": `renderMarkdown` puts an empty line after a heading, so the
   Markdown starts with `## Good morning\n\nGood morning. No fix ...`. Correct the expectation, not the code.
2. **`src/report/firstPage.ts`:**
   - `blockReason`: the checks `runs`, `jobs_success` and `regression_fixed` also fail when a run or job is missing. Write
     `its jobs do not all pass.` instead of `its tests still fail.`
   - More than one regressed job: `playwright does not support ubuntu-26.04 (2 jobs).` in place of a separate ` 2 jobs.`; with several different
     causes put the count at the end as `(3 jobs)` in the same way.
   - A row `No result`: `what` is `The comparison has no readable result.` and there is no `next`. Today it says that the cause is not known.
   - A pull request that GitHub reports as closed without a merge gets the row `Closed` for the Guard verdict `review` too. `block` stays `Blocked`.
   - A row `Merged` whose `stages.migrate.reused` is true ends with `, a fix from an earlier run`.
   Export nothing new.
3. **Tests for the rendered files**, in `test/report.test.ts`, through `createReport` with result files on disk as the tests there do it. The spec of step
   44 asked for them:
   - hostile values (`<script>alert(1)</script>`, `"><img src=x>`, `[x](http://evil.example)`, `*b*`) as repo name, component, `to` label,
     failing check id and fix surface path stay text in the HTML and in the Markdown first page;
   - a pull request address `javascript:alert(1)` and one on `https://evil.example/` give no link on the first page, in both files;
   - with an incomplete ledger the warning stands before `<details>` in the HTML and before `## Full evidence` in the Markdown;
   - every text of `buildDocument` is after `<details>` in the HTML and after `## Full evidence` in the Markdown;
   - the HTML has no `<script`, ` style=`, ` on...=` handler or `http:`, and keeps the Content-Security-Policy line.
   Give each its own `it`, and check the exact escaped text, not only that something is absent.
4. Update the tests of `test/firstPage.test.ts` for point 2, and add the cases closed + review, closed + block, merged + reused, and a night whose
   only canary result is unreadable.

Do not weaken or remove a test. Do not loosen `test/noFakesInSrc.test.ts`. Give every `.sort()` a compare function (SonarQube S2871). Do not run
vitest; you may run `npx tsc --noEmit`. No commit or push.
