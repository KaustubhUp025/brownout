# Step 36: npm packages in more than one folder

Needs step 33. Brownout reads only the root `package.json` and `package-lock.json`. The motion-render fork pins
`playwright-core` 1.56.1 in the root **and** in `skills/motion-render/package.json`, which has its own lockfile. The
fix raised only the root, so the `standalone-skill` job still failed on ubuntu-26.04 (pull requests 3 and 4 there).

**Definition.** A *package folder* is the root, or a folder where the **base commit** has both `package.json` and
`package-lock.json` as regular files (git mode 100644 or 100755). A nested one does not count when any part of its path
is `node_modules`, `.github`, `test`, `tests`, `__tests__`, `fixtures`, `examples` or starts with `.`, or when it
contains a character outside `[A-Za-z0-9._/@-]`. Never take the list from the agent, the diagnosis or the head commit.

1. **`src/util/packageFolders.ts`**, pure: `packageFolders(modes: Map<string, string>): string[]` gives the folders, root
   (`""`) first, the rest sorted by code unit. With more than 5 nested folders it gives only the root and says so
   (return `{ folders, tooMany }`): fixing some of them would be a guess. `manifestPath(folder)` and
   `lockfilePath(folder)` build the two paths. Everything below uses these; no second definition anywhere.
2. **Diagnoser.** `findFixSurface` gets the folders from one `gh.listFileModes` call and runs its `package.json` and
   lockfile search once per folder, with the real path in every item. The candidate package is the first match in the
   root, then in the nested folders in order. The function above it that picks the component name also takes the
   dependency names of all folders. For `tooMany`, add one sentence to `reason`. An error while listing the tree is
   thrown, as for every other read. A repo with only root files gives the same result as today.
3. **Task text.** When the fix surface has nested manifests, add: "The same package is declared in more than one folder.
   Raise it in every `package.json` listed above, to the same version. In a nested folder, edit only the version in
   `package.json`; do not run npm there and do not touch its lockfile, Brownout regenerates it." Also tell the agent
   for every task: "Run one command at a time, without `&&`, `;` or `|`." (A run on 2026-12-22 ended as
   `permission_fail` because of a compound command.) Do not change `sandbox/`: its npm guard refuses `--prefix`, and
   that stays.
4. **Boundary.** The recipe's `editableFiles` gives the manifest and lockfile of a nested folder only when that folder's
   `package.json` is in the fix surface. The boundary computes the folders from the snapshot with the same function.
   - `checkPackageJsonRules` runs for each changed manifest, against the same path in the snapshot.
   - Root lockfile: as today. Nested: discard the agent's lockfile; if that folder's manifest changed, regenerate it from
     the approved manifest and the base lockfile, in its own temp folder, and audit it. If only the nested lockfile
     changed, drop that change.
   - `regeneratedLockfile` becomes `regeneratedLockfiles: Record<path, content>`; `applyChangeSet` writes each one
     through `resolveInside`, and writes none when the agent changed nothing. Update `remediate.ts` too. If one
     regeneration fails, the whole fix is refused: never a commit with some lockfiles updated.
   - The size limits and the checksum exception in `secretRules.ts` treat the lockfiles of package folders like the root
     one, and no other file named `package-lock.json`.
   - A nested manifest whose `workspaces` is set, or with a `file:`, `link:` or `workspace:` dependency, cannot be
     regenerated alone: refuse with a plain reason.
5. **Guard.** It computes the folders itself from the base commit's modes, and reads the base and head manifest and the
   base lockfile for each. `package_json` and `lockfile_audit` run for every folder; one problem in one folder blocks,
   and the detail names the path. `allowed_files` accepts a nested manifest or lockfile only in such a folder, and
   blocks its removal. A nested manifest may only change version specs of dependencies it already declares: a new
   dependency or any other changed field blocks. `diff_size` leaves out only the lockfiles of package folders.
   Fourteen checks stay fourteen (fifteen with step 34), same ids and order. For root-only changes the
   `GuardDecision` stays deep equal to today's.

Do not change `src/night`, `sandbox/`, or the verifier.

Tests (`test/packageFolders.test.ts`, plus cases in the existing files). Use small copies of motion-render's two real
manifests at `b941b52`:
- both manifests are in the fix surface with their own paths; a root-only repo gives the same result as before;
- a folder without a lockfile, a symlink manifest (mode 120000), `node_modules/x`, `tests/fixtures/x`, `.hidden/x` and
  a name with a space or a quote are no package folders; six nested folders give `tooMany`;
- raising both passes the boundary with two regenerated lockfiles (fake regenerator, one call per folder with the
  right manifest); one failing call refuses all;
- **attacks, each must block in the boundary and in the Guard:** a nested downgrade; a nested prerelease; a changed
  nested `scripts`; a new nested dependency; a `package.json` plus lockfile that the agent added in a new folder; a
  nested lockfile with a `resolved` URL outside `registry.npmjs.org`; a nested manifest turned into a symlink; a
  nested manifest changed without its lockfile (Guard);
- a nested `package.json` outside the fix surface is refused by the boundary;
- the Guard's decision for the existing root-only fixtures is unchanged (deep equal);
- the task text has the new lines only when they apply, and always has "one command at a time".
No existing assertion may be loosened or removed. Tests that read `regeneratedLockfile` may be changed to the new
field name only. If anything else has to change, stop and say why.

Give every `.sort()` a compare function (SonarQube S2871). Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest;
you may run `npx tsc --noEmit`. No commit or push.
