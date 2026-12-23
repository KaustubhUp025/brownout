# Step 35k: the report says when a fix pull request was closed without a merge

`Provenance` (`src/guard/provenance.ts`) has the outcome `closed`: the fix pull request was closed and not merged. Two
places in `src/report/document.ts` do not know it:

1. `passNote`: an armed fix that was closed reads "is armed and GitHub has not merged it yet", and one that was not armed
   reads "is waiting for your review". Both are wrong. For `fix.outcome === "closed"`, armed or not, the note is:
   `the fix pull request for ${repo} was closed without a merge`.
2. `armState`: the same case reads "armed, not merged yet", or "not armed: ...". For `closed`, armed or not, it is
   `closed without a merge` followed by ` at ${closedAt}` when `closedAt` is recorded.

Check `closed` right after `merged` in both functions. The texts of all other cases stay exactly as they are. All text goes
through the existing escaping; the Slack summary uses the same first line, so it changes with it.

Tests in `test/report.test.ts`, in "the note of a Guard pass" and with its helpers: a closed fix that was armed and one that
was not (the first line and the Slack text); and the "Two keys" line for closed with and without `closedAt`. If the existing
helper cannot give the "Two keys" line for a provenance, build it with `buildDocument` from the changed facts. Existing
assertions stay.

Touch no other file in `src/`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
