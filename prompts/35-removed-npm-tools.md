# Step 35: declare the TypeScript that the old image provided, and always ask a human

Built in three runs: **35a** items 1 to 3, **35b** items 4 and 5, **35c** items 6 and 7 and the rest of the tests.
Each has its own prompt; this file is the full specification.

Needs step 33, not 34. Real case: `KaustubhUp025/dba-master`, branch `pre-fix` (`4b95aab`). `npm run typecheck` calls
`tsc`, `package.json` does not declare `typescript`, and ubuntu-26.04 no longer installs it globally. Step 32
diagnoses this and stops with `needsHuman`. Upstream fixed it later by declaring TypeScript itself (`~5.9`), so a
declared dependency is the right kind of fix.

**A new dependency is a decision for a human. This recipe can never arm auto-merge.**

1. **Only `tsc` → `typescript`.** It is the one tool with a real case, and its package needs no second one (`webpack`
   needs `webpack-cli`). Every other removed tool keeps today's `needsHuman`.
2. **The version comes from evidence.** Neither the image's readme nor its toolset file names a TypeScript version: the
   image installs the newest one on the day it is built. So:
   - read the log of the same job on the **old** image, which passed (its job id is in the canary result), and take the
     `Version: <yyyymmdd>.<n>.<m>` line directly after the `Image: ubuntu-24.04` line. The log has another `Version:`
     line above it, which is the runner's own;
   - from `https://registry.npmjs.org/typescript` take the highest final, not deprecated version published before that
     date at 00:00 UTC. For dba-master the image is `20261129.29.1`, which gives `7.0.2`; `7.1.2` came out on
     2026-12-17 and must not be chosen;
   - the reason says how it was found: "the newest release when image 20261129.29.1 was built". It is an inference, so
     say "newest release at that date", never "the version the image had".
   No old job, no such line, a label other than the canary's `from`, or a registry error: `needsHuman` stays. Never fall back to `latest`.
3. **Diagnosis:** when an npm script calls `tsc`, `typescript` is not declared, `package-lock.json` exists and a version
   was found, then the surface stays the `npm-script` lines, `candidatePackage` and `candidateVersion` are set and
   `needsHuman` is absent. A workflow step that calls `tsc` itself stays `run-step` and stays refused (kiwi-js).
4. **Recipe `removed-npm-tool`:** `surfaceKind: "npm-script"`, `maxVerdict: "review"`, `regeneratesNpmLockfile: true`,
   `allowsSnapshots: false`, editable files exactly `package.json` and `package-lock.json`. Without both candidate
   fields there is no recipe.
5. **The change rules, one pure function for the boundary and the Guard:** `package.json` gains exactly one entry,
   `devDependencies.typescript`, with an exact final version and no `^` or `~`. Everything else, compared as parsed JSON, is
   unchanged: scripts, other dependencies, `overrides`, all other fields. The lockfile may gain only what this entry
   needs (TypeScript 7 brings one optional `@typescript/typescript-<platform>` package per platform): no package that
   was there changes its version or its `resolved` and `integrity`, and every added package passes `auditLockfile`, including the install-script rule. The boundary also requires the candidate's exact version.
   The Guard reads the rule's tool list itself and does not take a name from the migration result.
   Put its result in the existing `package_json` and `lockfile_audit` checks; there is no new check.
6. **Task text by recipe:** the evidence, where the version comes from, the one command
   `npm install --save-dev --save-exact "typescript@<version>"`, and the same final JSON line. If the project already
   declares it, change nothing and answer `no-forward-fix`.
7. **The PR text** says that a human must decide, why this version, and that a newer one may also work.

Do not change `src/night`: with `needsHuman` absent, a night with a budget may now pay for this fix and then stop at
`review`. Say so in the README's command table.

Tests:
- version choice from saved registry data: the image date `20261129` gives `7.0.2`; pre-releases, deprecated versions and
  a release on the image's own day are skipped; the runner's `Version:` line is never used; each fallback keeps
  `needsHuman`;
- diagnoses: dba-master gets `7.0.2` and no `needsHuman`; kiwi-js still has only `run-step` and is refused before any
  workspace; `gulp` keeps `needsHuman`;
- **attacks, each refused by the boundary and by the Guard on its own:** a second new package, `typescript` in
  `dependencies`, `^7.0.2`, `npm:other@7.0.2`, a URL, a tag, another tool's name, `typescripts`, a changed script, a new
  `overrides`, an existing dependency raised at the same time, a changed `resolved` or `integrity` of an existing
  package, an added package with an install script;
- **the verdict:** with every other check green it is `review`, no arming call is made, and `brownout/guard` is not
  `success`; when GitHub shows auto-merge armed already, the Guard calls `disableAutoMerge` (one test with the fake
  client's write log). The claims `npm-upgrade` and `removed-npm-tool` on each other's diffs never give `pass` for a new
  dependency.

Give every `.sort()` a compare function (SonarQube S2871). Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest;
you may run `npx tsc --noEmit`. No commit or push.
