# Step 35e: one sentence that claims too much

The image's readme names no TypeScript version, so nobody knows whether the inferred version is the one the old image had.
In `src/migrator/taskTemplate.ts`, replace "It is not the version that image had." by "The image does not say which version
it had, so this may not be the same one." Look for the same claim in `src/migrator/prBody.ts`, `src/diagnoser/` and
`README.md`, and correct it in the same way if it is there. Adapt the test that names the sentence, if one does.

Change nothing else. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
