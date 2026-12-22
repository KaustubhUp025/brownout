# Step 33: a fixed list of fix recipes, with no change in behaviour

Brownout can fix one kind of break: a declared npm dependency raised forward. What makes that safe is spread over the
migrator (`noDependencyReason`), the boundary (`classifyChangedPaths`, the lockfile step), the task text and the Guard.
Steps 34 and 35 add two more kinds. First put the rules of one kind in one place, so that a new kind cannot forget one.
**After this step every existing input gives the same result as before.**

**This step is built in two runs of about 9 minutes each. This run: items 1 to 5, no new tests; existing test files only
where a signature change stops them from compiling, with every assertion unchanged. Step 33b writes the tests.** Write
the first file within your first 10 requests. In `src/crew/migratorWorkflow.ts` (1,248 lines) search for the names below
instead of reading it all.

1. **`src/recipes/recipes.ts`**, a small closed list. No plugins, no configuration file, nothing read from a target
   repo. A `FixRecipe` has:
   - `id`: a union type, for now only `"npm-upgrade"`;
   - `surfaceKind`: the `FixSurfaceItem` kind it can fix (`"dependency"`);
   - `editableFiles(fixSurface)`: the exact paths the fix may change. For `npm-upgrade` this gives the paths that
     `classifyChangedPaths` allows today: the fix surface's own paths, `package.json` and `package-lock.json`;
   - `regeneratesNpmLockfile`: `true` for `npm-upgrade`;
   - `maxVerdict`: `"pass"` or `"review"`, the best answer the Guard may give. `"pass"` for `npm-upgrade`.
   `recipeFor(diagnosis)` returns the recipe, or the reason why there is none. It takes over `unusableReason` and
   `noDependencyReason` from `src/crew/migratorWorkflow.ts`, with the same texts.
   `recipeById(id)` returns `undefined` for an unknown id.
2. **The migrator** picks the recipe once, before any workspace or payment, passes it on, and writes `recipe: <id>` into
   the `MigrationResult`. `checkBoundary` takes the recipe, uses its files and regenerates the npm lockfile only when the
   recipe says so. `runRemediation` uses the recipe named in the migration result, never one it guesses.
3. **The Guard does not trust the name.** `decide` reads `migration.recipe`; a result without the field (all older
   files, and `pin`) is `npm-upgrade`; an unknown id blocks in `evidence`. `checkAllowedFiles` keeps passing no fix
   surface, as today. A recipe only picks which strict rules apply, it never switches one off: `.github/`, denied paths,
   tests, size, runs, jobs, regression and SonarQube are checked for every recipe.
   When `maxVerdict` is `"review"`, `review_rules` gets the reason "`<id>` fixes always need a human".
   Fourteen checks stay fourteen, with the same ids in the same order.
4. **The snapshot and baseline rule stays**: `classifyChangedPaths` allows those files with a review reason for
   `npm-upgrade`, as today. Make it a recipe property, `allowsSnapshots`, so that steps 34 and 35 can say no.
5. **One small repair:** `directRunLines` in `src/diagnoser/fixSurface.ts` uses `/^\s*(?:-\s+)?run:\s*(.*)$/`, which
   SonarQube reports for super-linear backtracking (S8786). Replace it by string operations (trim the start, drop one
   leading `- `, test `startsWith("run:")`). The results stay the same, also for `- run: |` and for a 100,000-space line.

Do not change `src/night`, `src/diagnoser` (except item 5), `sandbox/` or any check's text.

Tests (`test/recipes.test.ts`, plus cases in the existing files):
- the refusal texts for: unknown component, `needsHuman`, empty surface, only `run-step`, only `npm-script`;
- a migration result without `recipe` and one with `npm-upgrade` get the same `GuardDecision` (deep equal) for a
  passing, a reviewing and a blocking fixture;
- `recipe: "made-up"`, `recipe: ""`, `recipe: 7` and `recipe: "__proto__"` all block and never arm;
- for `npm-upgrade`, the pending status that `src/guard/run.ts` sends and the 14 check ids with their order are exactly
  today's, written out in the test;
- a `maxVerdict: "review"` recipe never gives `pass`, even when every check passes (inject the recipe in the test);
- an agent's change under `.github/` is still refused with the recipe passed in;
- the remediation uses the recipe of the migration result;
- `directRunLines` through `findRemovedToolFixSurface`: `run: tsc`, `- run: tsc`, a `run: |` block, and the
  100,000-space line in under one second.
No existing assertion may be changed or removed. If one has to be, stop and say why.

Give every `.sort()` a compare function (SonarQube S2871). Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest;
you may run `npx tsc --noEmit`. No commit or push.
