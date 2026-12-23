# Step 35j2: one test of step 35j scripts only the first agent run

In `test/migrator.test.ts`, the test "a removed-npm-tool fix that also edits .github/ gives needs-human, names the file and
pushes nothing" fails: `scriptModes(m.sandboxRunner, ["add-typescript-edit-workflow"])` scripts only the first run. The
supervisor retries a boundary violation, and runs 2 and 3 fall back to another mode, so the last run has no `.github/` edit.

Make every run of that test use `add-typescript-edit-workflow`: set `process.env.FAKE_TIRION_MODE` to it before
`runMigratorWorkflow`, as the existing test "an agent workflow edit gives needs-human, names the file and pushes nothing"
does, instead of calling `scriptModes`. Also expect `outcome.result?.violations?.join(" ")` to contain
`workflow.agent-edit-forbidden`. All other assertions of the test stay.

Also give the `.sort()` in the new test "a removed-npm-tool fix with only npm-script items reaches ..." a compare function
(`(a, b) => a.localeCompare(b)`).

Change nothing else: no file in `src/`, no fixture, no other test. Do not run vitest; you may run `npx tsc --noEmit`.
No commit or push.
