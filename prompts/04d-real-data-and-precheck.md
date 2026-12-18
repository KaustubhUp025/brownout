# Build step 4d: fabricated default SHA + precheck security (blocking the first live migration)

## 1. Fabricated base SHA (critical — Brownout must never invent data)
The live `brownout migrate` failed with
`fatal: reference is not a tree: 08d0df5c1234567890abcdef1234567890abcdef`.
- `src/crew/migratorWorkflow.ts:114` and `:800` default `baseSha` to a made-up SHA
  (`process.env.BROWNOUT_BASE_SHA ?? "08d0df5c1234…"`). `src/github/gh.ts:448` uses it as a default
  too.
- The real SHA (`08d0df5a7e93b71d902def8be0f0d40025b56289`) is in the canary result. The diagnosis
  file does not carry it.

Fix:
- The diagnosis output (`runs/<date>/diagnosis-*.json`) becomes an object
  `{ repo, baseSha, sha7, from, to, canaryResultPath, diagnoses: [...] }`, with values copied from
  the canary result. Keep the reader backward-compatible with the current array format by
  following `canaryResultPath` or the canary file of the same `sha7`. If the full SHA cannot be
  found, **fail with a clear error**.
- The Migrator takes `repo`, `baseSha`, `from` and `to` **only** from the diagnosis or canary data.
  Remove the `BROWNOUT_BASE_SHA` env fallback and every hard-coded SHA in `src/`. Validate the SHA
  with `^[0-9a-f]{40}$`.
- Test constants stay in `test/` only. `FakeGitHubClient` must take the SHA as a required
  argument, with no default.
- Add a test asserting that `src/` contains no 40-hex literal (a grep in the test).
- Regenerate the live diagnosis files by running
  `npx tsx src/cli.ts diagnose --canary runs/2026-12-18/canary-KaustubhUp025-keep-a-changelog-08d0df5.json`
  (deterministic mode, no LLM) and confirm they contain the real full SHA.

## 2. Precheck security (automated review: HIGH + MEDIUM)
In `src/migrator/precheck.ts`:
- **HIGH.** New or untracked files are approved by path alone, and `isBaselineOrSnapshot` and the
  `*.test.*` / `*.spec.*` exemptions could approve files under `.github/`.
  - Never auto-approve anything under `.github/`, or executable config (`.npmrc`, `.yarnrc*`,
    `*.sh`, `Makefile`, `package.json` `scripts` changes, `.husky/`).
  - Reject any new file under `.github/workflows` outright.
  - Run the content checks on untracked files too: stage with `git add -N` before diffing, or read
    the full content of new files.
  - Restrict the snapshot and test exemptions to known test directories outside `.github/`.
  - Any change to `package.json` `scripts` is a violation.
- **MEDIUM.** The workflow checks are regexes over added lines. Instead:
  - Parse the base and modified workflow YAML with `yaml` and compare the security-relevant keys
    semantically, per job and step: `on`, `permissions`, `runs-on`, `continue-on-error`, `if`,
    `uses` (including `setup-*` refs and `with` versions), `env`, and any `secrets` reference in
    any syntax.
  - A workflow change that touches any of these is a violation.
- Tests for each:
  - a new `.github/workflows/evil.yml`;
  - a modified `x.spec.yml` under `.github`;
  - `continue-on-error` in flow style (`{continue-on-error: true}`);
  - `secrets` via `${{ secrets['X'] }}`;
  - an added `scripts.postinstall`;
  - an untracked file with forbidden content.

Done when `npm run build` and `npm test` pass and the regenerated diagnosis has the real SHA. Do
not commit or push. Summarize per item.
