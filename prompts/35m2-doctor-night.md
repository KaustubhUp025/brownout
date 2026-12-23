# Step 35m2: three small texts of step 35m

1. `brownout doctor` lists `night` only under "Needs more", but `night --max-usd 0` needs neither Docker nor a key. In
   `src/doctor.ts`, list `night --max-usd 0` with the needs of `canary`, and the present entry as `night (with a budget)`.
   Exit code and all else stay.
2. When GitHub answers 404 for the repository or the branch, `scout` and `canary` say only `HTTP 404: <url>`. Print instead:
   `<repo> was not found, or your gh account cannot read it.` when the repository itself cannot be read, and
   `<repo> has no branch or commit '<ref>'.` when the repository can be read but the ref cannot. A repository without a
   `.github/workflows` folder on an existing branch: `<repo> has no GitHub Actions workflows on '<ref>'.`, exit 1 as now. Any
   other error keeps its own text. Do this in one small helper used by both commands in `src/cli.ts`; do not change
   `src/github/gh.ts`, and make extra GitHub reads only after a 404.

3. In `src/night/run.ts`, the start line says `1 targets`, and the test of point 4 in `test/firstUse.test.ts` expects `targets: 1`
   and fails in CI. Change the line, not the test: `ends <time>, targets: <n>, budget ...`.

Tests for 1 and 2 in `test/firstUse.test.ts`; no other assertion changes. Touch only `src/doctor.ts`, `src/cli.ts`, `src/night/run.ts`, at most one new small
file, and that test. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
