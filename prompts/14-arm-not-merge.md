# Step 14: arm, don't merge. GitHub merges a fix only when SonarQube and the Guard both pass

The rubric's "Best" tier: nothing gets merged until SonarQube passes it. Brownout must never hold the power to
merge unchecked code, and a team's `main` stays human-merged. So GitHub enforces the rule, and Brownout only arms
GitHub's own auto-merge on a separate branch.

## 1. `brownout ready-setup --repo <owner/name> --to <label>`

For a repo in the allowlist that is a fork (refuse otherwise, before any change):
- Create the branch `ready/<label>` at the default branch's head if it does not exist.
- Turn on the repo setting "Allow auto-merge" (`allow_auto_merge`).
- Create or update one repository ruleset named `brownout-ready`, enforcement `active`, targeting
  `refs/heads/ready/*`, with an empty bypass list, and these rules: `deletion`, `non_fast_forward`,
  `pull_request` (0 approvals), and `required_status_checks` with the contexts `brownout/guard` and
  `SonarCloud Code Analysis` (both configurable with `--require <context>`, repeatable, replacing the defaults).
- Idempotent: a second run changes nothing. Print what it changed and the public URL
  `https://github.com/<repo>/rules`. Ledger entries for each change.

## 2. Fix PRs target the ready branch

When `ready/<to>` exists on the repo, `migrate` opens the fix PR against it instead of the default branch, and
`pin` does the same. Everything that checks the PR base (`readFixPr`, the Guard's evidence) must accept that base;
the base SHA stays the migration's base. When the branch does not exist, nothing changes from today.

## 3. The Guard posts a real status, and arms only on pass

- `guard` posts a commit status on the fix SHA with context `brownout/guard`: `success` for pass, `failure` for
  block or review, a description under 140 characters (verdict plus the failed check names), and `target_url` the PR.
- Only when the verdict is `pass` and the PR base is a `ready/` branch: mark the draft PR ready for review and
  enable auto-merge (squash) through the GitHub API. Never call a merge, never arm for review or block, never
  arm a PR whose base is the default branch. Ledger records `guard.status` and `guard.armed`.
- A night's guard stage does the same. The morning report shows per fix a "two keys" line: SonarQube gate with
  its link, `brownout/guard` with the verdict, and armed / merged (with the merge commit, read from GitHub) /
  not armed and why.
- Add `ready-setup` to the CLI, the usage text and the README; in the README one line: GitHub merges a fix into
  `ready/<label>` only after both `brownout/guard` and SonarQube pass; Brownout can only arm, and `main` is merged
  by people.

## Tests (fake GitHub client; no network)

- `ready-setup` sends the exact ruleset body (empty bypass list, both contexts, target `refs/heads/ready/*`) and
  the auto-merge setting; a second run sends no change; a non-fork and a repo outside the allowlist are refused
  before any request.
- `migrate` and `pin` open their PR against `ready/<to>` when it exists, and against the default branch otherwise.
- The Guard posts `success` on pass and `failure` on block and review, with the right context and SHA; it arms only
  for pass on a `ready/` base, and never calls a merge endpoint in any case.
- The report shows the two keys line for an armed fix, a merged fix and a blocked fix.

Keep functions small. The SonarQube gate must stay green. Run `npx tsc --noEmit` and only the test files you
changed, one at a time with `--maxWorkers=1`. Do not change `.github/`, `runs/`, `docs/`, `sandbox/` or existing
tests' expectations. Do not commit or push.
