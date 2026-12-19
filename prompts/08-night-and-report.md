# Step 8: the unattended night run and an honest morning report

Read `src/cli.ts`, `src/crew/`, `src/guard/run.ts` and `src/store/` first. Reuse the existing
workflows; do not copy them. The log of this run is submitted as evidence, so **nothing may look like
more than it was**.

## Part A: `brownout night`

`brownout night [--hours 7] [--interval-minutes 30] [--max-usd 1.00] [--from ...] [--to ubuntu-26.04]`

1. Until the deadline, run a cycle for each configured target: scout, canary, diagnose, migrate,
   verify, guard. Each stage starts only if the one before it gave a usable result. Nothing is ever
   merged.
2. **No invented work.** If `main` of the target, the image manifest and the fix PR head are the same
   as in the last finished cycle, record `cycle.unchanged` with those values and wait. Never repeat a
   paid or GitHub-changing stage to fill time.
3. **Spending.** Before each migration and each model call in the Diagnoser, add up the recorded cost
   of this night from the ledger. If the recorded cost has reached `--max-usd`, skip paid stages and
   record `budget.reached`. A migration whose cost is unknown counts as $0.05. State in the report that
   a single attempt can go over the limit. One migration attempt per base SHA in a night.
4. **Crash and resume.** Save the night's state (id, start, deadline, cycle number, stage) in the
   `CheckpointStore` after every change. Starting `brownout night` again before the deadline continues
   the same night and resumes the unfinished stage; it records `night.resumed` with the time of the
   last event before the gap. Only `--new` starts another night before the deadline.
5. Only one night process may run. Use a lock file with the process id, and take over the lock of a
   process that no longer exists.
6. Write a `heartbeat` event at least every 5 minutes, with the cycle and stage, also while a stage is
   waiting. It comes from the live process, so a gap in heartbeats is real downtime.
7. An error in a stage is recorded with its reason and ends that cycle, not the night. After 3 failed
   cycles in a row, double the wait, up to 2 hours. On SIGINT or SIGTERM, record `night.interrupted`
   and exit without marking anything as finished.
8. At the deadline, record `night.finished` and write the report.

All ledger entries of a night go into one file, `runs/<start date>/night-<id>.jsonl`, even after
midnight UTC, with the stages' own entries included.

## Part B: `brownout report`

`brownout report --night <id> [--slack]`, also called at the end of a night. It writes `report-<id>.md`
and `report-<id>.html` next to the ledger. It uses no model; every statement comes from the ledger or
a result file.

- First line: what needs the reader's attention, or that nothing does.
- **Run facts:** start, end, time alive (from heartbeats), every gap over 10 minutes with its start
  and end, number of resumes, cycles with work, unchanged cycles.
- **Result per target:** regressed jobs, cause and evidence, fix PR, job results on both images,
  SonarQube gate, Merge Guard verdict with every check that did not pass. Link to the real runs.
- **What went wrong:** every failed stage, rejected fix, missing log, `needs-human` and budget stop,
  with its reason. This section is always there; it says "Nothing was recorded" only if that is true.
- **Cost:** recorded dollars and the number of runs with unknown cost.
- **Not covered:** anything that was skipped, and why.

If the ledger is incomplete, has invalid lines, or has no `night.finished`, the report says so at the
top. It never fills in a missing value.

Sanitise every value. Escape it for HTML, and for Markdown and Slack so that text from a target
repository cannot add links, mentions or formatting. Only `https://github.com/` and
`https://sonarcloud.io/` addresses become links. The HTML is one file with inline CSS, no scripts and
no external requests; it must be readable on a phone and in dark mode.

`--slack` posts a short summary to `BROWNOUT_WEBHOOK_URL`: attention line, verdicts, gaps, cost and PR
link. Accept only `https://hooks.slack.com/`. Never log the address, also not in errors. A failed post
is recorded and does not fail the night. `brownout night` posts only when it gets `--slack`.

## Tests

Use a fake clock and injected stages. No test may wait in real time, call the network or a model.

- A night with one fix: each stage once, then only `cycle.unchanged`.
- Kill the real process in the middle of a stage and start it again: the same night continues, nothing
  is paid for or opened twice, and the report shows the gap.
- Budget reached; unknown cost; a failed stage; 3 failures in a row; a second process is refused; a
  stale lock is taken over.
- Report: an invalid ledger line, a missing finish, a hidden failure (each must be visible), and
  hostile job names in Markdown, HTML and Slack.
- The webhook address never appears in output, ledger or report.

Do not touch `sandbox/`, `src/guard/decide.ts`, `docs/`, existing files in `runs/` or
`test/fixtures/keep-a-changelog*`. Do not weaken, skip or delete any test. Keep functions small; the
SonarQube gate allows no new bugs and at most 3% duplicated lines, and sorting needs a compare
function. Run `npm run build` and the test files you changed, once each, then stop. Do not commit or
push. List each change, and say plainly what you did not verify.
