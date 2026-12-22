# Step 19c: the fixture tests for `brownout evidence`

`src/evidence/` (spec 19) works, and `test/evidence.test.ts` has 4 tests on an empty `runs/`. What is missing is the
fixture tests. Write only these; the audit tests come in a later step. Don't change `src/evidence/` unless a test here
shows it breaks `prompts/19-evidence.md` or `docs/evidence-schema.md`, and then name the test.

1. **Fixtures** in `test/fixtures/evidence/runs/` (tiny; a few lines each, copying the shapes of real lines in
   `runs/2026-12-21/ledger.jsonl` and `runs/2026-12-22/ledger.jsonl`):
   - `2026-12-22/ledger.jsonl` with a canary, a diagnosis, `guard.status` (pending → success), `guard.armed`,
     `guard.receipt` and `guard.provenance` for one fix, plus the canary, diagnosis and guard result files they name;
   - `2026-12-22/night-n1.jsonl`: `night.started`, two `omega.handoff`, `stage.started`/`stage.completed`, a
     `tirion.started` + `tirion.finished` with `costUsd`, an unpriced `llm.call`, `night.interrupted`, `night.resumed`,
     and one `cycle.recheck`;
   - `drill/2026-12-22/ledger.jsonl` with two drill guard blocks (`data.kind: "drill"`);
   - one line that is not JSON, and one line with a planted `C:\Users\someone\x`, a `ghp_` + 36 letters token and
     an email.
2. **Tests** in `test/evidence.test.ts`, each asserting real values:
   - for every record in every output file, `source.file` exists in the fixture tree, and `source.line` points at a
     line whose `step` matches the record;
   - the drill records are `kind: "drill"` and in `guard-matrix.json`, and `summary.guardBlocks.real` does not count them;
   - `kill-test.json`: line counts before the kill and after the resume, `duplicatePrs: 0`, `doubleSpendUsd: 0`. A
     copy of the fixture with the `tirion.started` repeated for the same attempt gives `doubleSpendUsd > 0`, and one with
     a second fix PR for the same repo and base gives `duplicatePrs: 1` (build the variants in a temp folder, don't
     add more fixture files);
   - `cost.json`: the Tirion run has its reported `usd`; the unpriced `llm.call` has `usd: null` and an `assumedUsd`;
     `summary.spend.unknownCostRuns` is 1;
   - `provenance.json`: `guardStates` is `["pending", "success"]` and the merge fields come from `guard.provenance`;
   - `timeline.json` holds both handoffs with their `checkpointId`;
   - the planted path, token and email appear in no output file (read every file as text);
   - the bad line is counted in `summary.unreadableLines` (1) and the run still succeeds;
   - run with `--offline` throughout.

Do not loosen `test/noFakesInSrc.test.ts`. Don't use `.sort()` without a compare function (S2871). Don't run vitest;
you may run `npx tsc --noEmit`, and also type-check the test file with
`npx tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --target ES2022 --skipLibCheck --esModuleInterop test/evidence.test.ts`.
No commit or push.
