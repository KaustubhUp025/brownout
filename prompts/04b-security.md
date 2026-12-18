# Build step 4b: security review findings on commit 28e0976 (automated review, both MEDIUM)

The diagnosis `component` can come from the LLM, and log and manifest text comes from untrusted
repositories. Treat both as untrusted input.

1. **Regex injection / ReDoS in `src/diagnoser/fixSurface.ts`.**
   `new RegExp(\`uses:\\s*.*setup-${compLower}\`, "i")` interpolates the component unescaped.
   - Escape it, as the run-step regex already does.
   - Validate every component against a strict package-name pattern
     `^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$` (lowercased) before it is used
     anywhere. Reject or normalize anything else to `unknown` and write a ledger line.
   - `encodeURIComponent` the package name in the npm registry URL.
   - Add tests with hostile components (`a.*.*.*.*b`, `../x`, `x\u001b[2J`).
2. **Terminal escape injection in `src/cli.ts` (diagnose output).**
   - Parse the LLM `confidence` with `Number()` and clamp it to [0, 1]. A non-number becomes 0.
   - Sanitize `manifest.from`/`to`, `markdownSummary`, every table cell and every value printed or
     written to markdown through `sanitizeTerminalOutput`.
   - Do one sweep for any other `console.log` of untrusted values in `src/`.
   - Add a test that LLM output containing ESC sequences prints with no ESC byte.

Done when `npm run build` and `npm test` pass. Do not commit. List each fixed call site.
