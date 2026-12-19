# Step 9: prove the night's real stages work together, and fail early when something is missing

`test/night.test.ts` uses scripted stages. Of the real ones in `src/night/stages.ts`, only the canary
stage has a test. The first unattended run must not be the first time they meet.

## Part 1: check before the first stage

Before the first cycle of a new or resumed night with `--max-usd` above 0, check what the later stages
need: the model key (`MODEL_KEY_ENV`), `SONAR_TOKEN`, and a working Docker. Report every missing item
at once, by name only, never a value, and exit 1 before any stage, lock or ledger is created. With
`--max-usd 0` no paid stage can run, so check nothing. Make the check injectable for tests.

## Part 2: the whole chain through the real workflows

Let `WorkflowDeps` take an optional sandbox runner, lockfile regenerator, SonarQube client and verifier
timings. The defaults stay as they are, and `brownout night` passes none of them. In a new test file,
run `runNight` with `workflowStages`, `FakeGitHubClient`, the existing sandbox, lockfile and SonarQube
fakes and the fake clock:

1. One regressed job: every stage completes once; one fix PR; the guard gives a verdict from the files
   of the real stages; the next cycle is `cycle.unchanged`; the report shows the fix PR, both images'
   job results, the gate, the verdict and the recorded cost; nothing is merged.
2. The process stops after the agent finished and before the fix PR is opened. Starting again finishes
   that migration with one agent run and one PR in total.
3. The agent finds no forward fix: verify and guard are skipped, and the report says why.

If a real stage does not fit the next one, fix it in `src/night/`. If the fault is in `src/crew/`, fix
it there with the smallest change and say so plainly.

## Part 3: report text

`report-*.md`, `report-*.html` and the Slack text can still contain local paths from result files. Put
every value through `hideLocalPaths` in the one place where values are escaped, with a test.

Do not touch `sandbox/`, `src/guard/`, `docs/`, existing files in `runs/` or
`test/fixtures/keep-a-changelog*`. Do not weaken, skip or delete any test. No test may wait in real
time for more than a few seconds, call the network or a model. The SonarQube gate allows no new bugs
and at most 3% duplicated lines. Run `npm run build` and only the test files you changed, then stop. Do
not commit or push. Say what you did not verify.