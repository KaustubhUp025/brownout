# Build step 5l: close the test-count bypass, cap sandboxed runs

Edit only the files named here.

1. `src/boundary/testRules.ts`: the test count walks the raw `workDir`, but `treeWalk.ts` ignores a
   top-level `node_modules` and `.tirion`. An agent can delete real tests and hide it by adding a file
   such as `node_modules/p/test/z.test.ts`. This is confirmed with a script.
   - Stop walking `workDir`. Compute both counts from the snapshot and the `ChangeSet`: base = test
     files in the snapshot; current = the same files, minus `deleted`, with `modified` content
     replacing the snapshot's.
   - Files in `added` must not offset a reduction: the count for each existing test file must not
     drop. Report the file name and both counts. Keep the words "Reducing or removing test cases" in
     the violation, because existing tests match on them.
   - Remove the unused `import("node:path")` and the hand-made `path` object; import `node:path`.
   - Drop the `workDir` parameter and update the call in `src/boundary/index.ts`.
2. `src/sandbox/runner.ts`, `buildDockerArgs` in `tirion` mode: pass `--max-model-requests` with a
   default of 40, from one exported constant `SANDBOX_MAX_MODEL_REQUESTS`.
3. Tests:
   - `test/adversarial/adversarial.test.ts`: the agent removes one test case and adds
     `node_modules/p/test/z.test.ts` with more cases, with the edited test file in the fix surface:
     rejected. The same with the padding in a newly added real test file: rejected.
   - `test/dockerRunAttempt.test.ts`: assert the request limit is in the captured arguments.

Do not weaken or delete any test. Run `npm run build` once, then stop. Do not run the test suite.
Do not commit or push.
