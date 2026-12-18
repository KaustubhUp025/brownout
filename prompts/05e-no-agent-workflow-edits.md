# Build step 5e: agents never change CI workflows (security review HIGH) + key hygiene

1. **HIGH (`src/boundary/pathRules.ts`).** Any `.github/workflows/*` file is approved by path even
   when it is not in the fix surface. `run`/`with` value changes only lower the tier to
   `human-review`. A changed `run:` step executes on GitHub's runners as soon as the PR triggers
   CI, so review tiers don't protect anything.
   - **Any change under `.github/`, by the agent, is a hard violation**
     (`workflow.agent-edit-forbidden`). Remove the workflow-edit allowance and the
     `run`/`with` tier path.
   - If the diagnosis says the fix genuinely needs a workflow change (for example a `setup-*`
     input), the Migrator does **not** push. It records a `needs-human` outcome with the proposed
     diff (sanitized, as text) for the morning report.
   - Update adversarial case 8/9 expectations and add: the agent changes a `run:` line →
     violation, nothing pushed, outcome `needs-human`.
   - Replace substring secret detection in YAML with YAML-aware detection: walk every scalar and
     match `${{ secrets.* }}`, `secrets[...]`, `github.token` and `GITHUB_TOKEN`.
2. **MEDIUM (`src/sandbox/runner.ts`, `sandbox/entrypoint.sh`).** If 5d has not already done so:
   - pass the key name only (`-e TIRION_GOOGLE_KEY`) and set its value only in the spawned docker
     client's env;
   - in `entrypoint.sh`, run `tirion auth set google --local` from the env var, then
     `unset TIRION_GOOGLE_KEY` before `exec tirion ...`, so Tirion's own tool subprocesses never
     inherit it;
   - add a test that reads `entrypoint.sh` and asserts the `unset` comes before `exec`.

Done when `npm run build` and `npm test` pass. Do not commit. List each change.

3. **Fixture fidelity.** `test/fixtures/package.json` is meant to be a faithful copy of the target
   repo's `package.json`. Step 5d added `"type": "module"` to it to stop Node treating
   `test/fixtures/*.ts` as CommonJS. That makes the fixture no longer match the real file.
   - Revert that line.
   - Rename the fixture to `test/fixtures/keep-a-changelog.package.json`, and the lockfile fixture
     likewise to `keep-a-changelog.package-lock.json`, so Node never treats them as package
     manifests.
   - Update every reference (test/diagnoser.test.ts, test/fixtures/runDiagnoserChild.ts, …).
   - Note in `test/fixtures/README.md` that both are verbatim copies of the target's files at
     08d0df5.
