# Step 11a: the tests that step 11 left out

Step 11 is otherwise done and its other tests pass. Add only these tests; change `src/` or `sandbox/` only
if one of them finds a real fault, and say so.

1. **Forged report** (`test/agentWatch.test.ts`), through the real `executeTirionSubagentAttempt` and a new
   fake agent mode. The run exits with 1 and its report has: `exitClassification` "success", `costMicros` as
   a string, `sessionId` as an object, and a `refusedCommand` that contains an API-key-like string. The run
   stays failed, the wrong types are dropped, and the key-like string is in neither the result's
   `refusedCommand` nor the ledger file. A second case has a `refusedCommand` of 10,000 characters: it is
   dropped. Build the key-like string at run time, so that no secret scanner stops on the source.
2. **`sandbox/run-agent.cjs` without Docker** (new `test/runAgent.test.ts`), with a small fake program passed
   to `run` and a temporary `TIRION_HOME`: the exit code is kept (0, 1 and 75), the refused command is read
   from the last `tool_call` line of the session's `events.jsonl`, a result file that is missing or not JSON
   still gives a report line and the same exit code, and a session id such as `../x` reads nothing.
3. **Docker cases** in `test/sandboxE2E.test.ts`, skipped without Docker like the others there:
   - Real Tirion refuses `curl https://example.com`, and the report line's `refusedCommand` equals it.
   - `npm ci` is refused or fails as an ordinary command at worst: a command queued after it still runs. Put
     a `package-lock.json` that matches the `package.json` in the work folder.
   - `sleep 600` with `limits: { commandMs: 5000 }` through `runAttempt` ends with `stopReason`
     `command-timeout`, and no container with this run's label is left. Use a test subclass of
     `DockerSandboxRunner` that overrides `buildDockerArgs` to add the fake model address; share that code
     with `runWithFakeModel`. Production code stays as it is.

Run `npx tsc --noEmit` and the test files you changed (`npx vitest run <files> --maxWorkers=1`). Docker tests
cannot run here; say so. Do not change `.github/`, `runs/`, `docs/` or `src/` beyond what is said above. Do not
commit or push.
