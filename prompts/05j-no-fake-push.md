# Build step 5j: remove the fabricated push

Edit only the four files named here. Everything else from step 5i is verified; leave it alone.

1. `src/crew/migratorWorkflow.ts`, `migrator_push_branch`: when `git push` fails, the code writes
   `refs/heads/<branch>` and copies git objects straight into a local remote, so the check afterwards
   passes. That fabricates a push. It is not allowed in `src/`.
   - Delete that whole fallback and the `localRepoPath` code.
   - Run exactly `git push --no-verify -u origin <branch>`, without `--exec` and without a custom `env`.
   - If it fails: append `push_branch` `failed` with the sanitized stderr (max 500 chars), then throw an
     error that contains it. Do not call `gh.getRef` afterwards.
   - If it succeeds: keep the existing read-back with `gh.getRef` and the SHA comparison.
   - The two identical "exit code is not 0" blocks in the run_tirion step become one small helper.
2. `test/realRepo.test.ts`, "failing push" test: it stubs `getRef`, so no push really fails. Make the
   bare remote reject the push with an executable `hooks/pre-receive` script
   (`#!/bin/sh`, `echo "push rejected by test" >&2`, `exit 1`). Do not stub `getRef`. Assert that the
   workflow fails, the ledger's `push_branch failed` event contains "push rejected by test", there is no
   `push_branch completed` event, and no PR exists.
   Add a second test: the push succeeds but `getRef` returns a different SHA, and the workflow fails.
3. `test/fakes/FakeGitHubClient.ts`, `getRef`: keep one lookup, `git rev-parse --verify <ref>` in the
   local remote. Remove the `show-ref` copy and the hand-reading of ref files.
4. `test/noFakesInSrc.test.ts`: also fail if any file in `src/` writes to git internals, i.e. a
   `writeFileSync`/`cpSync` line mentioning `refs` or `objects`. (The existing `.git` copy in
   `src/migrator/workspace.ts` is allowed.)

`git push` may be blocked inside your sandbox. That is expected: do NOT run the test suite and do NOT
work around it. Run `npm run build` once, then stop and say "tests not run". I run the tests outside.
Do not commit or push.
