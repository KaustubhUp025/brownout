# Step 5n: let the sandboxed Tirion run npm, and record the cost of failed runs

The first live migration failed. Tirion read two files, asked to run an npm command, and was denied:
`permission: shell, denied under fail-on-ask: Network access needs your approval`. The ledger then
recorded `costMicros: 0` although the run cost $0.02.

Verified by experiment with the same Tirion version:

- `--allow-network=registry.npmjs.org` never covers `npm install`, because that command names no
  host. Tirion says only a bare `--allow-network` covers it.
- `--allow-network` with `--prompt-permission-mode allow-and-record` works behind a proxy that
  allows only `generativelanguage.googleapis.com` and `registry.npmjs.org`.
- A failed run's result JSON has `usage.session.estimated_usd_micros` and no `usage.turn`.

## Changes

1. `src/sandbox/runner.ts`, tirion mode of `buildDockerArgs`: replace
   `--allow-network=registry.npmjs.org` with a bare `--allow-network`, and `fail-on-ask` with
   `allow-and-record`. Add a short comment: the flag only answers Tirion's own prompt; the internal
   Docker network and the egress proxy are what limit the hosts.
   Because of that, tirion mode must never run on another network: throw an error if `mode` is
   `tirion` and `network` is not `brownout-egress`, unless an existing test needs a different
   name. If one does, leave the test alone, skip this check and say so.
2. `src/sandbox/tirionResult.ts`: read the cost from `usage.turn.estimated_usd_micros`, else from
   `usage.session.estimated_usd_micros`, else 0.
3. `test/fakes/LocalProcessSandboxRunner.ts`: use the same two flags as `runner.ts`.

Do not change the proxy, its allowlist, the Docker network, the container hardening flags, or the
boundary checks.

## Tests

Add to the existing `test/dockerRunAttempt.test.ts`:

- The tirion arguments contain exactly `--allow-network` and
  `--prompt-permission-mode allow-and-record`, and still contain `--network brownout-egress` and
  `HTTPS_PROXY=http://brownout-proxy:8888`.
- A failed run whose JSON has only `usage.session` reports that cost. Reuse the existing fake-command
  approach in the tests; do not add a new fake framework.

Do not weaken or delete any test. Run `npm run build` once, then stop. Do not run the test suite, do
not commit and do not push. List each change.
