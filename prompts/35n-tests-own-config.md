# Step 35n: the tests do not depend on the user's `brownout.config.json`

The README tells a new user to replace the targets in `brownout.config.json`. After that, `npm test` has 83 failures, almost all
"Repository 'KaustubhUp025/keep-a-changelog' is not in the target allowlist", because tests and the child processes they start
read the real file at the root of the repository.

1. The tests use their own target list, a fixture in `test/fixtures/` with the nine targets that the file at the root has today
   (same `repo` and `baseRef`). They pass whatever the root file holds: another list, an empty list, no file.
2. The way there: `loadConfig` and the functions that take `configPath` use, when no path is given, the environment variable
   `BROWNOUT_CONFIG` if it is set, else `brownout.config.json`. Read it at the time of the call. `test/setup.ts` sets it to the
   absolute path of the fixture, so that child processes inherit it. Error messages name the file that was really read; for the
   default file they stay as they are. If child processes get a reduced environment, pass this one variable on.
3. The night, `doctor` and every command use the same function, so the variable works for them too. Name it in the usage text in
   one short line: `BROWNOUT_CONFIG=<file> uses another target list.`
4. A test that needs another list sets its own path or variable and restores it. No assertion is weakened or removed; name each
   existing test you had to touch.

New tests: the variable is honoured and read at call time; without it the root file is used; a wrong path in the variable is an
error that names the path, not an empty list. Do not touch `brownout.config.json`, `README.md`, `src/guard/**` or
`test/noFakesInSrc.test.ts`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
