# Build step 5f: no fabricated lockfile in production, no test detection in src/ (CI run 50317821508: 78/82)

CI log: `.reference/ci-50317821508.log`. Docker isolation cases (a)(b)(c)(d)(e)(g)(h) pass on the
real runner. Four tests fail. Operator diagnosis:

1. **A fabricated lockfile is back in production.** `src/boundary/lockfileRules.ts` (around lines
   143–169):
   - When Docker is unavailable, production uses `new FakeLockfileRegenerator(<an empty lockfile>)`.
     That is the made-up lockfile that step 5c removed, under another name.
   - Production also branches on `VITEST`, `NODE_ENV` and `BROWNOUT_DOCKER_TESTS`.

   Fix:
   - `src/` never inspects test environment variables (`VITEST`, `NODE_ENV`,
     `BROWNOUT_DOCKER_TESTS`, `FAKE_*`). Add a test that greps `src/` for them.
   - Production always uses `DockerLockfileRegenerator`. If Docker is unavailable it throws
     `sandbox.unavailable`. It never returns a lockfile it did not get from npm.
   - Move `FakeLockfileRegenerator` (and any other fake) out of `src/` into `test/`.
   - Pass regenerators and sandbox runners explicitly: the migrator workflow / boundary take
     `{ sandboxRunner, lockfileRegenerator }` as parameters, the CLI builds the real ones, and the
     tests pass fakes. Remove the `fakeLockfileContent` parameter path from production code.
   - This fixes the 3 Migrator unit tests that hit real Docker on CI ("Unable to find image
     'brownout-sandbox:latest'"), because they will inject fakes.
2. **Test (f) is wrong, not the sandbox.** It asserts `/etc/shadow` is absent, but every Debian
   image has its own `/etc/shadow`. Replace it with real host-isolation checks:
   - create a unique marker file on the host in a fresh temp dir that is **not** mounted, and
     assert that the container cannot see that path;
   - read `/proc/self/mountinfo` inside the container and assert that the only bind mounts are
     the ones `buildDockerArgs()` declares (`/workspace`, and the task file if present).
3. If the happy-path or pull-the-plug Migrator tests still fail for another reason after item 1,
   find it from the log and fix it.

Done when `npm run build` and `npm test` pass locally. Do not commit or push. List each change.
