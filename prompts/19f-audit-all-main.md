# Step 19f: audit every commit on main, not only its first-parent line

`src/evidence/audit.ts` walks `git log --first-parent <GitHub main SHA>`. This repo fast-forwards `main` to PR heads,
and a PR head is often a merge of `main` into the PR branch. So `main`'s first-parent line follows whichever branch was
merged last, and the run on `359d519` (lane C's brand merge) left specs 17, 18 and 20 out of `tirion-audit.json`.

1. Walk every commit reachable from the GitHub main SHA (`git log --no-merges <sha>` with the same format and
   `--name-status`), newest first by commit date (`--date-order`). Keep the rest of the audit as it is.
2. The same commit must never appear twice.

Tests in `test/evidenceAudit.test.ts`, asserting real values: with a fake git whose log holds a Tirion commit that is
reachable only through a second parent, the audit lists it; the `log` call has `--no-merges` and no `--first-parent`;
update the existing tests that assert `--first-parent`.

Do not loosen `test/noFakesInSrc.test.ts`. Don't use `.sort()` without a compare function (S2871). Don't run vitest;
you may run `npx tsc --noEmit`, and type-check the test file the way `prompts/19c-evidence-fixtures.md` says.
No commit or push.
