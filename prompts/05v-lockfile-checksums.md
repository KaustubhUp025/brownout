# Step 5v: npm checksums are not secrets, and a failed run must exit non-zero

In a live run the model made the right fix (`@playwright/test` ^1.60.0 to ^1.66.1) and the boundary
rejected it: `High-entropy secret candidate detected in line 297 of 'package-lock.json'`. The three
lines are npm's own checksums, such as `"integrity": "sha512-<base64>=="`. Every dependency upgrade
would be rejected. The CLI then printed "No migration result available." and exited with code 0.

## Part 1: `src/boundary/secretRules.ts`

Skip **only the entropy check**, and only for a line that meets all of these:

- The file is `package-lock.json` at the repository root.
- The whole line is an `integrity` entry: optional whitespace, `"integrity": "sha512-`, exactly 86
  base64 characters, `==`, the closing quote, an optional comma, and nothing else.

`SECRET_PATTERNS` must still run on every line, these included. Do not raise the threshold, do not skip
the file, and do not exempt any other field, hash type or file.

Why this is safe, for a short comment: the agent's lockfile is discarded and regenerated from the
approved `package.json`, so text hidden there never reaches the pull request.

## Part 2: `src/cli.ts`

`migrate`, and `resume` for a migrator run, must exit with code 1 when the workflow failed or gave no
result, and print the reason (the failed step's error) after sanitising it. `no-forward-fix` and
`needs-human` are valid results and keep exit code 0. Put the decision in a small exported function so
it can be tested without starting a process. `runMigratorWorkflow` may return the error if it does not
already.

## Tests

`test/fixtures/playwright-upgrade/` holds the real files from that upgrade: `base-package.json`,
`base-package-lock.json`, `upgraded-package.json` and `upgraded-package-lock.json`. Do not edit them.

1. `checkBoundary` on those real files, with an injected regenerator that returns the upgraded
   lockfile: `ok` is true and there are no violations.
2. Still rejected, one case each: a high-entropy token in another field of `package-lock.json`; the
   same token in `package.json`; an `integrity` line with the wrong length; an `integrity` line with
   extra text after it; a valid-looking `integrity` line in a file that is not the root lockfile; a
   value matching `SECRET_PATTERNS` inside `package-lock.json`.
3. The exit code function: failed is 1, no result is 1, `done`, `no-forward-fix` and `needs-human`
   are 0.

Build fake secrets in tests by joining strings, so that secret scanners do not flag the repository.

Do not touch `sandbox/`, `docs/`, `runs/` or `test/fixtures/keep-a-changelog*`. Do not weaken, skip or
delete any test. Run `npm run build` and the test files you changed, once each, then stop. Do not
commit or push. List each change, and say plainly what you did not verify.