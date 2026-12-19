# Step 5r: a good dependency fix must not be reported as "needs-human"

The first complete live migration ended `needs-human`, with no PR. Cause:
`isWorkflowChangeNeeded` in `src/crew/migratorWorkflow.ts` returns true whenever the diagnosis fix
surface contains a workflow line. The real diagnosis lists `npx playwright install` in `ci.yml`
next to the `package.json` dependency, so **every** fix for this repository was discarded. The
fixed summary text then claimed a workflow edit, whether or not one happened.

## Changes

1. **Decision.** The outcome is `needs-human` only if one of these is true:
   - the agent really changed something under `.github/` (the existing boundary violation), or
   - the fix surface is not empty and has **no** item of kind `dependency`, so only a workflow change
     could fix it.

   Otherwise continue normally: a valid change goes on to commit, push and draft PR; an empty change
   gives `no-change`; any other violation is rejected as today. A change under `.github/` must still
   never be committed or pushed. Apply the same decision in all three places that use the function.
2. **Honest reporting.** Replace the fixed `needs-human` summary with the real reason: which files
   under `.github/` the agent changed, or that only a workflow change could fix it. Add the
   violations to the migration result. If Tirion gave a summary or a `no-forward-fix` reason, keep it
   in the result for every outcome. Print outcome, reason and violations in `printMigratorTable`.
3. **Ledger.** Write `run_tirion completed` for the `needs-human` path too, with the outcome, the
   changed file names, the violations, and Tirion's final text (sanitized, at most 1000 characters).
4. **Task text** (`src/migrator/taskTemplate.ts`). State plainly that nothing under `.github/` may be
   edited. List fix-surface items under `.github/` separately, as read-only context, not as things
   to change. Remove wording that implies other workflow edits are fine.
5. **`--fresh` for `brownout migrate`.** A finished result is saved per run key, so running again only
   reuses it. With `--fresh`, move the saved state for that run key aside (keep it, with a timestamp in
   its name) and start again with a new workspace. Never delete the old state, and write a ledger
   event. Without the flag, behaviour is unchanged. Add it to the usage text.

Do not weaken any boundary rule, and do not touch `sandbox/`, `docs/`, `runs/` or
`test/fixtures/keep-a-changelog*`.

## Tests

Use a fix surface like the real one in the first three: a `dependency` item in `package.json` plus
`run-step` items in `.github/workflows/ci.yml`.

- A normal dependency bump reaches a pushed branch and a draft PR. This test must fail on the old code.
- The agent edits a workflow: `needs-human`, nothing pushed, and the reason names the file.
- The agent changes nothing: `no-change`, and Tirion's reason is in the result.
- A fix surface with only a `setup-action` item: `needs-human`, with the "only a workflow change"
  reason.
- `--fresh` keeps the old state and runs Tirion again; without it, Tirion is not called again.
- The task text lists workflow items as read-only and forbids edits under `.github/`.

Do not weaken, skip or delete any test. Run `npm run build` once, then stop. Do not run the test
suite, do not commit and do not push. List each change, and say plainly if anything was not done.
