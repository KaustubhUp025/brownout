# Step 35d: the texts of the recipe

Steps 35a to 35c are in place. Build items 3 and 4 of `prompts/35c-tool-attacks.md` (items 6 and 7 of
`prompts/35-removed-npm-tools.md`), with these tests:

- the task text for a `removed-npm-tool` diagnosis (dba-master: `typescript` 7.0.2) has the evidence, where the version comes
  from, exactly the one install command, "Run one command at a time", the only two editable files and the final JSON line,
  and no word about upgrading a dependency that exists;
- the task text for `npm-upgrade` is byte-identical to before: compare it with the text of the commit before this step,
  written out in the test for one fixture;
- the sandbox's npm guard and the agent's permission list allow that exact command (existing tests show how to check it
  without Docker); if they refuse it, stop and say so instead of changing `sandbox/`;
- the pull request text says that a person must decide, why this version, and that a newer one may also work; the text for
  `npm-upgrade` is unchanged.

Then the README: one sentence in the command table, that a night with a budget may pay for this fix, which then always stops
for a person's review.

**You have about 9 minutes: write the first change within your first 8 requests, and save often.** Touch no file that this
step does not need. Loosen no existing assertion. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
