# Step 41: the Guard blocks a fix that removes a dependency

Today a fix that deletes an unrelated dependency from `package.json` gets the Guard verdict `pass`. Proven with the test evidence:
add `left-pad` to the base `package.json` only, and `decide()` still answers `pass`. The cause: `checkPackageJsonRules` in
`src/boundary/packageJsonRules.ts` loops over the entries of the changed file, so an entry that is gone is never looked at.
`uncomparableSpecs` in `src/guard/decide.ts` has the same direction.

1. **The rule, in `checkPackageJsonRules` only.** For each section it already knows, look at the entries of the base file. An entry
   whose name is in no dependency section of the changed file is a violation:
   `Removing dependency '<name>' from package.json is forbidden.` One violation per name, also when the base lists it in two
   sections. A name that moved to another section is not a removal: it keeps today's result (`New dependency added`, a review).
   The boundary and the Guard both call this function, so both get the rule. Do not change `src/guard/decide.ts`.
2. **Nothing else changes.** Every input without a removed name gives the same result as today, with the same texts in the same
   order; new violations come after the existing ones. If the base file is missing or cannot be read, behave as today.
   The 14 check ids stay as they are.
3. **Tests.** In the table of `test/guard.test.ts`: "a removed dependency" (blocks `package_json`), with a dependency that exists in
   the base file and not in the changed one, and with the diff entry of `package.json` updated in the same way. Also: a whole removed
   section blocks; a dependency moved from `devDependencies` to `dependencies` asks for review and does not block. In the boundary
   tests, one case for the violation text and one for a name listed in two sections. Do not change or remove an existing case.
4. **A command for judges.** In `package.json`, add the script `"judge:guard": "vitest run test/guard.test.ts --reporter=verbose"`.
   Change nothing else in `package.json` and do not touch the lockfile.

Do not loosen `test/noFakesInSrc.test.ts`. Give every `.sort()` a compare function (SonarQube S2871). Do not run vitest; you may run
`npx tsc --noEmit`. No commit or push.
