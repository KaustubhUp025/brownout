# Step 37: a lost connection must not cost a cycle or a migration

**You have about 9 minutes: write the first change within your first 8 requests.** Read `src/github/gh.ts` lines 1-30 and
235-280, `src/night/run.ts` lines 395-560, and the existing tests that you extend; little else is needed.

Independent of steps 33 to 36. In night `20261222T142613Z-4597` the Wi-Fi was gone for 106 seconds.
`error connecting to api.github.com` is not in `isRetryable` (`src/github/gh.ts`), so all six targets that were left
failed their probe within one second. Worse, and not seen yet: `Night.stage` saves the base SHA in `saved.attempts`
before the migrate stage starts, and that stage begins with a `git clone`. If the clone fails, no agent has run, but
`migrationBlocker` refuses that migration for the rest of the night.

1. **`src/github/gh.ts`.** gh prints `error connecting to <host>` only for a failed name lookup (`net.DNSError`, in
   cli/cli `internal/ghcmd/cmd.go`), so the request was never sent. Add `isConnectionLost(message)` that matches only
   a line starting with `error connecting to `. `run()` waits and tries again for **reads and writes**: 5, 10, 20, then
   every 30 seconds, for at most 5 minutes in total, separate from the three tries for other errors. Record
   `gh_client` / `connection_lost` once and `connection_back` with the seconds waited. After 5 minutes, throw the
   original error. Every other error keeps today's rules: a write that broke off in another way is not sent more
   often than today. Take the wait function through the constructor (default: a real timer), so that tests do not wait.
2. **`src/night/run.ts`, attempts.** When the migrate stage fails and the night's ledger has no `tirion.started` for
   this migration's run ID (the check `migrationBlocker` already does; make it one helper), and no `tirion.started`
   was recorded since the stage started, remove the base SHA from `saved.attempts` and record `migrate.not_started`
   with the reason. A target gets this at most 3 times per night (`saved.notStarted`), then the attempt counts. If an
   agent did start, or the ledger cannot be read, the attempt counts as today: **never pay twice because of this step**.
3. **`src/night/run.ts`, failed cycles.** `failedInRow` keeps its meaning. Do not add a second waiting loop here: item 1
   already makes each target wait for the connection.

Do not change the Guard, the budget rules, `cycleWaitMs`, `sandbox/` or what a restart does.

Tests, in the existing gh tests, `test/night.test.ts` and `test/nightChain.test.ts`:
- a read and a write that fail twice with gh's exact two-line text succeed on the third try, each sent once in
  success; the waits are 5 and 10 seconds; `connection_lost` and `connection_back` are recorded once;
- after 5 minutes of failures the original error is thrown;
- `enableAutoMerge` and `createCommitStatus` each take effect exactly once after a lost connection, and
  `test/noFakesInSrc.test.ts` (its `merges()` check) still finds no merge call in `src/`;
- a POST that ends with `ECONNRESET`, a timeout or `HTTP 502` behaves exactly as before this step;
- a response body or another error that only contains the words "error connecting to" is not retried;
- a migrate stage that fails before `tirion.started`: the next cycle runs it again; after the third time it is skipped;
- a migrate stage that fails **after** `tirion.started` is never started again in that night;
- a killed process with a started agent still gives `migrate.not_repeated`.
No existing assertion may be changed or removed. If one has to be, stop and say why.

Give every `.sort()` a compare function (SonarQube S2871). Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest;
you may run `npx tsc --noEmit`. No commit or push.
