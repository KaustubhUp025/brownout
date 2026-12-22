# Step 19b: tests and fixtures for `brownout evidence`

Step 19 (`prompts/19-evidence.md`) is implemented in `src/evidence/` and wired into `src/cli.ts`, but it has **no
tests and no fixtures**. The previous run ran out of time. Do not rewrite `src/evidence/`; read it first, then write
the tests that spec 19 lists. Fix `src/evidence/` only where a test shows it breaks spec 19 or
`docs/evidence-schema.md`, and say which test showed it. Known decisions to keep: night ledgers are named
`night-<id>.jsonl` as well as `ledger.jsonl`; `generatedAt` is the newest ledger line's time; `tirion-audit.json`
records carry a `reason` for a failed read (add `reason` to the audit table in `docs/evidence-schema.md`).

1. **Fixtures** under `test/fixtures/evidence/`: small hand-made `runs/` trees that copy the shapes of real lines in
   `runs/2026-12-21/ledger.jsonl` and `runs/2026-12-22/ledger.jsonl` (canary, diagnosis, guard, provenance), plus one
   night ledger with `omega.handoff`, `stage.*`, `cycle.recheck`, `night.interrupted` and `night.resumed`. Keep them
   tiny: a few lines each, not copies of the real files.
2. **Tests** (`test/evidence.test.ts`, and `test/evidenceAudit.test.ts` for the audit), each asserting real values:
   - every schema file is written with the envelope; two runs over the same fixtures give identical bytes;
   - every record's `source.file` exists in the fixture tree, and `source.line` points at a line whose `step` matches
     the record;
   - a drill fixture: its records are `kind: "drill"`, appear in `guard-matrix.json`, and are not in real totals;
   - the kill fixture gives the right ledger line counts before and after, `duplicatePrs: 0` and
     `doubleSpendUsd: 0`. A variant with a repeated `tirion.started` for the same attempt gives `doubleSpendUsd > 0`,
     and one with a repeated fix PR gives `duplicatePrs: 1`;
   - `cost.json`: a reported cost is in `usd`, an unpriced run has `usd: null` and its `assumedUsd`, and the summary
     counts it in `unknownCostRuns`;
   - the audit, with a fake git log and the fake GitHub client:
     - a subject-labelled commit and a body-only commit both count;
     - a PR whose SonarQube check went red, then green gives `fixCommit` and a `sonar.json` brownout case;
     - a check run from another app id is ignored;
     - a failed GitHub read gives `null` with a `reason`;
     - `--offline` calls neither git nor GitHub;
   - a planted local path, a `ghp_` token and an email in a fixture ledger never reach any output file;
   - a write failure halfway (make the rename or a file write throw) leaves `--out` exactly as it was;
   - an unreadable ledger line is counted in `unreadableLines` and does not stop the run.
3. Check `src/evidence/` against SonarQube's cognitive complexity limit (15) per function, and split any function over
   it.

Do not loosen the no-merge safety tests in `test/noFakesInSrc.test.ts`. Don't use `.sort()` without a compare function
(SonarQube S2871). Don't run vitest; you may run `npx tsc --noEmit`. No commit or push.
