# Build step 3b: SonarQube gate is still red on S8707 (verified)

SonarQube Cloud, scan of 8a0a766: `tssecurity:S8707` is still open in `test/fixtures/runChild.ts`.
Taint flow: source `process.argv[2]` (line 7) → `dir` → `manifestPath` (line 25) → sink
`fs.writeFileSync` (line 26). `src/util/safePath.ts` exists, but `runChild.ts` never uses it; the
earlier step-2b summary said it did.

Fix, and check every item before you claim it:
1. **Child fixtures** (`runChild.ts`, `runCanaryChild.ts`, and any other test child) must not accept
   a path at all.
   - Accept a run id that matches `^[A-Za-z0-9-]{1,64}$`; exit non-zero otherwise.
   - Build the directory as `path.join(os.tmpdir(), "brownout-test-" + id)`, and also pass it
     through `resolveInside(os.tmpdir(), ...)`.
   - Update the parent tests to pass an id instead of a path.
2. **Audit every `process.argv` / CLI value that reaches `fs.*`** in `src/` and `test/`.
   - List each one in your summary with the guard that now protects it.
   - Validated names are matched by regex before any path is built from them.
3. **Add `.sonarcloud.properties`** that classifies the code correctly:
   - `sonar.sources=src`
   - `sonar.tests=test`
   - `sonar.exclusions=runs/**,data/**,prompts/**`
   Do not exclude any `src/` file, and do not change any gate or rule.
4. Replace the remaining `as any` casts in `src/canary/rewriteRunsOn.ts`,
   `src/crew/scoutWorkflow.ts` and `src/github/gh.ts` with proper types.

Done when `npm run build` and `npm test` pass. Do not commit. Summarize, listing the exact lines
changed in each child fixture.

## Also fix these Diagnoser bugs (found in live verification by the operator)
5. **LLM errors are cached as results.** `src/diagnoser/llmFallback.ts` (around line 95) saves the
   error diagnosis to the cache. In your live run, Tirion's sandbox blocked the network, the call
   failed with "fetch failed", and that `unknown` result was cached permanently.
   - Never cache a failed call.
   - Retry transient failures (network, 429, 5xx) with bounded backoff.
   - Write a ledger line `llm.error` with the sanitized message.
   - The diagnosis then shows `needsBisect: true` plus an `error` field.
   - Your summary said it "safely fell back ... when offline"; say plainly when a live check did
     not actually run.
6. **The LLM names the OS instead of the tool.** With network access, Gemini returned component
   `ubuntu` (kind `os-support`) for the Playwright failure, so the fix surface was empty.
   - Instruct the model to name the **tool or package that must change** (the OS is the given
     context, never the component).
   - Then normalize: if the component is an OS name, or is not found in the repo, derive the tool
     from the verbatim evidence lines by matching known package names (npm dependencies in the
     repo's `package.json`, manifest components) and run the fix surface on that.
   - Add a scripted-model test where the model answers `ubuntu`; it must end with
     `playwright` and a non-empty fix surface.
7. **Running `--method llm` overwrites the deterministic diagnosis file.** Write
   `diagnosis-<repo>-<sha7>.json` for auto and `diagnosis-<repo>-<sha7>.llm.json` for llm.
8. **Fix-surface noise.** Drop the package-lock `bin` entries (e.g. `"playwright": "cli.js"`).
   Report each declaration once per file: package.json dependency, lockfile package entry with its
   resolved version, workflow run step.
