# Step 35m: Brownout tells a new user the truth when something is missing

Found on 23 December with a fresh clone, as a stranger would use it. Repair all of it; keep every message short.

1. **`scout` reports a failure as an empty success.** With `gh` not signed in, a repository that does not exist, or a wrong
   branch, the workflow ends `failed`, but `runScoutWorkflow` returns no jobs, and the command prints "No jobs found.", writes a
   result file and exits 0. `runScoutWorkflow` and `resumeScoutWorkflow` must throw when the status is not `succeeded`, with the
   real reason. The command then prints `Scout failed: <reason>`, writes no file and exits 1. A repository that has workflows
   but no jobs to rank keeps "No jobs found." and exit 0. Check that the night's scout stage records this as a failed stage.
2. **The base branch.** `scout`, `canary`, `migrate`, `ready-setup`, `verify` and `pin` use, in this order: `--ref` (`canary` also
   keeps `--base-ref`), the `baseRef` of the repository in `brownout.config.json`, the repository's default branch on
   GitHub. Never a fixed `main`. One helper decides it, in `src/config.ts` or a new small file next to it. `migrate` uses it only
   where no `ready/<label>` branch exists, as today. The night passes its `baseRef` as today and does not change.
   Verification lanes of the night must keep the base they have now for targets whose `baseRef` is the default branch.
3. **The night with `--max-usd 0` skips every check.** Not signed in, it printed nothing, failed every stage for its whole length
   and exited 0. Before a night starts, also with a budget of 0 and also when it resumes, check that `gh` is signed in
   (`getViewerLogin`). If not: `Night failed: ...`, exit 1, no ledger and no lock left behind. A temporary network error is
   not "not signed in": retry as the client does, then say what the error was.
4. **The night says what it does.** At the start print the night id, its end time, the number of targets, the budget and the ledger
   file; then one line per finished cycle with its outcome, and one per failed stage. Nothing more. The ledger does not change.
5. **`brownout doctor [--repo <owner/name>]`**, read-only, writes no file. One line per check, `ok`, `missing` or `optional`, with
   the one command or setting that repairs it: Node version against `engines`; `gh` found and signed in; the targets of
   `brownout.config.json` (or `--repo`) can be read and their base branch exists; write access to them, because `canary` pushes
   branches; Docker running; `BROWNOUT_ANTHROPIC_KEY`, `SONAR_TOKEN` and `BROWNOUT_WEBHOOK_URL` set or not. **Never print a value,
   a part of one, or its length.** End with which commands work now and which do not. Exit 0 when `scout` and `canary` can
   run, else 1. Use the existing prerequisites code of the night where it fits.
6. **Clear refusals.** A repository that is not in the list: say to add it to `brownout.config.json`, with the exact JSON line for
   that repository, and that Brownout pushes branches and opens draft pull requests there. This check happens before the
   first GitHub call of `canary`. A file argument that does not exist: name the option and the path as it was given, not the
   absolute path. `brownout.config.json` that is not valid JSON: say so, instead of acting as if it were empty.
7. **`--help`, `-h` and `help`** print the usage and exit 0. An unknown command names itself, prints the usage and exits 1. The
   usage also lists `doctor`, `evidence` and `provenance`.

Tests for each point, in a new `test/firstUse.test.ts`, with the fake GitHub client, no network and no real wait. For 5, a
test that sets the three variables to marker values and proves that no output holds them. Existing tests that relied on the
fixed `main` may get a `baseRef` or a default branch in their fake, but none of their assertions may be weakened or removed;
name each one you touch in your final text.

Do not touch `src/report/**`, `src/boundary/**`, `src/guard/**`, `src/evidence/**` or `README.md`: other work is open there. Do not
loosen `test/noFakesInSrc.test.ts`. Give every `.sort()` a compare function. Do not run vitest; you may run `npx tsc --noEmit`.
No commit or push.
