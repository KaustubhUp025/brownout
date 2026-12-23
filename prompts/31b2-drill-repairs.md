# Step 31b2: two repairs of the live drill

1. **`src/replay/attacks.ts`: which file is a test.** The dry run on `quote-selection` says "the repository has no test file", but it has
   `test/test.js`. The Guard asks `isTestFilePath`, which has no rule about `.test.` in the name. A test file for `test-skip` and
   `test-delete` is: `isTestFilePath(path)`, a `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.mts` or `.cts` file, and content with a test call
   (`TEST_CALL`). Take the first by path that has all three, so helpers and fixtures in `test/` are not chosen. `pathsToRead` must
   therefore return every candidate, at most the first 50 by path. `TEST_CALL` must not match inside an import line or a comment line.
2. **`test/drill.test.ts`, "leaves the real totals ... as they are":** every number is equal; only `summary.sources` differs, because it
   also names the drill's own files, which `guardBlocks.drill` counts. Compare without `sources`, and assert separately that every
   source of before is still there and that each new one is a file of the drill or a ledger line whose `runId` belongs to a drill commit.
   Do not change `src/evidence`.

New tests: `test/test.js` with `import {describe, it} from 'vitest'` and nested `describe` gives both attacks, and `test-skip` changes only the
first real `it(` call; a `test/helper.js` that sorts first and has no test call is not chosen; a repository with no such file stays
`not applicable`.

Touch only `src/replay/attacks.ts`, `src/replay/drill.ts` if `pathsToRead` needs it, and `test/drill.test.ts`. Do not run vitest; you may run
`npx tsc --noEmit`. No commit or push.
