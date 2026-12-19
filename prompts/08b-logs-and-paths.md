# Step 8b: three problems found by a real two-minute night

## Part 1: `getJobLog` in `src/github/gh.ts` fails with a current `gh`

With `gh` 2.106.0, `gh api .../actions/jobs/<id>/logs` exits 1 with: `the response contains terminal
escape sequences; pass --allow-escape-sequences to output it anyway`. Older versions do not know that
flag. So call it as today, and only when it fails with that message, call it once more with
`--allow-escape-sequences`. Every other error keeps its current behaviour. The log is untrusted: check
that colour codes are removed before an excerpt is matched, saved, shown or sent to a model, so that
`\u001b[31mError` matches like `Error`. Add what is missing, in one shared place.

## Part 2: a saved canary without a log excerpt

Canary results saved by an older version have no `logExcerptPath`, and an excerpt file can be gone.
Today the Diagnoser then records `log.missing` and answers "unknown", although the log still exists.
Before giving up, it must read the log of **that same job**: take the job id from the job's own `url`,
accepted only if it is exactly `https://github.com/<the canary's repo>/actions/runs/<n>/job/<n>`. Use
the existing excerpt function with the job's `failedStep`. Record `log.recovered` with the job id.
Never use a log of another job or run. An empty or 404 log stays `log.missing`; other errors are thrown.

## Part 3: local paths in ledgers

Ledgers and reports are published. Entries now contain absolute paths, for example in
`load_canary_result`, `write_diagnosis` and `tirion.started`. In `Ledger.append` and
`NightJournal.append`, through one shared function, change every string inside `data`, at any depth:
the working directory becomes `.`, then the temp directory `<tmp>`, then the home directory `~`. Handle
both slash styles, and upper or lower case on Windows. Match whole path segments only. Do not change
the caller's object or the result files, and make sure that no code reads such a path back from a
ledger to open it. Do the same for the paths that `brownout night` and `brownout report` print.

## Tests

- Part 1: the refusal followed by a retry; an old `gh` gets no new flag; another error is not retried;
  a coloured log gives the right signature match.
- Part 2: recovered from the same job; a URL of another repository or a malformed one is refused; 404.
- Part 3: nested values, both slash styles, a similar but different folder name left alone.

Do not touch `sandbox/`, `src/guard/`, `docs/`, existing files in `runs/` or
`test/fixtures/keep-a-changelog*`. Do not weaken, skip or delete any test. Run `npm run build` and only
the test files you changed, once each, then stop. Do not commit or push. Say what you did not verify.