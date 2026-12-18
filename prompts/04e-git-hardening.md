> **SUPERSEDED (2026-12-18)** by prompts/05-sandbox-boundary.md: after a Gemini Neon security consult the operator chose to move the trust boundary (sandboxed agent + patch-only transfer + clean clone) instead of hardening a shared clone. Kept as a record.

# Build step 4e: treat the agent's working tree as untrusted (automated review: HIGH)

Tirion (or a prompt injected through the target repo's files) runs with write access to the clone.
After it runs, Brownout executes `git add/commit/push` in that clone with the operator's GitHub
credentials. A planted `.git/hooks/*`, `core.hooksPath`, `core.fsmonitor`, `core.sshCommand`,
`credential.helper`, `url.*.insteadOf` or `includeIf` in `.git/config` would run code or redirect
the push.

Fix in `src/migrator/workspace.ts`, `src/migrator/precheck.ts` and `src/crew/migratorWorkflow.ts`.
Put all git calls behind one helper `src/migrator/git.ts`:
1. **Keep the git dir outside the agent's root.** Clone with `--separate-git-dir` into
   `.brownout-state/work/<slug>/gitdir`, so the agent's sandbox root (the worktree) holds only a
   `.git` file. Before every git call, verify that `.git` is still a file pointing at that gitdir.
2. **Run every git command after the agent with hardened config:**
   - `-c core.hooksPath=<empty dir Brownout owns>`
   - `-c core.fsmonitor=false`
   - `-c core.sshCommand=` disabled
   - `-c protocol.ext.allow=never`
   - `-c credential.helper=` followed by the gh helper Brownout sets itself
   - `--no-verify` on commit and push
   - Minimal env: `PATH`, `HOME` (or `USERPROFILE`), `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0`
3. **Snapshot and verify** a hash of the gitdir `config` and of the `hooks/` listing before
   Tirion runs, then re-check them before any post-agent git command. On a mismatch:
   - abort with `migrator.tampered` in the ledger;
   - push nothing;
   - keep the evidence.
4. Push to an explicit URL, `https://github.com/<allowlisted repo>.git`, built from the allowlist,
   not from `remote.origin.url`.
5. **Tests:**
   - the fake Tirion plants a `pre-commit` hook in the worktree (it must not run);
   - it sets `core.hooksPath` in the gitdir config (detected, aborted, nothing pushed);
   - it rewrites `.git` to point elsewhere (detected).
   - Assert that no hook side effect file was created.

Done when `npm run build` and `npm test` pass. Do not commit or push. Summarize per item.
