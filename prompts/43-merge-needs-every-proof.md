# Step 43: a merge is a clean success only when every proof holds

`src/report/morning.ts` says "passed SonarQube and the Merge Guard, and GitHub merged it" when `headMatches`, `forkMainUnchanged` and
the Guard verdict hold. It does not look at `sonarPinned`, `guardGreen` or `mergeIntoReady` of `MergedProvenance`
(`src/guard/provenance.ts`). So a merge without a green SonarQube check from the pinned app is reported as a success. `passNote` in
`src/report/document.ts` has the same hole: such a merge gives no note, and the report can end with "Nothing needs your attention."

1. **One shared rule** in `src/guard/provenance.ts`, pure and exported: `mergeHolds(fix: MergedProvenance): boolean`. True only when all
   five are true: `headMatches`, `sonarPinned`, `guardGreen`, `forkMainUnchanged`, `mergeIntoReady`.
2. **`morning.ts`:** the success sentence needs `mergeHolds(fix)` and the Guard verdict `pass`. Otherwise the existing sentence
   `The fix for <repo> was merged into <base>, but that merge needs a look.` No text changes.
3. **`document.ts`:** the merged case of `passNote` uses `mergeHolds(fix)` instead of its own two fields. No text changes.
4. **Tests**, table-driven with `it.each` over the five field names, each set to false alone: in `test/morning.test.ts` the sentence is
   the "needs a look" one, and in `test/report.test.ts` the attention line contains `the merge of the fix for` and `needs a look`. With
   all five true, the results stay as they are today. Also one test that the last morning sentence is
   `Coffee first, then the list below.` when only `sonarPinned` is false. Do not weaken or remove an existing test.

Do not loosen `test/noFakesInSrc.test.ts`. Give every `.sort()` a compare function (SonarQube S2871). Do not run vitest; you may run
`npx tsc --noEmit`. No commit or push.
