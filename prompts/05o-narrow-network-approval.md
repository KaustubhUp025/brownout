# Step 5o: approve only npm, and prove the sandbox network is internal

Step 5n made the sandboxed Tirion approve network access for **any** command. That is too wide. A
security review also found that `ensureSandboxInfra` accepts an existing `brownout-egress` network
without checking that it is internal.

Verified by experiment with the same Tirion version, all three parts together:

- a bare `--allow-network`,
- `--prompt-permission-mode fail-on-ask`,
- user settings with `[permissions] allow = ["NetCommand(npm install)", "NetCommand(npm install *)"]`

let `npm install --ignore-scripts` run and deny any other network command, which ends the run.
Without the rule or without the bare flag, `npm install` is denied. Chained commands such as
`npm install && curl ...` and `npm install --registry=...` are not covered by the rule.

## Changes

1. `src/sandbox/runner.ts`, tirion mode: keep the bare `--allow-network`, and change
   `allow-and-record` back to `fail-on-ask`. Also pass `-e TIRION_HOME=/tmp/.tirion` in tirion mode.
   Update the comment: the settings rule limits which commands may use the network; the internal
   Docker network and the egress proxy limit the hosts.
2. `sandbox/entrypoint.sh`: inside the existing branch that has Tirion and a key, **before**
   `tirion auth set`, write `$TIRION_HOME/config/user-settings.toml` (default `TIRION_HOME` to
   `/tmp/.tirion` and export it; create the folder). Content: a `[permissions]` table whose `allow`
   has exactly `NetCommand(npm install)`, `NetCommand(npm install *)`, `NetCommand(npm view *)`.
   If writing fails, print a safe message and exit 1. Keep the existing key handling unchanged.
3. `src/sandbox/infra.ts`: after the network exists, whether found or just created, run
   `docker network inspect --format "{{.Internal}}" brownout-egress`. If the trimmed output is not
   `true`, throw an error that says the network is not internal and that the user should remove it.
   Do this before starting the proxy. Do not delete the network automatically.
4. `src/migrator/taskTemplate.ts`, Instructions: say that the only network commands allowed are
   `npm install ...` and `npm view ...`, each run on its own (not chained or piped, no `--registry`),
   and that any other network command ends the run.
5. `test/fakes/LocalProcessSandboxRunner.ts`: same flags as `runner.ts`.

Do not change the proxy, its allowlist, the hardening flags or the boundary checks.

## Tests

- Update the step 5n assertion in `test/dockerRunAttempt.test.ts` to `fail-on-ask`, and assert
  `TIRION_HOME=/tmp/.tirion`.
- `ensureSandboxInfra` throws, and never starts the proxy, when inspect reports `false`. Mock
  `execFile`.
- In `.github/workflows/ci.yml`, next to the existing step that checks the real image with Tirion
  installed, add a free check that uses a **dummy** key and makes no model call. Run the image through
  its normal entrypoint with `--read-only`, a `/tmp` tmpfs, `HOME=/tmp` and `--network none`, and
  run `tirion permissions check shell --args '{"command":"..."}'`. The line `decision  <value>` in
  the output must be `allow` for `npm install --ignore-scripts`, and must not be `allow` for
  `curl https://example.com` and for `npm install && curl https://example.com`. The step must fail if
  no decision line is found. Keep all existing CI steps.

Do not weaken or delete any other test. Run `npm run build` once, then stop. Do not run the test
suite, do not commit and do not push. List each change.
