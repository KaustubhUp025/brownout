# Step 35a: find the TypeScript version, and diagnose with it

Read `prompts/35-removed-npm-tools.md`; this run builds its items **1, 2 and 3** with their tests, nothing else. After it a
diagnosis can name `candidatePackage` and `candidateVersion` for a missing `tsc`. No recipe accepts it yet: `recipeFor` must
still refuse a surface of only `npm-script` lines, with today's text.

1. **`src/diagnoser/oldToolVersion.ts`**
   - `imageBuildDate(log, label)`, pure: finds the line whose text after the timestamp is exactly `Image: <label>` and
     takes the date of the line directly after it, `Version: <yyyymmdd>.<n>(.<n>)`. A real log starts like this (each line
     has a timestamp such as `2026-12-22T06:41:27.8011287Z ` in front):
     `##[group]Runner Image Provisioner` / `Hosted Compute Agent` / `Version: 20261111.635` / ... /
     `##[group]Runner Image` / `Image: ubuntu-24.04` / `Version: 20261129.29.1` / `Included Software: ...`.
     Only the first 200 lines count, so that a line printed by a job step cannot pose as it. No real calendar date, two
     such image lines, or another line in between: undefined.
   - `newestReleaseBefore(registryDocument, date)`, pure: the highest version (by number, not by date) that is `x.y.z`
     only, not deprecated, present in `versions`, and published before that date at 00:00 UTC.
   - `findOldToolVersion(...)`: gets the job id from the old job's `url` in the canary result (`.../job/<digits>`), only
     when that job's conclusion is `success`; reads the log with `gh.getJobLog`; reads
     `https://registry.npmjs.org/typescript` (16 MB today) with a 30-second limit, no redirect to another
     host and at most 40 MB. Any
     problem gives undefined with a reason, never a guess and never `latest`. The fetch function is a parameter with
     `fetch` as its default, so that tests need no network.
2. **`findRemovedToolFixSurface`** in `src/diagnoser/fixSurface.ts` and its call in `src/crew/diagnoserWorkflow.ts`: item 3.
   Only for `tsc` with `typescript`, only when `package-lock.json` exists, and only in the branch where today's reason ends
   with "so a human must add it". The fix-surface items stay as they are. The reason then says: the script calls `tsc`, the
   new image no longer has it, `package.json` does not declare it, and `<version>` was the newest release when image
   `<image version>` was built. When no version was found, today's result stays, with why in the reason.
3. **Tests** in `test/oldToolVersion.test.ts` and next to the existing removed-tool tests of the diagnoser: the "version
   choice" and "diagnoses" lists of step 35. Real release dates: 6.0.3 on 2026-04-16, 7.0.2 on 2026-07-08, 7.1.2 on
   2026-12-17; image `20261129.29.1` gives `7.0.2`. Also: the existing diagnoser tests must not reach the network.

**You have about 9 minutes: write the first change within your first 8 requests, and save often.** Give every `.sort()` you
add a compare function (SonarQube S2871); leave existing ones alone. Touch no file that this step does not need. Do not
loosen `test/noFakesInSrc.test.ts` or any existing assertion. Do not run vitest; you may run `npx tsc --noEmit`. No commit
or push.
