# Step 12: `brownout pin`, a pin-only pull request for the Guard to judge

The demo has to answer "why not just pin the old image?". The answer must come from the real Guard deciding on a
real pull request, so the tool makes that PR itself and writes the files `verify` and `guard` read. Nothing here
calls a model or Docker.

## The command

`brownout pin --canary <canary-result.json> [--image <label>]`

- Reads the canary result (`repo`, `baseSha`, `from`, `to`). `--image` defaults to the canary's `from`; check it
  with `assertImageLabel`, and the repo with `assertRepoAllowed`.
- Builds one commit on `baseSha` that changes, in every workflow file, each `runs-on` that is `ubuntu-latest` or
  the canary's `from` to the pinned label. Reuse `rewriteRunsOn` and the branch helpers in `src/crew/laneRuns.ts`
  (`prepareLaneBranches`, `openLanePrs` or what they are built from); do not write a second way to make commits.
  If no `runs-on` changes, stop with an error and open nothing.
- Branch `brownout/pin-<label>-<sha7>`. Draft PR with the title `[brownout] pin <label> (Guard check, not a fix)`
  and a short body: Brownout made this PR to show the Guard deciding on a pin-only change; do not merge it.
- Run twice, it opens no second branch, commit or PR: it reuses the open PR on that branch.
- Writes `runs/<date>/migration-<repo>-pin-<sha7>.json`, a `MigrationResult` that `loadMigrationResult` accepts:
  `outcome: "done"`, `tier: "human-review"`, `to` from the canary, `component: "runner-image"`,
  `tirionCostUsdMicros: 0`, `changedFiles`, the PR, and a new optional field `madeBy: "brownout pin"`. The summary
  says plainly that no agent made this change. Name the file so it never overwrites a real migration file.
- Ledger entries for started, branch, PR and written file, like the other commands. Print the PR URL, the file
  path and the next commands (`verify --migration <file>`, then `guard ...`).
- Add the command to the usage text and to the README's command list.

## The Guard

Do not special-case pins anywhere in `src/guard/`: the block must come from the ordinary checks. If the Guard
report or PR receipt shows how a migration was made, show `madeBy` there when it is set.

## Tests (fake GitHub client, no network)

- The commit changes only `runs-on` lines, only in workflow files, and to the pinned label; a job with another
  `runs-on` (for example `macos-latest` or a matrix expression) is left alone.
- A second run reuses the branch and PR and writes the same file.
- The written file loads with `loadMigrationResult` and carries `madeBy`.
- A repo outside the allowlist and a bad `--image` are refused before anything is written or pushed.
- `decide()` on evidence whose diff is that pin commit blocks on `no_github_changes`, without pin-specific code.

Keep functions small; the SonarQube gate must stay green. Run `npx tsc --noEmit` and only the test files you
changed, one at a time with `--maxWorkers=1`. Do not change `.github/`, `runs/`, `docs/`, `sandbox/` or existing
tests' expectations. Do not commit or push.
