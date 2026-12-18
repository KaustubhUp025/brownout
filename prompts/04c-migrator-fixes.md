# Build step 4c: Migrator fixes found in operator code review (before the first live run)

Fix each item, test it, and say what changed.

1. **Secret leak to the subagent.** `src/migrator/tirionRunner.ts` (around lines 80–84) passes every
   `BROWNOUT_*` env var to Tirion. That includes `BROWNOUT_WEBHOOK_URL`, which is a secret.
   - Pass an explicit allowlist only: the platform vars, `TIRION_GOOGLE_KEY` if set, and in tests
     `FAKE_TIRION_*`.
   - Add a test that `BROWNOUT_WEBHOOK_URL`, `GH_TOKEN`, `GITHUB_TOKEN`, `SONAR_TOKEN` and
     `GEMINI_API_KEY` never reach the child.
2. **`task.md` gets committed into the target's fix branch.** `git add -A` in
   `migratorWorkflow.ts` stages it.
   - Write the task file **outside the repo**, in `.brownout-state/work/<slug>/task.md`, and pass
     `--prompt @<absolute path>`.
   - Stage only the files the precheck approved (`git add -- <files>`), never `-A`.
   - Remove the `task.md` special cases from `precheck.ts`.
   - Test that the pushed commit contains no `task.md`.
3. **Precheck loophole.** `precheck.ts` (around line 113) allows any dotfile (`.npmrc`,
   `.gitattributes`, `.nvmrc`, ...). A `.npmrc` change could redirect the package registry.
   - Remove the rule. Dotfiles are only allowed if they are in the fix surface.
   - Test that a `.npmrc` change is a violation.
4. **Invented co-author.** The commit message says `Co-authored-by: Tirion <tirion@future-agi.com>`.
   That address is made up, and Tirion is Sonar's tool, not Future AGI's. Use trailers with real
   data only:
   `Generated-by: Tirion <version> (session <session_id>)` and `Brownout-run: <runKey>`. Read the
   Tirion version from `tirion --version` once per run.
5. **Swallowed commit errors.** The `catch` after `git commit` ignores every error.
   - "nothing to commit" → the outcome `no-change` (ledger line; nothing pushed; no PR).
   - Any other error is a failure.
6. **Live-run instructions** in your summary had a made-up date path (`runs/2026-03-30`) and a
   token example. Never put token placeholders in docs; `gh auth` is enough.

Done when `npm run build` and `npm test` pass. Do not commit or push.
