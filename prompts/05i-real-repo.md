# Build step 5i: make the Migrator work on the real target repo

The first live migration failed before Tirion started: `prepare_workspace: stdout maxBuffer length
exceeded`. I then ran the real repo (188 files, 5.7 MB archive, 36 binary files) through the
boundary. The causes below are confirmed; do not explore beyond the files named.

1. **`src/sandbox/workCopy.ts` ~line 113:** `git archive` output exceeds Node's 1 MB default. Write
   the archive to a temp file inside `targetDir` (`git archive --output`), read it and delete it in a
   `finally`. Do not use a larger `maxBuffer`.
2. **`src/boundary/treeWalk.ts`:** the size and NUL-byte checks run on every file, so unchanged PNGs
   cause violations. Compare bytes with the snapshot first. If a regular file is byte-identical, skip
   only the size and binary-content checks. Added or modified files keep every check. Symlink,
   special-file and new-executable-bit checks still apply to all files.
3. **Tool output in the work copy:** the task tells Tirion to run `npm install`, but `node_modules/`
   then fails the boundary (including the `.bin` symlinks).
   - Ignore a **top-level** `node_modules` or `.tirion` directory in `workDir`, only when the snapshot
     has no such entry and it is a real directory, not a symlink. Ignored files must never enter the
     `ChangeSet`, so they cannot reach the clean clone.
   - Nested `node_modules`, and everything else, stays subject to all checks. Do not ignore `.npmrc`,
     `.git`, `.github` or anything else.
4. **Lockfile churn (`src/boundary/lockfileRules.ts`, `src/boundary/index.ts`):** the lockfile is
   regenerated from `package.json` alone, so a one-line bump changes 48 packages.
   - Pass the **snapshot's** `package-lock.json` (never the agent's) to the regenerator as
     `baseLockfileStr`, and write it beside `package.json` with the same safe open flags before
     `npm install --package-lock-only`. Keep all audits.
   - Update `test/fakes/FakeLockfileRegenerator.ts` for the new option. It must not invent data.
5. **Failed Tirion runs (`src/crew/migratorWorkflow.ts`, run_tirion step):** `exitCode` is ignored.
   After each `runTirionSubagent`, if the exit code is not 0, append a `failed` ledger event with exit
   code, classification and sanitized stderr (max 500 chars), then throw. Do not start another paid
   attempt. (Exit 75 retries inside the runner stay as they are.)
6. **Failed pushes (`migrator_push_branch`):** the second `git push` error is swallowed and logged as
   `completed`. Remove that second push and the empty catch. On failure, append `push_branch` `failed`
   with sanitized stderr and throw. After a push, read the branch back with `gh.getRef` and log
   `completed` only if its SHA equals the local HEAD. Make `FakeGitHubClient` support this from the
   real test remote if needed; add no test switch to `src/`.

Tests (put new ones in `test/realRepo.test.ts`):
- A git repo with an incompressible file over 2 MB and a PNG-like file with NUL bytes: the workspace
  is prepared, the temp archive is gone, and a `package.json` bump passes the boundary.
- A modified binary, an added binary and an added file over 1 MB are still rejected.
- Top-level `node_modules` is ignored and absent from the `ChangeSet`. A symlink named `node_modules`
  and a nested `node_modules` are still rejected (skip the symlink case only where the OS refuses to
  create one).
- The regenerator receives the snapshot's lockfile, not the agent's modified one.
- Tirion exit code 1 gives a failed workflow after exactly one run, with the reason in the ledger.
- A failing push gives a failed workflow, with no `push_branch completed` event and no PR.

Do not edit `test/fixtures/keep-a-changelog*`. Do not weaken or delete any test. Avoid duplicated
blocks: reuse existing test helpers. Docker is not running here: say "not run" for Docker-only tests.
Run `npm run build` and `npm test` once at the end. Do not commit or push. List each change.
