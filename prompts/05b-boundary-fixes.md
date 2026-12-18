# Build step 5b: boundary fixes (security review on src/boundary/index.ts, MEDIUM, plus operator findings)

1. **Lockfile regeneration runs in the agent's work dir.** It writes `package.json` into `workDir`
   (following a symlink if one was planted there), and agent-controlled files such as `.npmrc` are
   present during `npm install`.
   - Abort the whole boundary **before any write** when the tree walk reports a violation.
   - Regenerate in a **fresh temp dir created by the host**, containing only the approved
     `package.json` (and nothing else), mounted into the second sandbox.
   - Write with `O_NOFOLLOW` | `O_CREAT` | `O_EXCL` into that fresh dir.
   - Never write into `work/` at all after the agent has run.
   - Add adversarial cases:
     - `package.json` in `work/` replaced by a symlink;
     - `.npmrc` present in `work/` (the boundary rejects it, and the regeneration dir must not
       contain it).
2. Grep the whole of `src/boundary/` and `src/migrator/` for any other `fs.write*` / `fs.copy*` /
   `fs.rename*` whose target is inside `work/` or `snapshot/`. Report each and remove it.
3. Read the clean clone, `snapshot/` and `work/` only via `lstat` plus regular-file reads
   (`O_NOFOLLOW` where available). Report that this holds.

Done when `npm run build` and `npm test` pass. Do not commit. List each change.

## Also fix these (operator verification of step 5, each checked against the source)
4. **The egress proxy is inverted.**
   - In tinyproxy, `Filter` is a **blocklist** unless `FilterDefaultDeny Yes` is set. The current
     config therefore blocks the Gemini API and npm and allows everything else.
   - Set `FilterDefaultDeny Yes`. With `FilterURLs Off`, match on hostnames anchored as
     `^generativelanguage\.googleapis\.com$` and `^registry\.npmjs\.org$`. Keep `ConnectPort 443`.
   - Only allow `CONNECT` to 443; deny plain HTTP.
   - Pin `alpine` to a specific version tag (e.g. `alpine:3.20`), not `latest`. Pin the tinyproxy
     package version if apk allows it.
5. **Fabricated action SHA.** `.github/workflows/brownout-ci.yml` pins `actions/setup-node` to
   `39370e3970a6d050c0800164352a58846399c264`. The real v4.1.0 commit, looked up with
   `gh api repos/actions/setup-node/git/ref/tags/v4.1.0`, is
   `39370e3970a6d050c480ffad4ff0ed4d3fdee5af`. Use the real one. The checkout SHA
   `11bd71901bbe5b1630ceea73d27597364c9af683` (v4.2.2) is correct.
   - Never write a SHA you did not look up.
   - Add a test that parses the workflow and checks every `uses:` is pinned to 40 hex characters.
6. **Adversarial case 13 is empty.** When Docker is present it only asserts `dockerAvailable`.
   - Use `it.skipIf(!docker)` so it reports as **skipped**, not passed.
   - Split it into real cases that build `sandbox/proxy` and a minimal test image (or the sandbox
     image with `--build-arg SKIP_TIRION=1`, so CI needs no Tirion download or key). Bring up the
     internal network and the proxy, then assert:
     - (a) `curl https://example.com` through the proxy fails;
     - (b) a direct connection to `1.1.1.1:443` fails (internal network);
     - (c) `https://registry.npmjs.org/-/ping` through the proxy succeeds;
     - (d) `id -u` is `65534`;
     - (e) writing `/x` fails (read-only rootfs);
     - (f) a host file is not visible inside;
     - (g) `cat /proc/self/status | grep CapEff` shows no capabilities.
   - Always clean up containers and networks in `afterAll`.
   - These run in GitHub Actions on ubuntu-24.04, which has Docker.
7. **Summary honesty.** Do not describe a test as passing or skipped "cleanly" when it asserts
   nothing.
