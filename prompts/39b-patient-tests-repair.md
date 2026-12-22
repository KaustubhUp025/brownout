# Step 39b: two repairs in `waitForChild`

Change only `test/helpers/waitForChild.ts` and `test/waitForChild.test.ts`. Touch no other file.

1. **"names the signal when the child was killed by one" fails on Windows:** a process that kills itself there ends with
   exit code 1 and no signal. Let the test keep its child alive (`setInterval`), start the wait, and then call
   `child.kill("SIGKILL")` from the test. Node reports the signal on both systems then. Still expect `signal SIGKILL`.
2. **The last output can come after `exit`.** Node emits `exit` before the output streams are read to the end, so the last
   `reached()` check and the logs in the error can miss the final lines. After the child has ended, wait for its `close`
   event, but at most 1 second (a grandchild can keep the streams open), and only then check `reached()` one last time
   and build the error. Listen for `close` from the start, so that an earlier one is not missed; a child whose streams
   had already closed before the call must not wait longer than that second. Remove every listener and timer at the end.

Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
