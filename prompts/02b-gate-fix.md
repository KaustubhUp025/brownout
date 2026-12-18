# Build step 2b: keep the SonarQube gate green

Read `prompts/00-brief.md`. SonarQube Cloud (scan of commit 2f62ed1) reports one vulnerability that
fails the gate's security rating:

- `test/fixtures/runChild.ts` line 26, **tssecurity:S8707 "Path Traversal via faulty LLM-supplied
  CLI arguments"**. The child takes its working directory from `process.argv[2]` and writes files
  under it unchecked.

Fix the cause, not the symptom:
1. Add `src/util/safePath.ts`:
   - `resolveInside(baseDir, candidate)` resolves `candidate` and throws unless it is `baseDir` or
     a descendant of it. Use `path.relative`, reject `..` and absolute escapes, and handle Windows
     drive letters and case.
   - Unit-test it, including `..`, absolute paths, symlink-free prefix tricks
     (`/tmp/foo` vs `/tmp/foobar`) and Windows paths.
2. In `runChild.ts`, accept the directory only if it lies inside `os.tmpdir()`, via `resolveInside`.
3. Apply the same guard everywhere the CLI accepts a path or a name that becomes a path:
   - `--manifest`;
   - state and runs directories;
   - file names derived from repo names or run keys (e.g. `scout-<repo>.json`,
     `canary-<repo>-<sha>.json`, `.brownout-state/<runKey>/`).
   Derived names must be slugified to `[A-Za-z0-9._-]`.
4. Also replace the remaining `any` types in `src/` (scoutWorkflow.ts, parseWorkflows.ts,
   checkpointStore.ts, and any new canary code) with real types or `unknown` plus narrowing.

Done when `npm run build` and `npm test` pass and the live scout still ranks `axe` HIGH. Do not
commit. Summarize the changes.
