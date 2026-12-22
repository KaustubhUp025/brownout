# Step 30c: the replay's two processes, the kill, and the command

Part of step 30; read `prompts/30-judge-replay.md` for the goal. Steps before this one wrote `src/replay/clock.ts`,
`noNetwork.ts`, `remote.ts` and `world.ts`. **You have about 9 minutes: write the first file within your first 8 requests,
and read only what is named here.** Read those four files, `test/nightChain.test.ts` lines 158-186 (how the real night
is started), `src/night/stages.ts` lines 24-33, `src/sandbox/tirionResult.ts` from line 130 (what the ledger of an agent
run holds), and the last 60 lines of `src/cli.ts`.

0. **Repair `src/replay/world.ts` first** (found in review):
   - `createPull` counts pull requests whose branch does not start with `tm/`, but a fix branch is `tm/fix/...`, so the
     count is always 0 and "no duplicate" would always pass. Count the ones that start with `tm/fix/`.
   - `createTree` and `GET /git/trees/<sha>` resolve with `^{commit}`, but Brownout sends the SHA of a **tree**. Resolve
     with `^{tree}`, which takes both.
   - A pull request's `base.sha` must stay what it was when the pull request was made, also after `ready/` has moved.
   In the result, "0 duplicate pull requests" needs **exactly 1** fix pull request and exactly 1 paid model call (for
   `--kill-at agent`: exactly 0 and 1). A count of 0 is a failure, not a pass. Also fail when any child exits with a code
   other than 0, or when the killed child was not ended by `SIGKILL` (on Windows: when the parent did not kill it).
1. **`src/replay/child.ts`**: imports `./noNetwork.js` first. Reads its settings from one JSON file in its working
   directory. Calls the real `runNight` and `workflowStages` as in point 3 of step 30. `exec` for `GhCliClient` turns
   `gh api <url> [-i] [-X m] [-H h] [--input -]` into a request to the server. With `-i` the output starts with the
   status line and headers, then an empty line, then the body; a 404 rejects with `stderr` `gh: Not Found (HTTP 404)`;
   other errors carry `HTTP <status>`. The sandbox runner writes the same ledger events as a real run, with the
   recorded 7,872 micros, and makes the model call between start and finish.
2. **`src/replay/run.ts`**: `runReplay(options)` makes the temp folder, starts the world and the child
   (`process.execPath` with the built `child.js`), and kills it with `SIGKILL` at the kill point, as in points 4 and 5 of
   step 30. The kill comes from the world's `onRequest`, whose promise is left open until the child is dead. For `scout`,
   `canary`, `diagnose`, `verify` and `guard` it reads the child's ledger for `stage.started`. The parent waits for the
   child's `exit` event before it starts the second one, and stops the child and the server on every error. The second
   child is started without `--new`; the dead child's `night.lock` must be recognised as stale by the existing code.
   Give the child `PATH`, `SystemRoot`, `TEMP`, `TMP`, `TMPDIR`, `HOME`, `USERPROFILE` when they are set, `gitEnv(...)` and
   nothing else. Each child gets at most 60 seconds.
3. **The command**: `else if (command === "replay")` or what `src/cli.ts` uses, one import, one usage line, and in
   `package.json` `"judge:kill-test": "npm run build && node dist/cli.js replay"`.
   `--kill-at` and the exit codes are in step 30. The temp folder is kept and its path printed.
4. **Prove it before you finish**: run `npm run build`, then `node dist/cli.js replay`, then `node dist/cli.js replay
   --kill-at agent`. Fix what fails. In your final message give the real output of both runs, and say plainly what does
   not work.

If something in `src/night`, `src/crew`, `src/guard`, `src/store` or `src/github` stands in the way, stop and say which
line. Never count a result as passed that was not checked. `src/` must not name test helpers:
`test/noFakesInSrc.test.ts` rejects `/merge`, `pr merge`, `Fake`, `fixtures` and `fakes`; do not loosen it. Give every
`.sort()` a compare function (SonarQube S2871). Do not run vitest. No commit or push.
