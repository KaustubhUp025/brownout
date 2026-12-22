# Step 32: diagnose a command the new image no longer has, and never blame a warning for it

Three real canaries on 2026-12-22 were diagnosed wrongly. The first two failed because ubuntu-26.04 no longer has a
global `tsc`:

- `KaustubhUp025/dba-master` (`runs/2026-12-22/diagnosis-KaustubhUp025-dba-master-4b95aab.json`): the log says
  `sh: 1: tsc: not found` and exit code 127. The Diagnoser blamed `node` (manifest, 0.75), because the unrelated line
  `##[warning]Node.js 20 is deprecated...` contains "Node.js". That result has a dependency fix surface, so a night
  with a budget would pay for a wrong fix.
- `KaustubhUp025/kiwi-js` (`runs/2026-12-22/diagnosis-KaustubhUp025-kiwi-js-b1ec601.json`): the log says
  `/home/runner/work/_temp/<id>.sh: line 1: tsc: command not found`. The result is `unknown`.
- `KaustubhUp025/EX-Installer` (`runs/2026-12-22/diagnosis-KaustubhUp025-EX-Installer-d72aa13.json`): `pip3 install -r
  requirements.txt` failed on Python 3.14 and was also blamed on `node`, from the same Node.js 20 warning.

Causes, in `src/diagnoser/signatures.ts` and `src/diagnoser/matchManifest.ts`: the pattern knows only
`X: command not found`, not the `sh` form `sh: 1: X: not found`; the manifest names the package (`typescript`), not
the command (`tsc`); and the manifest matcher reads annotation lines as evidence.

1. **Both forms.** Recognise `<shell>: <n>: X: not found` as well as `X: command not found` and
   `Unable to locate executable file: X`. X must be a plain command name. `npm cache is not found` and a missing file
   or module are not a missing command.
2. **Only the command that failed the step.** The missing command counts only when its line is the last such line before
   `##[error]Process completed with exit code 127.` in the excerpt. A probe such as
   `which gulp || echo "gulp: command not found"` followed by another failure is not a match.
3. **Command to package.** A small fixed map for the npm tools the 26.04 image removed: `tsc` → `typescript`,
   `webpack` → `webpack`, `gulp` → `gulp`, `grunt` → `grunt-cli`, `parcel` → `parcel`, `lerna` → `lerna`,
   `newman` → `newman`. It applies only if the manifest's removed items name that tool. Split a combined manifest
   entry ("grunt, gulp, parcel, typescript, ...") into its names, compared whole: today's `includes` test in both
   directions would let a short command match a longer name. The result has `kind: "removed-tool"`, the package as
   `component`, `signatureId: "removed-tool-<command>"`, and the matching log line as the only evidence.
4. **Warnings are not evidence.** `matchManifest`, and the runtime check at the end of `matchSignatures`, skip runner
   annotation lines (`##[warning]`, `##[notice]`, `##[debug]`, `##[group]`) and npm `warn` lines.
5. **Where it is called decides what can fix it.** For a removed npm tool, read `package.json` and the workflow files at
   the base commit:
   - the failing step's `run` calls the command itself, not through `npm run`, `npx` or a script: only a workflow edit
     can fix it. The fix surface is that `run-step` line, so the migrator keeps refusing it as it does today;
   - an npm script calls it and `package.json` does not declare the package: the fix surface is that script line in
     `package.json`, and the diagnosis has `needsHuman: true`. A later step adds the fix; this step must not start one.
   Add an optional `reason` to `Diagnosis`, one plain sentence for each case, shown in the Markdown summary.
6. Update `.github/`-related behaviour in no way: nothing under `.github/` becomes editable. Do not change `src/guard`,
   `src/night` or `src/migrator`.

Tests, in `test/diagnoser.test.ts`, with the real log lines quoted above: dba-master gives `typescript`,
`removed-tool`, `needsHuman`, and never `node`; kiwi-js gives `typescript` with a `run-step` fix surface, and the
migrator refuses it without an agent run; EX-Installer's log is never blamed on `node` (naming the Python cause is
spec 34; until then `unknown` is the right answer); the Playwright signature still wins on its own log; the probe example is not
a match; `npm cache is not found` is not a match; a log with only the Node.js 20 warning and an unrelated failure is
not blamed on Node; a command that is not in the manifest's removed items is not a removed tool; and no model is called
for either real log.

Give every `.sort()` a compare function (SonarQube S2871). Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest;
you may run `npx tsc --noEmit`. No commit or push.
