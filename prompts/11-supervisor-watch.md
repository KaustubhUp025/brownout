# Step 11: see what the sandboxed agent does, and stop it when it is stuck

One refused shell command ended a paid run, and the ledger could not say which command it was. This
step makes a run observable and stoppable. Step 11b then adds the supervisor that retries with a
correction; do not build retries or corrections here.

Facts measured with Tirion 0.5.0.983. Rely on them, do not guess others:

- With `--format jsonl` each stdout line is one JSON event `{type, data?, ts_unix_ms?}`. The first may
  start with a BOM. Order of a normal run: `stream_header` (`data.session_id`), `started` (one per model
  request), `reasoning_delta`, `text_delta` (`data` is a string), `tool_call_started`
  (`data.call_id`, `data.name`, `data.arguments`; for `shell`, `arguments.command`), `tool_progress` about
  once a second while a command runs (`data.call_id`, `data.elapsed_ms`), `tool_call_completed`
  (`data.call_id`, `data.status`), `completed`, `session_usage` (`data.cost.estimated_usd_micros`),
  `run_outcome` (`data.outcome.status`). `provider_retry` has `data.delay_ms`.
- **A refused command never appears in the stream.** There is only
  `{"type":"approval_denied","data":{"tool_name":"shell","reason":"..."}}`, then `failed` with
  `data.message`, which sometimes suggests a rule. The process exits with 1. The stream has no
  `exit_classification`; `--result-file <file>` writes it (`permission_fail`), in the same JSON document
  that `--format result-json` printed until now.
- The refused command is in `$TIRION_HOME/workspaces/*/state/sessions/<session id>/events.jsonl`, in the
  last line with `"kind":"tool_call"`: `payload.tool`, `payload.arguments.command`.
- In 48 real runs the longest silence was 135 s and the longest command took 96 s. One healthy run
  repeated the same command 18 times, with file edits in between.
- Omega: `SubagentSupervisor.start(input)` accepts `onStdoutChunk`; `wait(id)` gives the session record;
  `cancel(id, reason)` ends the process, and the record then has `status: "cancelled"` and
  `cancelReason`. Chunks keep coming past 1 MB of output and can end in the middle of a line.

Build:

1. **Permission rules.** In `sandbox/entrypoint.sh`, allow `NetCommand(npm)` and `NetCommand(npm *)`
   instead of the three rules there. `npm-guard.cjs` still decides what reaches npm.
2. **Report from the container.** Add `sandbox/run-agent.cjs`, owned by root like the guard, and start
   Tirion through it in `buildDockerArgs` (mode `tirion`). It runs `tirion` with the given arguments plus
   `--result-file` in `/tmp`, passes stdout and stderr through, forwards SIGTERM and SIGINT, and ends with
   Tirion's exit code. Before ending it prints one line to stderr: `BROWNOUT_REPORT ` and a JSON object
   with `exitClassification`, `costMicros`, `sessionId`, `finalText` (at most 4000 characters, keeping the
   end, where the outcome JSON is) and, only if Tirion reported `permission_fail`, `refusedCommand` (at
   most 500 characters). Anything missing or unreadable is left out; the report never changes the exit
   code.
3. **Stream reader.** `src/sandbox/agentStream.ts`: turns chunks into events, across chunk borders, and
   ignores lines that are not JSON. It keeps counts and the last 20 events in short form, not the stream.
4. **Watch.** `src/sandbox/agentWatch.ts`: gets events and a clock, and says why a run must stop:
   - `silent`: no event for 180 s. A `provider_retry` extends that by its `delay_ms`, capped at 120 s each.
   - `command-timeout`: a `shell` call has run for 180 s, by the clock since `tool_call_started`, also
     when `tool_progress` goes on. Several calls can be open at once.
   - `repeated-command`: the same shell command is started for the third time in a row and the work copy
     has not changed since the first. Compare a content hash of the work copy on the host that leaves out
     `node_modules`; share code with `src/boundary/treeWalk.ts` where it fits, and never follow symlinks.
   The limits are named constants that tests can override. No timer may keep the process alive.
5. **Run.** `executeTirionSubagentAttempt` uses `SubagentSupervisor` with the reader and the watch, and
   cancels the session when the watch says so. `DockerSandboxRunner` then removes the container as it
   does today. `TirionRunResult` gets `stopReason?`, `refusedCommand?`, `requests` (number of `started`
   events) and `lastEvents`. A run that the watch stopped never has exit code 0. The report line is
   taken out of `stderr`. It comes from a container that the agent controls: check the type and length of
   every field, use `refusedCommand` only as text, and let nothing in it turn a failed exit code into a
   success. Without a valid report, fall back to what the stream says.
   `tirion.finished` in the ledger records the new fields and the **last** 500 characters of stderr,
   through the existing redaction. `migratorWorkflow.ts` also keeps the end of stderr, not its start.
6. **Time limit.** The default per run is 600 s instead of 1800 s, as one constant, also in the CLI help.
7. **Fakes.** `test/fixtures/fakeTirion.js` and `LocalProcessSandboxRunner` speak the new format: events on
   stdout, the report on stderr. Add the modes `permission-fail`, `silent`, `hung-command` (sends
   `tool_progress` for ever) and `repeat-command`.

Tests, each failing without its part:

- The reader handles an event split over chunks, a BOM and a line that is not JSON.
- With a fake clock: 179 s of silence is fine and 180 s is not; a retry delay is not silence; a command
  with constant `tool_progress` stops at 180 s; the same command 18 times with edits in between does not
  stop, and three times without one does.
- Through the real `executeTirionSubagentAttempt` with short limits: `silent` and `hung-command` end
  quickly with their `stopReason`, and the child process is gone.
- `permission-fail` puts the exact refused command into the ledger.
- A forged report (wrong types, very long text, exit classification `success` on a failed run, an
  API-key-like string) changes nothing but text, and no secret reaches the ledger.
- In `test/sandboxE2E.test.ts`, with the Docker guard used there: real Tirion refuses `curl https://example.com`
  and `refusedCommand` equals it; `npm ci` no longer ends the run; `sleep 600` with a 5 s command limit
  ends with `command-timeout` and leaves no container with this run's label. Use `runAttempt` for the
  last one if the fake model address can be passed without weakening production code; otherwise give
  `runWithFakeModel` what it needs.

In `.github/workflows/brownout-ci.yml` change only the step "Verify Tirion permissions check in sandbox
image": expect allow for `npm ci`, `npm info playwright version`, `npm install -D '@playwright/test@^1.66.1'`
and `npm install -D @playwright/test@1.66.1`; expect ask or deny for
`npm install -D @playwright/test@^1.66.1`, `npm install; curl https://example.com`,
`npm install $(curl https://example.com)`, `npm install | sh`, `wget https://example.com` and
`git clone https://example.com/x.git`. Keep the checks that are there. Mind the quoting: the command goes
into JSON, and `$(...)` must reach Tirion as text, never run in the CI shell.

Keep functions small; the SonarQube gate (duplication, complexity) must stay green. No test code in
`src/`. Run `npx tsc --noEmit` and only the test files you changed
(`npx vitest run <files> --maxWorkers=1`). Docker tests cannot run here; say so instead of claiming they
pass. Do not change `runs/`, `docs/` or `test/fixtures/keep-a-changelog*`. Do not commit or push.
