# Step 30d: tests for `brownout replay`

Read `prompts/30-judge-replay.md` first; its code is in `src/replay/**`. Write only `test/replay.test.ts` (and a helper
under `test/` if it needs one). If a test shows a fault in `src/replay`, repair it there and say what was wrong; never
weaken the test. Change nothing else.

Tests, in `test/replay.test.ts`: every kill point ends with exit code 0, 0 duplicate pull requests and one paid call;
`migrate` finds the existing pull request instead of opening another; `agent` ends as `needs-human` with one paid
call; `--kill-at none` completes all six stages; the child's environment has no token; a request to another host is
refused; an unknown endpoint fails the replay; and a server told to report a second pull request makes the replay
exit 1, so the check itself is proven to fail.

A test that starts processes gets its own time limit of at most 60 seconds, and stops only the processes it started.

`src/` must not name test helpers: `test/noFakesInSrc.test.ts` rejects the words it lists (such as "fixtures"), so
use "recording" and "replayed". Do not loosen that test. Give every `.sort()` a compare function (SonarQube S2871).
Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
