# Build step 1b: make the SonarQube quality gate pass

Read `prompts/00-brief.md`. SonarQube Cloud's "Sonar way" gate FAILS on `main` (commit 6667dff):
1. **Bug (reliability C), rule typescript:S9383, `src/cli.ts` line 133.** "Promises must be
   awaited, end with a call to .catch, end with a call to .then with a rejection handler or be
   explicitly marked as ignored with the `void` operator."
   - Fix it properly: await the promise and handle the rejection (print the error, exit non-zero).
2. **Duplicated lines 5.5% (limit 3%).** `test/crashResume.test.ts` and `test/fixtures/runChild.ts`
   duplicate the same 36 lines of tool and workflow definitions.
   - Move the shared tools and workflow into one module that both import.
   - Better still: make the crash test drive the real `src/crew/scoutWorkflow.ts` against a fake
     GitHub client, with a hook that hangs `load_manifest` in the child.
3. **Security (automated review, MEDIUM).** `src/cli.ts` prints job ids, workflow paths and reasons
   from untrusted workflow YAML straight to the terminal.
   - Add `src/util/sanitize.ts`, which replaces C0/C1 control characters
     (`/[\u0000-\u001f\u007f-\u009f]/g`) with `?`.
   - Use it for all terminal output of untrusted strings.
   - Validate job ids against `^[A-Za-z_][A-Za-z0-9_-]*$` in the parser and skip invalid ones with
     a ledger warning.
   - Add unit tests for both.
4. Remove the `as any` casts in the tests; use proper types.

Done when `npm run build` and `npm test` pass and the live
`npx tsx src/cli.ts scout --repo KaustubhUp025/keep-a-changelog` still ranks `axe` HIGH and `test`
LOW. Do not commit. End with a short summary of the changes.
