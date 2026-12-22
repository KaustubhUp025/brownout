# Step 16: merge provenance and the two-key receipt

Step 15 makes the Guard arm auto-merge and turn `brownout/guard` green last; GitHub then merges into
`ready/<label>`. Nothing yet records *what* GitHub merged and *why it was allowed to*. This step adds a receipt at
Guard time and a provenance record once GitHub has merged (or the PR was closed), polled by the night. Brownout still
never merges. Files: `src/github/gh.ts`, a new `src/guard/provenance.ts`, `src/guard/run.ts`, `src/night/run.ts`
(and `src/night/types.ts`, `src/night/stages.ts` as needed), `src/report/fixState.ts`, `src/report/document.ts`,
`src/cli.ts` (one `else if` block and one import), `test/fakes/FakeGitHubClient.ts`, and new tests.

1. **Read-only GitHub calls.** In `src/github/gh.ts`:
   - `PullRequest` gets `mergedAt?: string` (REST `merged_at`) and `closedAt?: string` (`closed_at`).
   - `listCheckRuns(repo, sha): Promise<Array<{ name: string; status: string; conclusion: string | null; appId: number | null }>>`
     from `repos/{repo}/commits/{sha}/check-runs?per_page=100` (`app.id` → `appId`).
   - `listCommitStatuses(repo, sha): Promise<Array<{ context: string; state: string; description: string; updatedAt: string }>>`
     from `repos/{repo}/commits/{sha}/status` (the combined status: the latest state per context).
   Both read only; add them to the fake with settable lists.
2. **Two-key receipt at Guard time.** In `runGuard`, after the decision and before the final status, build
   `record.receipt` (also ledger event `guard.receipt`):
   `{ fixSha, expectedHeadOid, baseRef, diffSha256, sonar: { projectKey, gate, analysedSha, analysisDate } | null, checks: [{ id, status }] }`.
   - `expectedHeadOid` is the SHA passed to `enableAutoMerge`, or `null` when not armed.
   - `diffSha256` is the SHA-256 hex of the base→fix diff the Guard judged (`evidence.diff.files`, `DiffFile` in
     `src/guard/types.ts`): for each file, sorted by `path` **with a compare function**
     (`(a, b) => a.path.localeCompare(b.path)`), hash `<status> <path> <sha256 of baseContent or "-"> <sha256 of
     headContent or "-"> <headMode or "-">\n` in that order, plus `truncated:<true|false>`. Use the data the Guard
     already read; make no new GitHub call for it. `runGuard` must keep the evidence to do this.
   - `sonar` comes from the verification file's gate result already read by the Guard; **no new SonarQube call**.
     If its `analysedSha` is not the fix SHA, the receipt says so (`sonar.analysedSha` as read) and the Guard's
     existing check decides; do not add a new Guard check.
   Put the receipt in the guard record JSON. It is posted nowhere else.
3. **Provenance** (`src/guard/provenance.ts`): `readProvenance(gh, record: GuardRecord): Promise<Provenance>`.
   - Reads the PR. `outcome` is `"merged"`, `"closed"` (closed unmerged) or `"waiting"` (still open).
   - For `"merged"`: `mergeCommit`, `mergedAt`, `base`; `headAtMerge` (the PR's head SHA) and `headMatches`
     (`headAtMerge === record.receipt.expectedHeadOid`); `checksAtMerge` from `listCheckRuns(fixSha)` (name,
     conclusion, appId) and `statusesAtMerge` from `listCommitStatuses(fixSha)` (context, state);
     `sonarPinned`: true only when a check run named `SonarCloud Code Analysis` with `appId === SONAR_INTEGRATION_ID`
     has conclusion `success`; `guardGreen`: the `brownout/guard` status is `success`;
     `forkMainUnchanged`: `resolveRef(repo, <default branch>)` equals `record.baseSha`;
     `mergeIntoReady`: `isReadyBranch(base)`.
   - `"closed"`: `closedAt`. `"waiting"`: `autoMerge` as read.
   - Every string from GitHub goes through the existing sanitising helpers before it reaches a log or report.
   - The ledger event is `guard.provenance` with the whole object plus `repo`, `prNumber`, `fixSha`, `receipt.diffSha256`.
   - A PR that cannot be read gives `outcome: "unknown"` with the reason; it never throws.
4. **The night polls armed PRs.** In `src/night/run.ts`, each cycle, for every target whose Guard record (the
   `guard` stage file) has `armed: true` and no final provenance yet (`merged` or `closed`, kept in the target's
   saved state so a resumed night does not repeat it), call `readProvenance` and append `guard.provenance`. Do this
   on both paths, including the `cycle.unchanged` one, so a night that is otherwise idle still records the merge.
   A `waiting` result is logged at most once per cycle per PR. No new stage, no change to the stage order, and no
   money spent (it is GitHub reads only).
5. **CLI.** `brownout provenance --guard <guard-file.json>` prints the provenance as a short table and appends the
   ledger event. It exits 0 for merged, 4 for waiting, 5 for closed and 6 for unknown.
6. **Report.** `src/report/fixState.ts` reads the provenance (with `readProvenance`) for each fix in place of its own
   PR read, and `twoKeys` in `src/report/document.ts` prints, for a merged fix:
   `merged into <base> by GitHub at <mergedAt> as <mergeCommit 7>; at merge: SonarCloud (app 12526) <conclusion>,
   brownout/guard <state>; head <matches|DOES NOT MATCH> the armed SHA; fork main <unchanged|MOVED>`, and the
   receipt's `diffSha256` (first 12 characters). Keep the existing text for armed, not-armed and closed fixes. Keep
   the escaping in `src/report/render.ts` unchanged.

Tests (new `test/provenance.test.ts`, plus the existing report and night tests, all with
`test/fakes/FakeGitHubClient.ts`):
- the receipt's `diffSha256` is stable when the files come in a different order, and changes when one file's head content or mode changes;
- the receipt carries `expectedHeadOid` only when armed, and the gate values from the verification file;
- provenance for a merged PR: all fields above; `sonarPinned` is false when the SonarQube check comes from another
  app id or is not `success`; `headMatches` false when the merged head differs; `forkMainUnchanged` false when the
  default branch moved;
- closed, waiting and unreadable PRs give their outcomes and never throw;
- a night with an armed fix appends `guard.provenance` on an unchanged cycle, stops after `merged`, and does not repeat
  it after a resume from saved state;
- the report line for a merged fix, with the values from the fake.
Do not loosen the no-merge safety tests in `test/noFakesInSrc.test.ts`; the two new calls are reads and need no
change there. Don't use `.sort()` without a compare function (SonarQube S2871); keep every function under SonarQube's
cognitive complexity limit (15). Don't run vitest; you may run `npx tsc --noEmit`. No commit or push.
