# Step 35b: the recipe and its change rules

Read `prompts/35-removed-npm-tools.md`; this run builds its items **4 and 5**. Step 35a is in place. Read
`src/recipes/recipes.ts`, `src/boundary/packageJsonRules.ts`, `src/boundary/lockfileRules.ts`, `src/boundary/index.ts` and
lines 180-310 of `src/guard/decide.ts`.

0. **First, one wrong expectation of step 35a:** in `test/oldToolVersion.test.ts`, "takes the highest version by number, not
   the latest by date" expects `7.0.2` for a day on which the fixture's `7.0.3` (published 2026-11-29) already counts. The
   code is right. Use the image day 2026-11-29 there, which still shows that `5.9.9`, published later than `7.0.2`, loses.
1. **`src/recipes/addedTool.ts`**, pure: `addedToolProblems({ basePackageJson, headPackageJson, baseLockfile,
   headLockfile, expectedVersion? })` returns every problem as a text; empty means the change is exactly the allowed one.
   It holds the whole of item 5, with its own constant for the allowed name (`typescript`), read from nothing else:
   - **package.json**, both parsed: head without `devDependencies.typescript` is deep-equal to base (a `devDependencies`
     object that did not exist before may appear); the base declares `typescript` in no section; the new value matches
     `^\d+\.\d+\.\d+$`; with `expectedVersion`, it is equal to it.
   - **package-lock.json**, both parsed, `lockfileVersion` 2 or 3 and unchanged: every entry of the base's `packages` is
     still there and deep-equal, except the root entry `""`, whose only change is the same new `devDependencies` entry, and
     except for the flags `dev`, `optional`, `peer` and `devOptional`, which npm may recompute. The top-level fields beside
     `packages` and the old `dependencies` tree are unchanged.
     Added entries are only `node_modules/typescript` with exactly the declared version, and
     `node_modules/@typescript/typescript-<platform>` packages that the new `typescript` entry lists in its own
     `optionalDependencies`, each at exactly the listed version, itself with no dependencies. Every added entry has a
     `resolved` of `https://registry.npmjs.org/<its own name>/-/...`, a `sha512-` `integrity`, no `hasInstallScript` and no
     `link`. A missing or unreadable lockfile is a problem.
   - Read parsed objects with own keys only, so that `__proto__` cannot hide a change.
2. **The recipe `removed-npm-tool`** as in item 4. `RecipeId` gets the new name. `recipeFor` returns it for a diagnosis whose
   `kind` is `removed-tool`, whose surface has only `npm-script` items in `package.json`, that is not `needsHuman`, with
   `candidatePackage` `typescript` and a plain `candidateVersion`. Everything else is refused as today.
3. **The boundary** calls the function for this recipe on the approved `package.json` and the regenerated lockfile, with
   the candidate's version as `expectedVersion` (pass it in the options), beside all existing rules. The existing rules
   must not refuse the correct change; the reason "New dependency added" stays a review reason.
4. **The Guard** calls it for this recipe, without `expectedVersion`, and puts the problems into `package_json` (those about
   package.json) and `lockfile_audit` (those about the lockfile). Both files must have changed. For `npm-upgrade` nothing
   changes. Still 14 checks.
5. **Tests** (`test/addedTool.test.ts`): the correct change with and without platform packages; a few refusals. The full
   attack list comes in step 35c.

**You have about 9 minutes: write the first change within your first 8 requests, and save often.** Give every `.sort()` you
add a compare function (SonarQube S2871); leave existing ones alone. Touch no file that this step does not need. Do not
loosen `test/noFakesInSrc.test.ts` or any existing assertion. Do not run vitest; you may run `npx tsc --noEmit`. No commit
or push.
