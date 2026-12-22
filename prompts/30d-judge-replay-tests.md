# Step 30d: repairs and tests for `brownout replay`

`src/replay/**` is written. With repair 1 tried by hand in the build output, all seven kill points and `none` ended with
exit code 0 on Windows, in about 20 to 35 seconds each. **You have about 9 minutes: do the repairs first, then the tests.**
Read `src/replay/run.ts` and `src/replay/world.ts`; nothing else needs a full read. Your sandbox may refuse to start git's
shell on Windows; then do not run the replay, say so, and leave the run to the reviewer.

**Repairs**
1. `treeEntries` in `world.ts` puts the revision after `-- .github/workflows/`, so git reads it as a path and
   `GET /contents/.github/workflows` answers 500. The revision goes before `--`.
2. `setOfSha`: after the fix has landed, the night checks `ready/` again on branches such as
   `tm/canary/<sha7>/recheck-<...>/ubuntu-26.04`. They got `canary.new`, so the replay reported the fixed `axe` job as
   failing. A `tm/canary/` or `tm/control/` branch whose commit contains the landed fix (the landed commit on `ready/` is
   its ancestor) gets `verify.new` or `verify.old`.
3. A replay may only pass when the work was finished. For every kill point except `agent`: the Guard stage completed with
   a pass, `ready/` got the fix, all six stages completed, and no `recheck.regressed` or `stage.failed` is in the ledger.
   For `agent`: the ledger has `migrate.not_repeated`, and `ready/` did not get the fix.
4. The note for `agent` says "reports needs-human", which is not what the ledger says. Write: "the paid run is not
   repeated; Brownout records migrate.not_repeated and leaves the fix to a human".
5. Move the pass rules out of `finish()` into an exported pure function `judge(facts): string[]` that returns the
   failures. `finish()` collects the facts and calls it. This also keeps `finish()` small (SonarQube S3776).

**Tests, `test/replay.test.ts`**
- `judge`, with facts of a good run and one change at a time, must report a failure for: 0 and 2 fix pull requests; 0
  and 2 paid calls; `main` moved; a broken ledger prefix; a stage run again; an unknown endpoint; no kill; a child with
  exit code 1; a Guard that did not pass; `ready/` without the fix; a regressed re-check; and for `agent`, a fix pull
  request or a missing `migrate.not_repeated`. The unchanged good facts give no failure, for `migrate`, `agent`, `none`.
- `parseKillPoint`: the default is `migrate`; an unknown value throws an error that lists the valid ones.
- `startWorld` on a small bare repository: the workflow listing, a tree SHA and a commit SHA for `git/trees`, a fix
  branch `tm/fix/...` counted and `tm/canary/...` not counted, 501 plus a record for an unknown endpoint, no landing
  before both checks are successful, and `main` never moved.
- `noNetwork`: a request to another host is refused (in a child process, so that this test's own `fetch` stays).
- The real thing: `node dist/cli.js replay --kill-at <point>` for `migrate`, `agent` and `guard`, started together, each
  with exit code 0; read `replay-result.json` and check the counts, the signal and `kind: "replay"`. Set tokens such as
  `GH_TOKEN` in the environment of the command and check that no file in the replay folder contains their value. CI builds
  before it tests; when `dist/replay/child.js` is missing, fail with "run npm run build first", never skip. Time limit:
  180 seconds for this group. Remove the replay folders that the test made, and only those.
Leave existing tests as they are. If a test shows a fault in `src/replay`, repair it there and say so; never weaken the
test.

`src/` must not name test helpers: `test/noFakesInSrc.test.ts` rejects `/merge`, `pr merge`, `Fake`, `fixtures` and
`fakes`; do not loosen it. Give every `.sort()` a compare function (SonarQube S2871). Do not run vitest; you may run
`npx tsc --noEmit`. No commit or push.
