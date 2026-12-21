# Step 14d: fix the SonarQube gate (S2871) in `src/crew/readySetup.ts`

The gate on `main` failed: `new_reliability_rating` 4, four CRITICAL bugs of rule typescript:S2871 at
`src/crew/readySetup.ts` lines 87, 88, 90 and 93: `sort()` without a compare function. Give each sort an explicit
compare function (`(a, b) => a.localeCompare(b)` for strings; a numeric compare for numbers), keeping behaviour the
same. Then search all of `src/` for any other `.sort()` without a compare function and fix those too.
Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
