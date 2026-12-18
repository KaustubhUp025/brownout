# Build step 5c: lockfile regeneration must run in the sandbox, and must never be invented

Operator verification of `src/boundary/lockfileRules.ts`:
1. **Host runs npm.** `npm install --package-lock-only --ignore-scripts` runs on the **host** via
   `execFileAsync` with `env: { ...process.env }`, so every host secret is in npm's environment.
   The design says the host never runs npm.
   - Regenerate the lockfile in a **second, fresh sandbox container** through `DockerSandboxRunner`
     (a `lockfile` mode):
     - mount only the fresh dir holding the approved `package.json`;
     - the same isolation flags;
     - the egress proxy (npm registry only);
     - `npm_config_ignore_scripts=true`;
     - **no `TIRION_GOOGLE_KEY` or any other secret**.
   - Put this behind a `LockfileRegenerator` interface, with a fake implementation for tests.
2. **The fabricated fallback lockfile.** When npm fails, the code writes a made-up lockfile with
   only a root entry. That passes the audit trivially and would be pushed as a broken lockfile.
   - Delete the fallback.
   - A regeneration failure is a boundary violation (`lockfile.regeneration-failed`, with the
     sanitized npm stderr in the ledger). Nothing is applied or pushed.
   - Also remove the bare `catch {}` blocks in `src/boundary/` and `src/migrator/`. Each error is
     either handled specifically or recorded.
3. **No Docker, no migration.** If Docker is unavailable, `brownout migrate` refuses to start
   (`sandbox.unavailable`, clear message). There is no host fallback for running Tirion or npm.
4. **Docker tests must exercise our runner, not hand-written flags.**
   - Expose `buildDockerArgs()` from `DockerSandboxRunner`.
   - Make the Docker-only adversarial cases (a)–(g) use it, so the test proves the flags Brownout
     actually uses (read-only, cap-drop, uid, network, no extra mounts).
   - Drop `-k` from the curl calls: TLS must verify.
   - Add (h): the lockfile-mode container has no `TIRION_GOOGLE_KEY` in its env.
5. Add tests:
   - a failing regenerator leads to a violation and nothing is applied;
   - the host never calls npm (spy or assert on `execFile` calls).

Done when `npm run build` and `npm test` pass. Do not commit. List each change, and say plainly
what only runs in CI.
