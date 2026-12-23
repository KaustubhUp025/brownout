# Step 35m2: two small texts of step 35m

1. `brownout doctor` lists `night` only under "Needs more", but `night --max-usd 0` needs neither Docker nor a key. In
   `src/doctor.ts`, list `night --max-usd 0` with the needs of `canary`, and the present entry as `night (with a budget)`.
   Exit code and all else stay.
2. When GitHub answers 404 for the repository or the branch, `scout` and `canary` say only `HTTP 404: <url>`. Print instead:
   `<repo> was not found, or your gh account cannot read it.` when the repository itself cannot be read, and
   `<repo> has no branch or commit '<ref>'.` when the repository can be read but the ref cannot. A repository without a
   `.github/workflows` folder on an existing branch: `<repo> has no GitHub Actions workflows on '<ref>'.`, exit 1 as now. Any
   other error keeps its own text. Do this in one small helper used by both commands in `src/cli.ts`; do not change
   `src/github/gh.ts`, and make extra GitHub reads only after a 404.

Tests for both in `test/firstUse.test.ts`; no other assertion changes. Touch only `src/doctor.ts`, `src/cli.ts`, at most one new small
file, and that test. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
