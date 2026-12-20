# Step 10: fixes from an outside review, part 1 (night, polling, processes)

An outside review of commit 19933d5 found these defects. Fix exactly these. Add a test for each that
fails without the fix. Keep functions small; the SonarQube gate (duplication, complexity) must stay green.

1. **A paid migration is abandoned.** In `src/night/run.ts`, `stage()` clears `inFlight` when a stage
   fails, so `migrationBlocker` then says "already attempted" although the agent had finished and only
   the push or the pull request failed. Ask `stages.canResumeMigration(context)` first, whatever
   `inFlight` and `attempts` say: when it is true the migration may run, also when the budget is used
   up, because only free steps are left. A base SHA whose agent did not finish must still never be paid
   twice. `test/fakes/nightScenario.ts` hard-codes `canResumeMigration: () => false`; make it
   settable. Test: agent finished, push fails once, next cycle resumes and the agent is not run again.
2. **Polling ignores its setting.** `src/crew/laneRuns.ts` sleeps `Math.min(pollIntervalMs, 2000)`
   in two places. Sleep `pollIntervalMs`. The CLI and workflow defaults stay at 30 s. Check that
   no test now waits for a default interval; pass a small one there.
3. **Commands can hang for ever.** Give every host subprocess a time limit, defined once in a small
   shared module: `gh` 2 minutes; `git` clone, push and fetch 5 minutes, with
   `GIT_TERMINAL_PROMPT=0` added to the inherited environment so git never waits for a login; the
   lockfile container 5 minutes; `docker build` 20 minutes; other `docker` commands 1 minute.
   A timeout must give an error naming the command (not its arguments) and the limit. A `gh` call that
   timed out while writing (anything but GET) must not be repeated automatically. Also add
   `-c commit.gpgsign=false` to the commit in `src/migrator/applyChangeSet.ts`.
4. **Containers outlive their process.** Containers carry the label `brownout.run=<slug>`. Remove the
   run's own containers (a) after the agent's attempt or the lockfile command ends by timeout, error or
   cancellation, and (b) in `brownout night` on SIGINT or SIGTERM, before `process.exit(130)`. For (b)
   remove only containers that this process started, never every container with the label, and
   give up after 10 s so that stopping cannot hang. Cleaning up must never hide the original error.
   Test the Docker arguments with a fake `docker`; do not need a running Docker for these tests.

Run `npx tsc --noEmit` and only the test files you changed (`npx vitest run <files> --maxWorkers=1`),
then stop. Do not change files under `test/fixtures/keep-a-changelog*`, `runs/`, `docs/` or
`.github/`. Do not commit or push.
