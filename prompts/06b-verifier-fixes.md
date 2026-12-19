# Step 6b: the resume test, and the Diagnoser's missing evidence

## Part 1: `resumes after SIGKILL` times out

`test/fixtures/runVerifierChild.ts` starts the workflow with the production settings. The resumed run
correctly reuses the saved input, so it waits for the 90 second settle window. Pass the same short
settings that `verify()` in `test/verifier.test.ts` uses, through one shared constant in
`test/fakes/verifierScenario.ts`. Do not change production defaults, do not let a resume override
saved settings, and do not raise the test's timeout.

## Part 2: `src/diagnoser/fixSurface.ts` hides GitHub errors

Every `catch` around a GitHub read treats any error as "file not found". An outage then looks like
"nothing to fix". Only a real 404 may mean the file or folder does not exist; every other GitHub error
must be thrown. Reuse the 404 check in `src/github/gh.ts` by exporting it; do not write a second one.
Invalid JSON in `package.json` or `package-lock.json` may keep its current behaviour, but must be
handled separately from read errors. The npm "latest version" lookup is only a hint and may still fail
quietly. Share one small helper instead of repeating the pattern.

`FakeGitHubClient.readFile` must report a missing file the way the real client does (`HTTP 404: ...`).

## Part 3: the Diagnoser must not use another run's log

In `src/crew/diagnoserWorkflow.ts`, when the canary's log excerpt is missing, the code searches
`.brownout-state` for any `.log` whose name contains the job name. That can be evidence from another
commit or run. Remove that search. With no log excerpt, continue with an empty excerpt, record
`log.missing` in the ledger with the workflow and job, and make sure the result is not a confident
diagnosis: no signature match, and no model call with empty evidence. Report it as unknown, needing a
human.

## Tests

- A GitHub error that is not a 404, from each read in `fixSurface.ts`, is thrown. A 404 still gives an
  empty surface.
- A missing log with a matching old log in `.brownout-state`: the old log is not used, the ledger has
  `log.missing`, no model is called, and the diagnosis is unknown.

Use a temporary folder for state in tests, never the repository's own `.brownout-state`.

Do not touch `sandbox/`, `docs/`, `runs/` or `test/fixtures/keep-a-changelog*`. Do not weaken, skip or
delete any test. Run `npm run build` and the test files you changed, once each, then stop. Do not
commit or push. List each change, and say plainly what you did not verify.