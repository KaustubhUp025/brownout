# Step 30: `brownout replay`, a kill test anyone can run without keys or forks

A judge clones the repo, runs one command, and sees the real night loop killed with SIGKILL and resumed, with
nothing paid twice and no second pull request. Only the outside world is replayed. The night loop, the workflows,
the ledger, the checkpoints, the boundary checks and the Guard are the code a real night runs.

`test/nightChain.test.ts` already does this inside one process; read it first. The new part is two processes, so
that the kill is real and the outside world survives it.

New code goes in `src/replay/**`. The only other edits are one `else if` block, one import and one usage line in
`src/cli.ts`, one script in `package.json`, and an exported type if `GhExec` is not exported yet. Do not change
`src/night`, `src/crew`, `src/guard` or `src/store`: if the replay needs a change there, stop and say which.

1. **The recording, `data/replay/keep-a-changelog/`.** It holds the base files (`package.json`,
   `package-lock.json`, the CI workflow), the fixed `package.json` and `package-lock.json`, and `recording.json`:
   the job names, the 26.04 failure log lines, the conclusions per image, the SonarQube gate, the cost of the agent
   run, and for each value the real run or pull request URL it came from. The files are put there by hand before
   you start. If one is missing, stop and say so; never invent a value.
2. **Parent process (`src/replay/world.ts`, `src/replay/run.ts`).** It makes a new folder under the system temp
   directory with a bare git repository (as `createRemote` does in the test), a copy of `data/`, and a
   `brownout.config.json` naming the one repo. It starts one HTTP server on `127.0.0.1`, port 0, which stands in
   for GitHub, SonarQube and the model. The server answers the endpoints that `GhCliClient` and `SonarCloudClient`
   call, reads git data from the bare repository, and counts pull requests created and paid model calls. These
   counts are the independent witness: they are never read from Brownout's own ledger. An endpoint it does not know
   gets HTTP 501, is printed, and fails the replay.
   When a pull request into `ready/` is armed and both required checks (`SonarCloud Code Analysis` and
   `brownout/guard`) succeeded on its head, the server merges it into `ready/` in the bare repository, as GitHub
   would. It never moves `main`.
3. **Child process (`src/replay/child.ts`).** Its working directory is the temp folder. It calls the real `runNight`
   with the real `workflowStages`, given:
   - a real `GhCliClient` whose `exec` sends the request to the local server instead of starting `gh`, with the
     same `-i` output and the same `HTTP 404` error text;
   - a real `SonarCloudClient` with the local base URL and the token `replay`;
   - a sandbox runner that makes one call to the local model endpoint, then writes the recorded fix into the work
     copy, and reports the recorded cost;
   - a lockfile regenerator that returns the recorded lockfile;
   - a clock whose `sleep` moves time forward instead of waiting.
   The child gets a small allowlisted environment: no `GH_TOKEN`, `GITHUB_TOKEN`, `SONAR_TOKEN` or model key, and
   git limited to local repositories (`GIT_ALLOW_PROTOCOL=file`). Before anything else it replaces `globalThis.fetch`
   with one that refuses every host except `127.0.0.1`.
4. **`--kill-at <point>`**, one of `scout`, `canary`, `diagnose`, `agent`, `migrate`, `verify`, `guard`; default
   `migrate`. The parent kills the child with SIGKILL while a request is unanswered, so the child cannot clean up:
   - `agent`: the paid model call has been counted, and no answer was sent;
   - `migrate`: the fix pull request has been created, and no answer was sent. This is the hardest case: the effect
     happened and Brownout does not know it;
   - the others: the first request after the ledger shows `stage.started` for that stage.
   Then it starts the child again with the same folder and waits for it to finish. `--kill-at none` runs once
   without a kill. An unknown value is an error that lists the valid ones.
5. **The result.** Print a short table: killed at, exit signal, ledger lines before the kill and at the end, stages
   completed before the kill and not run again, paid model calls (server count), duplicate pull requests (server
   count minus one, never below 0), double spend in dollars, the Guard verdict, whether `ready/` got the fix, and
   that `main` did not move. The first line says: `REPLAY: recorded data on local servers, not a live run`. Write
   the same facts to `replay-result.json` in the temp folder with `"kind": "replay"`, and print that folder's path.
   For `--kill-at agent`, Brownout does not repeat the paid run and reports `needs-human`; the table says so, and
   that counts as a pass. Exit code 0 only when there are 0 duplicate pull requests, $0 double spend, `main` is
   unchanged, and the ledger from before the kill is still an exact prefix of the final ledger (a cut-off last line
   may be completed). Otherwise print which one failed and exit 1.
6. **`npm run judge:kill-test`** builds and runs the replay with the default kill point. It must work on Windows
   and Linux with Node and git only: no Docker, `gh`, Tirion or network.

Tests, in `test/replay.test.ts`: every kill point ends with exit code 0, 0 duplicate pull requests and one paid call;
`migrate` finds the existing pull request instead of opening another; `agent` ends as `needs-human` with one paid
call; `--kill-at none` completes all six stages; the child's environment has no token; a request to another host is
refused; an unknown endpoint fails the replay; and a server told to report a second pull request makes the replay
exit 1, so the check itself is proven to fail.

`src/` must not name test helpers: `test/noFakesInSrc.test.ts` rejects the words it lists (such as "fixtures"), so
use "recording" and "replayed". Do not loosen that test. Give every `.sort()` a compare function (SonarQube S2871).
Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
