# Step 19: `brownout evidence`: every number judges see, with its source

The site, the README tables and the video must show only numbers produced from real runs (team rule 6). This step
writes them: `brownout evidence --runs runs --out evidence [--offline]` reads the ledgers and result files under
`runs/` (and, without `--offline`, GitHub, read-only) and writes the files defined in **`docs/evidence-schema.md`**.
Follow that file exactly (envelope, `kind`, `source`, field names, `null` for unknown, deterministic order). It is the
contract lane C's site is built against. New files: `src/evidence/*.ts`, `test/evidence*.test.ts`, fixtures under
`test/fixtures/evidence/`. Changed: `src/cli.ts` (one `else if` block and one import) and `src/github/gh.ts` (only if a
read below is missing). Reuse, don't copy: `collectFacts` (`src/report/facts.ts`), `nightCost` and the paid-run
pairing (`src/night/cost.ts`), `loadGuardRecord` (`src/guard/provenance.ts`), and the sanitising helpers
(`src/util/redact.ts`, `src/util/localPaths.ts`).

1. **Reading the runs.** Read every `runs/**/ledger.jsonl`, keeping for each line its file (repo-relative, forward
   slashes) and 1-based line number; that is the `source` of anything taken from it. A line that is not JSON is
   counted in `summary.json` as `unreadableLines` and otherwise skipped. Never throw on one bad file. Result files
   (`canary-*.json`, `diagnosis-*.json`, `migration-*.json`, `verification-*.json`, `guard-*.json`) are read by the
   paths the ledger names, or by their name pattern in the same date folder.
2. **`kind`.** A record is `"drill"` when its source ledger line has `data.kind === "drill"` or `data.drill === true`,
   when its PR title starts `[DRILL]`, or when it comes from a file whose name contains `drill`. Otherwise it is
   `"real"`. Drill records never count in real totals (`summary.guardBlocks.real` and the other real counts).
3. **The files**, each as in the schema:
   - `matrix.json` from the canary results: one record per repo and job, with `regressionClass` from the diagnosis
     where there is one (environment, code, healthy, incomplete).
   - `timeline.json` from `omega`, `omega.handoff`, `stage.*`, `guard.*`, `night.*` and `cycle.recheck` lines, in time
     order, with `checkpointId` and `handoff` where the line has them.
   - `provenance.json` from `guard.receipt`, `guard.status`, `guard.armed`, `guard.disarmed`, `guard.provenance`,
     `guard.already_merged` and the Guard record files; `guardStates` is the ordered list of `brownout/guard` states
     posted for that fix SHA.
   - `guard-matrix.json` from drill records only (lane B's spec 31 writes them); with none, `records: []`.
   - `kill-test.json` from `night.interrupted` / a `night.resumed` after a gap, with the ledger line counts before the
     kill and after the resume, `duplicatePrs` (fix PRs opened twice for one repo and base SHA in that night),
     `doubleSpendUsd` (paid runs started twice for the same migration attempt, priced with `nightCost`) and
     `stagesSkippedOnResume`. Never assume a kill: only lines in the ledger count.
   - `cost.json` from the paid-run pairing in `src/night/cost.ts`; `usd` is the reported cost, never the assumed one
     (`assumedUsd` is its own field, so an unknown cost stays visible).
   - `sonar.json`: target-repo cases from `sonar.remediation` lines (before/after gate and issue counts). Brownout's
     own cases come from item 4.
   - `summary.json` from all of the above, with `sources` pointing at the files and lines it counted.
   - `tables.md`: Markdown tables for the README (summary, matrix, provenance, cost), each number linking to its
     source file.
4. **The Tirion build audit** (`tirion-audit.json`, skipped with `--offline`, which writes `records: []` and
   `summary.tirionAudit: "offline"`). Walk `git log --first-parent main` with `git` as a child process (no shell
   string; arguments as an array). A commit is Tirion-built when its subject or body contains `built by Tirion` in any
   letter case **or** its body has `written by Tirion from prompts/` (specs 15–17 used only the body). For each, record the spec file(s) named in
   the message or added in the commit, the PR that merged it (`repos/{repo}/commits/{sha}/pulls`), and, for every
   commit of that PR in order, the conclusion of the check run named `SonarCloud Code Analysis` whose app id is
   `SONAR_INTEGRATION_ID`. `gate` is the conclusion on the merged head; `failingRules` and the first red commit come
   from a red check run's output title and summary (sanitised; empty when GitHub has none); `fixCommit` is the first
   later commit of the same PR whose check is green. Also write each PR with a red-then-green SonarQube check into
   `sonar.json` with `where: "brownout"`. GitHub reads only; on a failed read, record `null` and the reason, never
   a guess.
5. **Safety.** Every string from a ledger, a result file, git or GitHub goes through the sanitising helpers before it
   is written: no local paths, no tokens, no emails (the files are published). Write into a temporary folder and
   rename into `--out` only after every file was written, so a failed run never leaves half the evidence. Paths
   given to `--runs` and `--out` are resolved with `resolveInside` (`src/util/safePath.ts`) against the working
   directory.

Tests (fixtures: small hand-made `runs/` trees under `test/fixtures/evidence/` that copy the shapes of real ledger
lines in `runs/2026-12-21` and `runs/2026-12-22`, plus a fake git log and the fake GitHub client):
- every file of the schema is written with the envelope, and two runs over the same fixtures give identical bytes;
- every record's `source.file` exists in the fixture tree and `source.line` points at a line whose `step` matches;
- a drill fixture: its records are `kind: "drill"`, appear in `guard-matrix.json`, and are absent from real totals;
- a kill fixture (a `night.interrupted`, then a `night.resumed`): `kill-test.json` has the right line counts, zero
  duplicates and zero double spend; a second fixture with a repeated `tirion.started` for the same attempt gives
  `doubleSpendUsd > 0` and a repeated fix PR gives `duplicatePrs: 1`;
- `cost.json` keeps reported and assumed costs apart, and an unknown cost is not shown as 0 spent;
- the audit: a body-only Tirion commit counts; a PR whose SonarQube check went red, then green gives a `fixCommit`
  and a `sonar.json` brownout case; a check run from another app id is ignored; a failed GitHub read gives `null`
  with the reason; `--offline` makes no GitHub or git call;
- a planted local path, a `ghp_` token and an email in a fixture ledger never reach any output file;
- a write failure halfway leaves `--out` as it was.
Assert real values, not only that nothing threw. Do not loosen the no-merge safety tests in
`test/noFakesInSrc.test.ts`; this command reads GitHub only. Don't use `.sort()` without a compare function (SonarQube
S2871); keep every function under SonarQube's cognitive complexity limit (15). Don't run vitest; you may run
`npx tsc --noEmit`. No commit or push.
