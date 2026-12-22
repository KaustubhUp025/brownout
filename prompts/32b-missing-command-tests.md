# Step 32b: finish step 32: two corrections and the workflow tests

Step 32 is in the working tree. The full suite passes, and free diagnoses of the real canaries are right. Two gaps in
`findRemovedToolFixSurface` (`src/diagnoser/fixSurface.ts`) and the missing tests remain. Change only that file,
`src/crew/diagnoserWorkflow.ts` where it calls it, and `test/diagnoser.test.ts`.

1. **A declared package is not an image fix.** When an npm script reports the command missing and `package.json` already
   declares the package, the package was not installed; raising its version fixes nothing. Today this returns
   `findFixSurface`, whose `dependency` items let a paid run start. Return the script lines (kind `npm-script`),
   `needsHuman: true` and the reason "package.json declares `<package>`, but it was not installed when the script ran, so
   a human must look at the install step." Never return a `dependency` item from this function. Drop the import or
   parameter this leaves unused.
2. **No hard-coded image.** The reasons say "the ubuntu-26.04 image". Pass the canary's target label (`canaryResult.to`)
   in and use it, sanitised like the other summary fields.
3. **Workflow tests** in `test/diagnoser.test.ts`, running the real diagnoser workflow the way the existing tests in that
   file do, with the canary result, `package.json` and workflow files given by `FakeGitHubClient`, a model provider that
   fails the test when called, and the real manifest `data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json`:
   - dba-master: log lines `> tsc --noEmit`, `sh: 1: tsc: not found`, `##[error]Process completed with exit code 127.`,
     then `##[warning]Node.js 20 is deprecated. The following actions target Node.js 20`; `package.json` has
     `"build": "tsc"` and `"typecheck": "tsc --noEmit"`, no typescript dependency, but `"typescript"` in `keywords`.
     Expect component `typescript`, kind `removed-tool`, `needsHuman` true, only `npm-script` items, and never `node`;
   - the same with typescript in `devDependencies`: `needsHuman`, no `dependency` item, the reason of item 1;
   - kiwi-js: `/home/runner/work/_temp/a.sh: line 1: tsc: command not found`, exit code 127, a workflow with
     `run: tsc`. Expect one `run-step` item for that line. Then give the diagnosis file to the real migrator workflow with
     a Tirion runner that fails the test when called: it is refused (`needs-human`) and the runner is never called;
   - the same with the call inside a `run: |` block: the item is the line inside the block;
   - EX-Installer: `error: subprocess-exited-with-error`, `##[error]Process completed with exit code 1.`, and the same
     Node.js 20 warning. With no model provider key, expect `unknown` and an empty fix surface, never `node`;
   - the Playwright log used elsewhere in that file still gives `playwright`, `os-support`, confidence 0.95.
   A test's name must say exactly what it asserts.

Give every `.sort()` a compare function. Do not change any other test file and do not loosen
`test/noFakesInSrc.test.ts`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
