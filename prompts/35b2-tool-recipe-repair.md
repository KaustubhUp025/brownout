# Step 35b2: two repairs that a real npm change of dba-master showed

`npm install --package-lock-only --save-dev --save-exact typescript@7.0.2` was run on the real files of
`KaustubhUp025/dba-master` (`pre-fix`), and the rules of step 35b were applied to the result and to changed copies of it.

1. **An unchanged prerelease blocks a correct fix.** dba-master declares `"@modelcontextprotocol/server": "^2.0.0-beta.1"`
   and the fix does not touch it, but `checkPackageJsonRules` in `src/boundary/packageJsonRules.ts` reports "Prerelease
   version forbidden". Report it only when that entry's text differs from the base's. A changed or raised prerelease stays
   forbidden (`^2.0.0-beta.1` to `^2.0.0-beta.2`, `1.0.0` to `1.1.0-rc.1`), and so does everything else. Check that the
   Guard's own checks have no second place with the same mistake; `lockedVersionProblems` already skips equal versions.
2. **The added lockfile entries themselves are not checked closely enough** in `src/recipes/addedTool.ts`. These changes of
   the `node_modules/typescript` entry gave no problem: `dependencies: {"evil":"1.0.0"}`, `bin: {"npm":"bin/x"}`, `resolved`
   of another version's file, `inBundle: true`. So for **every** added entry, the tool's and the platform packages':
   - only these keys may appear: `version`, `resolved`, `integrity`, `license`, `engines`, `funding`, `dev`, `optional`,
     `os`, `cpu`, `libc`, and for the tool also `bin` and `optionalDependencies`. Any other key is a problem that names it
     (this replaces the separate checks for `hasInstallScript`, `link` and the dependency fields, keep their texts if a test
     names them);
   - `resolved` is exactly `https://registry.npmjs.org/<name>/-/<last part of the name>-<version>.tgz`;
   - `bin` of the tool has only the names `tsc` and `tsserver`, each with the value `bin/<that name>` or `./bin/<that name>`;
   - `optionalDependencies` of the tool lists only names that match the platform pattern, each with exactly the tool's own
     version.
   The added entries of the old `dependencies` tree (lockfile version 2) get the same care: `version`, `resolved`,
   `integrity` and the flags, and for the tool `optionalDependencies` or `requires` with the same names and versions only.

Tests: each case above, refused, in `test/addedTool.test.ts`; the correct change still gives no problem; the unchanged
prerelease in the boundary's and in the Guard's tests, and the two changed prereleases still refused in both.
The real entry looks like this: `{"version":"7.0.2","resolved":"https://registry.npmjs.org/typescript/-/typescript-7.0.2.tgz",
"integrity":"sha512-...","dev":true,"license":"Apache-2.0","bin":{"tsc":"bin/tsc"},"engines":{...},"optionalDependencies":{...}}`.

**You have about 9 minutes: write the first change within your first 8 requests.** Touch no other file. Loosen no existing
assertion. Give every `.sort()` you add a compare function. Do not run vitest; you may run `npx tsc --noEmit`. No commit or
push.
