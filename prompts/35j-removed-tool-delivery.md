# Step 35j: a finished `removed-npm-tool` fix must reach its pull request

## The bug (seen in a real, paid run on 2026-12-23)

`recipeFor()` picks `removed-npm-tool` before the agent is paid. The agent then makes a correct fix and the boundary has no
violation. But `needsHumanReason()` in `src/crew/migratorWorkflow.ts` calls `noDependencyReason(diagnosis)` for every recipe.
That function refuses each fix surface without a `dependency` item, and the fix surface of `removed-npm-tool` has only
`npm-script` items by design. So this recipe always ends as `needs-human` after paying, and nothing is pushed.

## The repair, in `src/crew/migratorWorkflow.ts` only

1. `needsHumanReason` also takes the recipe of the run (required, not optional). It asks `noDependencyReason` only when
   `recipe.surfaceKind === "dependency"`. The check for files changed under `.github/` stays first and holds for every recipe.
2. Pass the recipe at all callers: `run_tirion` (both uses), `check_boundary`, `save_patch` and `write_result`. Each gets it
   from `recipeOfInput(input, diagnosis)`. `save_patch` does not receive the recipe yet: add `recipe: "string"` to its input
   schema and `recipe: "{{input.recipe}}"` to its arguments in `buildMigratorWorkflow()`, as `check_boundary` has it.
   In `write_result`, compute the recipe once and use it for both the reason and the `recipe` field.
3. Nothing else changes: not `src/recipes/recipes.ts`, not the boundary, not the Guard, not the tier, not `maxVerdict`. A fix
   of this recipe still always needs a person's review. An `npm-upgrade` run without a dependency item is still refused.

## Tests

In `test/migrator.test.ts`, with the existing `setupMigration`, fakes and local git repositories:

- **The whole way for `removed-npm-tool`:** a diagnosis like the real one (`kind: "removed-tool"`, `component: "typescript"`,
  `candidatePackage: "typescript"`, `candidateVersion: "7.0.2"`, a fix surface of only `npm-script` items in `package.json`).
  The fake agent adds exactly `"typescript": "7.0.2"` to `devDependencies`, and the fake lockfile regenerator returns a lockfile
  that the rules of `src/recipes/addedTool.ts` accept (see `headLock` in `test/addedTool.test.ts`; it must fit the fixture's own
  lockfile). Expect: outcome `done`, `recipe` `removed-npm-tool`, tier `human-review`, no violations, one pushed branch whose
  commit changes only `package.json` and `package-lock.json`, one draft pull request, and exactly one agent run.
  Extend `setupMigration` with an optional argument if needed; its existing callers stay as they are.
- **The same recipe with an edit under `.github/`:** the outcome is `needs-human`, the reason names the file, and nothing is
  pushed and no pull request is opened.
- The existing test "a fix surface with only a setup-action item gives needs-human" stays unchanged and must still hold.

Add the needed agent modes to `test/fixtures/fakeTirion.js`; the existing modes stay as they are.

Do not loosen any existing test, and do not touch `test/noFakesInSrc.test.ts`. Touch no other file in `src/`. Do not run
vitest; you may run `npx tsc --noEmit`. No commit or push.
