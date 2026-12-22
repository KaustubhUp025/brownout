# Step 39: a slow PC must not look like broken code

On a PC with under 1 GB of free memory, two kill tests failed on 2026-12-22 with "Timed out waiting for migrator child to
reach run_tirion" and "The child did not reach recheck", while the same commit passed in CI. The tests give a child
process 15 seconds to start. The limit is only there to end a hang; it says nothing about the code.

**You have about 9 minutes: write the first file within your first 8 requests.** Change only `test/` and
`vitest.config.ts`. Nothing in `src/`.

1. **`test/helpers/waitForChild.ts`**, one function for all of these places. It takes the child, a `reached()` check, a
   name for the point that must be reached, and a function that returns the child's logs. It checks every 50 ms and:
   - returns as soon as `reached()` is true;
   - when the child has exited or was killed by a signal before that, looks at `reached()` one last time, then fails **at
     once** with the exit code or signal and the logs, so that a real crash is reported sooner than today;
   - when the child cannot be started (`error` event), fails at once with that error;
   - after 120 seconds kills the child with SIGKILL and fails with the seconds waited, the point's name and the logs.
   The limit is an optional argument, so that its own test needs no long wait.
2. **Use it** in place of the hand-written loops in `test/canaryCrashResume.test.ts`, `test/crashResume.test.ts`,
   `test/diagnoser.test.ts`, `test/migrator.test.ts` (two), `test/night.test.ts` (`killNightAt`), and in
   `test/verifier.test.ts` if it has the same loop. What each test waits for, the kill after it and every assertion stay
   exactly as they are.
3. **Test time limits:** each test that waits for such a child gets 300,000 ms. `testTimeout` in `vitest.config.ts`
   becomes 60,000 (one git test failed at the default 5,000 on the slow PC). Other tests' own limits stay.
4. **Fewer tests at once on a PC:** `maxWorkers: 2` in `vitest.config.ts` when `process.env.CI` is not set. In CI nothing
   changes. `fileParallelism` stays as it is.

Do not add retries, do not skip a test, do not loosen or remove an assertion, and do not touch a test that measures time on
purpose (such as "in under one second", or the fake timers).

Tests (`test/waitForChild.test.ts`), with real `node -e` children: a point that is reached; a child that exits with code 3
first fails at once and names the code and its logs; a child that never gets there is killed after a short limit; a
program that does not exist fails at once.

Give every `.sort()` a compare function (SonarQube S2871). Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest;
you may run `npx tsc --noEmit`. No commit or push.
