# Build step 5d: make CI pass on Linux (run 50310440386: 10 failed / 69 passed) + key out of argv

The full CI log is in `.reference/ci-50310440386.log`. Read it first. Tests pass on Windows but fail
on the ubuntu-24.04 runner. Root causes, as diagnosed by the operator from the log:

1. **Crash/resume child processes can't load TS on Linux.** Log line ~296:
   `Error: Cannot find module '../../src/crew/canaryWorkflow.js'` (from
   `node:internal/modules/cjs/loader`). The children (`test/fixtures/run*Child.ts`) are spawned
   without the tsx loader in effect.
   - Spawn every child the same portable way: `process.execPath` with `["--import", "tsx", <abs
     path>]`, where the abs path comes from `fileURLToPath(new URL(..., import.meta.url))`.
   - Make sure the 4 pull-the-plug tests (canary, scout, diagnoser, migrator) pass on Linux.
   - When a child fails to start, report its stderr instead of only timing out.
2. **The Docker tests don't create what the real runner uses.** `buildDockerArgs()` uses the
   network `brownout-egress` and the image `brownout-sandbox:<tag>`. The test `beforeAll` creates
   different names (`brownout-adv-net`), so every case fails with "network brownout-egress not
   found".
   - Add one shared helper `src/sandbox/infra.ts` with `ensureSandboxInfra({ imageTag, skipTirion })`.
     It builds `sandbox/Dockerfile` (with `SKIP_TIRION=1` support in CI) and `sandbox/proxy`,
     creates the internal network and starts the proxy attached to both the internal network and a
     normal bridge so it can reach out. Also `teardownSandboxInfra()`.
   - Production `brownout migrate` calls `ensureSandboxInfra` too, so tests and prod share it.
   - The Docker tests call it in `beforeAll` with a 10-minute hook timeout, give each case a 120 s
     timeout, and tear down in `afterAll`.
3. **The happy-path Migrator test hits real Docker on CI.**
   - Unit tests always inject the fake `LockfileRegenerator` and the fake sandbox runner.
   - Only `test/adversarial/` Docker cases may use real Docker.
   - Make the Docker detection explicit (`BROWNOUT_DOCKER_TESTS=1` set in CI plus `docker info`
     succeeding), so a dev machine with Docker but no intent doesn't run them.
   - Set `BROWNOUT_DOCKER_TESTS=1` in `brownout-ci.yml` for the test step.
4. **Security review (MEDIUM): secret in process arguments.** `src/sandbox/runner.ts` pushes
   `-e TIRION_GOOGLE_KEY=<value>`, which exposes the key in `ps` and `/proc`. The brief said never
   on the command line.
   - Use the name-only form `-e TIRION_GOOGLE_KEY` and spawn `docker` with an env containing only a
     minimal `PATH`/`HOME` plus `TIRION_GOOGLE_KEY`.
   - Add a test: `buildDockerArgs()` output never contains the key value.
   - Grep all of `src/` for any other secret in argv.
5. The three bare `catch {}` blocks in `src/crew/migratorWorkflow.ts` (around lines 96, 113, 580):
   record each to the ledger, and fail if `git rev-parse HEAD` fails after a commit.

You cannot run Linux or Docker here. Reason carefully from the log, keep each fix minimal, and say
which items can only be confirmed by the next CI run. Done when `npm run build` and `npm test` pass
locally. Do not commit or push.
