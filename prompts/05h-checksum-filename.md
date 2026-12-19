# Build step 5h: checksum filename + two test gaps (CI run 50493795297: 87/90)

Edit only the two files named here. Do not explore the rest of the repo. The cause is confirmed.

1. `sandbox/Dockerfile`: the real image fails to build with
   `tirion-x86_64-unknown-linux-musl.tar.gz: FAILED open or read`.
   - The published `.sha256` file names the original asset, but we save it as `/tmp/tirion.tar.gz`.
   - Save both downloads under their original names
     (`/tmp/tirion-${TIRION_ARCH}-unknown-linux-musl.tar.gz` and the same plus `.sha256`), then run
     `sha256sum -c` on that checksum file and extract that archive.
   - Keep the checksum check strict. Do not rewrite the checksum file, use `--ignore-missing` or
     skip it. The archive has `tirion` at its top level; extract only that member.
2. `test/adversarial/adversarial.test.ts`:
   - The test "DockerSandboxRunner.buildDockerArgs includes --user matching host uid:gid on Linux..."
     never asserts `--user`. Assert the value after `--user`: the host `uid:gid` when
     `process.getuid` exists and is not 0, otherwise `65534:65534`.
   - Add a test of the arguments `DockerSandboxRunner.runAttempt` really uses: mock
     `executeTirionSubagentAttempt` from `src/sandbox/tirionResult.ts` (vitest `vi.mock` with
     `importOriginal`, or `vi.spyOn`), call `runAttempt`, and assert the captured args contain
     `@/task.md`, `HTTPS_PROXY=http://brownout-proxy:8888` and the work folder mount, and never the key
     value. The mock must not affect other tests; use a new file
     `test/dockerRunAttempt.test.ts` if that is cleaner.

Do not weaken or delete any test. Put no test switches in `src/`. Docker is not running here: say
"not run" for Docker-only tests. Run `npm run build` and only the test files you changed, then stop.
Do not commit or push.
