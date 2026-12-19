# Step 8c: one Linux failure and one SonarQube finding

1. **Linux CI:** `test/storeAndLedger.test.ts`, "handles both slash styles, and either case on Windows",
   fails with: expected `"\."` to be `"."`. In `src/util/localPaths.ts` the leading separator of a
   POSIX folder is matched once, so JSON-escaped text such as `"\\home\\user"` keeps one backslash.
   Fix the code, not the test: a leading separator is one `/`, or a run of one or more backslashes.
   `file:///home/...` must keep the slashes of the URL. The lookbehind must still prevent a match that
   starts inside a longer path. Add a test that checks the rule for a POSIX folder on every system, so
   that this is also caught on Windows; a small parameter for the folder list is fine.
2. **SonarQube S6324** (5 times, `src/util/sanitize.ts:5`): control characters in a regex literal. Build
   the same pattern from named constants such as `const ESC = String.fromCharCode(27)`. No `NOSONAR`
   and no rule changes. The behaviour stays identical.

Run `npx tsc --noEmit` and the test files you changed, once each, then stop. Change nothing else. Do
not commit or push.