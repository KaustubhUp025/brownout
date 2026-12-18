# Build step 4: the Migrator (Tirion as a supervised Omega subagent)

Read `prompts/00-brief.md`, the existing `src/` code (especially the diagnosis format, the Canary's
GitHub client, `safePath`, `sanitize`, the store and the ledger), and
`.reference/omega-cookbook/52-supervise-cli-subagents/` (README.md and index.mjs).

## Goal
Take a `Diagnosis` (the `axe` job breaks because Playwright 1.60.0 does not support ubuntu-26.04;
the fix surface is `package.json`, `package-lock.json` and the `ci.yml` install step) and produce a
**forward, dual-compatible fix** on a branch of the target fork, with a draft PR. The fix itself is
written by **Tirion running headless as an Omega subagent**. Brownout prepares the workspace, the
task and the policy, supervises Tirion, checks its diff, and pushes.

## Deliver
1. **Workspace `src/migrator/workspace.ts`.**
   - Clone the allowlisted fork into `.brownout-state/work/<slug(runKey)>/repo`, using `git` through
     `execFile` with a token-free HTTPS URL; `gh auth setup-git` provides credentials. Check out the
     base SHA from the diagnosis on a new local branch `tm/fix/<sha7>/<component>-<to>`.
   - Idempotent: an existing clone at the right HEAD is reused, and a dirty tree from a crashed
     attempt is reset to the base SHA, with a ledger line.
2. **Task file `src/migrator/taskTemplate.ts`.** Renders `task.md` for Tirion from the diagnosis:
   - Evidence lines, failed step, component, current declared versions (from the fix surface) and
     the candidate version.
   - **Policy (verbatim in the task):**
     - Do not change any `runs-on` label, `setup-*` version, workflow trigger (`on:`),
       `permissions`, secret, or `pull_request_target`.
     - Do not add `continue-on-error` or `if: false`.
     - Do not delete, skip or weaken tests.
     - Do not pin anything to an older version.
     - Make the smallest change that lets the job pass on **both** ubuntu-24.04 and ubuntu-26.04:
       upgrade the dependency forward, and regenerate the lockfile with `npm install` (not by hand)
       so it stays consistent.
     - If a forward fix is impossible, change nothing and explain why in the final message.
   - Tell Tirion that CI on both images is the real verification and that it cannot run those
     images locally. It may run `npm install` and fast local checks.
   - End with a JSON line Tirion must print last:
     `{"brownout":"done","changed":[...files],"summary":"..."}` or
     `{"brownout":"no-forward-fix","reason":"..."}`.
3. **The Tirion subagent `src/migrator/tirionRunner.ts`.**
   - Build it from `CommandSubagentRunner` + `createShellSubagentProfile` + `LocalSandbox`
     (`inheritEnv: false`) from `@future-agi/omega-core`. Check the export names first.
   - Command: `BROWNOUT_TIRION_BIN` (default `tirion`). Args:
     `--prompt @task.md --format result-json --mode build --access workspace
      --allow-network=registry.npmjs.org --prompt-permission-mode fail-on-ask
      --build-provider-profile google --build-base-model gemini-3.5-flash --timeout <s> -C <repo dir>`.
     Make the provider and model configurable.
   - Pass only the env Tirion needs. On Windows that is `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`,
     `SystemRoot` and `PATH`, where Tirion keeps its stored provider credentials. On Linux it is
     `HOME`, `XDG_*` and `PATH`. Add `TIRION_GOOGLE_KEY` only if set. Never log env values.
   - Parse the result-json: `exit_code`, `exit_classification`, `session_id`,
     `usage.turn.estimated_usd_micros` and `final_text`, plus the final `{"brownout":...}` line.
   - Exit 75 (provider dropped) means retry, at most 2 retries with backoff. Exit 143 is a timeout.
     Any other non-zero exit is a failure. All of these go to the ledger as
     `tirion.started` / `tirion.finished` with session id, exit code, cost and duration.
4. **Diff policy precheck `src/migrator/precheck.ts`.**
   - Deterministic. It is the subset of the Merge Guard that can run before CI, on `git diff` of the
     workspace against the base SHA:
     - No change to any `runs-on`, `setup-*` version, `on:`, `permissions:`, `secrets`, or
       `pull_request_target`.
     - No added `continue-on-error` or `if: false`.
     - No deleted or renamed test files; test file content may change but not lose test cases
       (count `test(` / `it(` occurrences).
     - No version downgrades in `package.json`: compare with semver, adding `semver` if needed.
     - Every changed file must be in an allowlist: the files in the diagnosis fix surface,
       `package-lock.json`, and snapshot or baseline files under test directories.
     - Caps: at most 10 files and 2,000 changed lines, excluding the lockfile.
   - Returns `{ ok, violations[] }`.
   - On violations, give Tirion one more attempt with the violations appended to the task. If it
     still fails, stop, record `migrator.rejected` with the violations, and push nothing.
     This is honest morning-report material.
5. **Crash safety (pull-the-plug).** Tirion is the expensive step, so save its output before any
   remote effect:
   - After Tirion succeeds and the precheck passes, commit locally and save the patch
     (`git format-patch`) plus the Tirion result to the checkpoint store under the run key,
     **before** pushing.
   - On resume:
     - patch saved → re-apply it and never re-run Tirion;
     - remote fix branch already has a commit whose parent is the base SHA → reuse it;
     - open PR for the branch → reuse it.
   - Ledger line `resume.reused` for each.
6. **Push and PR.**
   - Push `tm/fix/<sha7>/<component>-<to>` to the fork, after the allowlist check.
   - Open a **draft** PR to `main` titled `[brownout] fix <component> for <to> @ <sha7>`. Body:
     - the diagnosis (evidence quoted),
     - what changed and why it is forward-compatible,
     - the Tirion session id and cost,
     - a note that the Verifier will run both images, and that nothing merges until the
       SonarQube gate and the Brownout Merge Guard pass.
   - Commit message credits Tirion. Sanitize everything that came from logs.
7. **Omega workflow `src/crew/migratorWorkflow.ts`.**
   - Steps: `load_diagnosis`, `prepare_workspace`, `render_task`, `run_tirion`, `precheck`,
     `save_patch`, `push_branch`, `open_pr`, `write_result`.
   - Checkpointed and resumable. The result goes to `runs/<date>/migration-<repo>-<sha7>.json`.
8. **CLI.** `brownout migrate --diagnosis <file> [--tirion-timeout 1800] [--max-attempts 2]`;
   `brownout resume` covers it too.
9. **Tests.** Use no network and no real Tirion.
   - A **fake Tirion** (a small node script under `test/fixtures/`, invoked through
     `BROWNOUT_TIRION_BIN`). It edits `package.json` in its `-C` directory, writes a result-json,
     and can be told to exit 75, hang, or make a forbidden change (edit `runs-on`).
   - A **local bare git repo** as the remote, so push idempotency is tested for real.
   - Cases:
     - happy path;
     - precheck rejection with retry, then final rejection with nothing pushed;
     - exit-75 retry;
     - timeout;
     - **pull-the-plug**: kill during `run_tirion` → resume re-runs Tirion; kill after
       `save_patch` → resume does **not** re-run Tirion (assert on the fake's invocation count) and
       does not push twice.
   - Plus the precheck rule table and the env passthrough (no parent secrets leak).

## Done when
- `npm run build` and `npm test` pass, with the SonarQube rules clean (no `any`, no duplication,
  no unhandled promises, paths through `safePath`).
- **Do not run the live migration yourself** (nested Tirion inside your sandbox has no network).
  The operator will run `brownout migrate` live.
- Give exact instructions for that live run, and summarize honestly what you did and did not verify.

Do not commit or push.
