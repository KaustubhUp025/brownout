# Build step 5g: last 2 Linux failures + env allowlist (CI run 50320322151: 81/83)

CI log: `.reference/ci-50320322151.log`. Everything passes on Linux, including all 8 Docker
isolation cases, except two Migrator tests: the happy path, and pull-the-plug.

1. **The error is swallowed.** The log shows only `runMigratorWorkflow failed: undefined`.
   - `src/crew/migratorWorkflow.ts` (~line 1053) reads `result.error`, but the failure lives
     elsewhere in Omega's result.
   - Find where Omega puts the failing step's error (check the `AgentWorkflowRunner` result and
     events in `node_modules/@future-agi/omega-core` types) and log step + message, sanitized.
   - Add a unit test with a deliberately failing tool step that asserts the message is visible.
2. **Likely root cause: no git identity on the CI runner.**
   - `src/migrator/applyChangeSet.ts:107` runs `git commit` in the clean clone and relies on the
     machine's global `user.name`/`user.email`. The dev laptop has one; GitHub runners and a fresh
     Linux host do not.
   - Commit with an explicit, honest identity: `-c user.name="Brownout" -c
     user.email="brownout@users.noreply.github.com"`. The Tirion attribution stays in the trailers.
   - Verify this by running the two tests with `HOME` pointed at an empty temp dir and
     `GIT_CONFIG_NOSYSTEM=1`, and make that a permanent test.
   - If the real error after item 1 turns out to be something else, fix that instead and say so.
3. **Security HIGH: `LocalProcessSandboxRunner` copies all of `process.env`** (`src/sandbox/runner.ts`
   ~line 96) and only removes a denylist. Any other secret in the parent env reaches the child.
   - Build the child env from an allowlist: PATH, HOME, TMPDIR/TEMP/TMP, and on Windows
     SystemRoot, USERPROFILE, APPDATA, LOCALAPPDATA, ComSpec, PATHEXT.
   - Layer `options.env` on top, then apply the denylist to the final result.
   - Test: set `SOME_OTHER_SECRET=x` in the parent, and assert the child never sees it.
   - If `LocalProcessSandboxRunner` is only used by tests, move it to `test/fakes/` instead (no test
     runners in `src/`), and say which you did.

4. **The sandbox can be bypassed with an environment variable.**
   - `src/crew/migratorWorkflow.ts` (~lines 993–997 and ~1104) and `src/migrator/tirionRunner.ts`
     (~line 74) pick `LocalProcessSandboxRunner` — Tirion **unsandboxed on the host** — whenever
     `BROWNOUT_SANDBOX_RUNNER=local` or `BROWNOUT_TIRION_BIN` is set.
   - That is a one-variable way around the whole step-5 design, and a test switch inside `src/`.
   - Remove both env checks. Production always uses `DockerSandboxRunner` unless a runner is
     passed in explicitly.
   - Move `LocalProcessSandboxRunner` to `test/fakes/`. This settles item 3: there is no host
     runner in `src/` at all.
   - Extend `test/noFakesInSrc.test.ts` to forbid `BROWNOUT_SANDBOX_RUNNER`,
     `BROWNOUT_TIRION_BIN` and `LocalProcessSandboxRunner` in `src/`.

5. **The SonarQube gate is red: 4.0% duplicated new lines, limit 3%.** Remove real duplication; do
   not touch Sonar settings or exclusions.
   - `src/sandbox/runner.ts`: the result parsing and retry loop exist twice (`LocalProcessSandboxRunner`
     and `DockerSandboxRunner`). Extract one exported helper, e.g. `src/sandbox/tirionResult.ts`.
     The runner in `test/fakes/` imports it instead of copying it.
   - `slug()` is duplicated in `src/sandbox/runner.ts:16` and `src/migrator/workspace.ts:28`. Keep one
     in `src/util/`. Its output must not change: existing state paths and labels depend on it.
   - The Omega registry/runtime/saver/onEvent set-up repeats in `canaryWorkflow.ts` (~668, ~734),
     `diagnoserWorkflow.ts` (~627, ~697) and `migratorWorkflow.ts` (~1028, ~1125). Extract one helper
     in `src/crew/`. Run and resume behaviour and ledger events must stay the same.
6. **The real Docker sandbox has never run Tirion, and would fail.** CI builds it with
   `SKIP_TIRION=1`, which hid these:
   - `sandbox/Dockerfile` declares `ARG TARGETARCH` but reads `$ARCH`, which is always empty. Make it
     work with and without BuildKit (fall back to `dpkg --print-architecture`). Use `curl -f` and
     `set -e` so a failed download fails the build. Keep the checksum check.
   - `DockerSandboxRunner.buildDockerArgs` passes `--prompt /task.md`, which sends that literal text.
     It must be `@/task.md`.
   - `DockerSandboxRunner.runAttempt` never passes `HTTPS_PROXY`, and `brownout-egress` is an internal
     network, so Tirion cannot reach Gemini or npm. Always use the sandbox proxy
     (`http://brownout-proxy:8888`, one shared constant) for `tirion` and `lockfile` modes. Never
     inherit the host's `HTTPS_PROXY`. Check `DockerLockfileRegenerator` too.
   - `resumeMigratorWorkflow` skips the Docker check and `ensureSandboxInfra()`. Share one set-up
     function with `runMigratorWorkflow`, so a resume after a reboot works.
   - `sandbox/entrypoint.sh` hides a failed `tirion auth set`. On failure, print a short message that
     does not contain the key, and exit non-zero. Still unset the key before `exec`.
   - On Linux the mounted work folder belongs to the host user, so uid 65534 cannot write to it.
     When `workDir` is mounted and `process.getuid` exists and is not 0, run as the host
     `uid:gid`; otherwise keep 65534. Never run as root. Do not `chmod 777`.
   - `/tmp` is also `HOME`, and 64m is too small for an npm cache plus Tirion state. Raise it to 512m
     and keep `noexec,nosuid`.
   - Test the arguments that `runAttempt` really uses, not just `buildDockerArgs` called by hand.
7. **Free CI check of the real image.** In the Docker-only tests, build the image **with** Tirion
   (no `SKIP_TIRION`) under its own tag, and assert that:
   - `tirion --version` runs in it and reports the version in the Dockerfile;
   - a file can be created in a mounted work folder through the runner's own arguments;
   - `npm install --package-lock-only` works through the proxy.
   No API key and no model call.

Constraints: do not edit `test/fixtures/keep-a-changelog*`. Do not delete or weaken any test. Put no
test switches in `src/`. Docker is not running on this machine: say "not run" for Docker-only tests
and never call them verified.

Done when `npm run build` and `npm test` pass locally. Do not commit or push. List each change.
