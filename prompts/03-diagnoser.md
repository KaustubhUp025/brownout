# Build step 3: the Diagnoser

Read `prompts/00-brief.md`, then the existing `src/` code: the canary v2 result format,
`src/canary/`, `src/crew/canaryWorkflow.ts`, the store, the ledger, `sanitize` and `safePath`.

## Goal
For every job the Canary classified as `environment-regression`, work out **which environment
change broke it, with evidence**. Also find **where in the target repo** that component is pinned,
so the Migrator (next step) knows what a forward fix touches. Deterministic first; use the LLM only
when the deterministic pass finds nothing. Never invent evidence.

## Deliver
1. **`src/diagnoser/signatures.ts`: a table of known failure signatures.**
   - Each entry: `{ id, pattern: RegExp, component, kind, versionCapture?, sourceUrl, note }`.
   - `kind` is one of `os-support | removed-tool | default-changed | version-upgrade`.
   - Start with entries you can back with a real source URL:
     - Playwright on an unsupported OS. Matches `Playwright does not support (\w+) on (ubuntu[\d.]+-\w+)`
       and `Cannot install dependencies for (\S+) with Playwright ([\d.]+)`. Component `playwright`,
       kind `os-support`. Source: https://github.com/olivierlacan/keep-a-changelog/issues/763.
     - Command not found for a tool the manifest lists as removed: `(\S+): command not found`, or
       `Unable to locate executable file: (\S+)`, cross-checked against
       `data/image-shifts/*.json` `removed` entries.
     - Python, Node or Java version mismatches whose messages name a version the manifest lists as
       a `default-changed` before/after value.
   - Do not add signatures you cannot source.
2. **`src/diagnoser/matchManifest.ts`.**
   - Scan the failing log excerpt for manifest component names and versions; word-boundary,
     case-insensitive.
   - Return the candidate manifest entries with the exact log lines that mention them.
3. **`src/diagnoser/fixSurface.ts`.** Given a component and the target repo at the base SHA (through
   the GitHub client), find where it is declared and return
   `[{ path, line, declared, kind: "dependency"|"setup-action"|"run-step" }]`:
   - npm: `package.json` dependencies/devDependencies, and the matching `package-lock.json` entry.
   - `setup-*` inputs in the workflow.
   - The `run` steps that invoke it.
   For Playwright on the fork it must find `@playwright/test` `^1.60.0` and `@axe-core/playwright`
   in `package.json`, the lockfile entry, and the `npx playwright install --with-deps chromium`
   step in `ci.yml`. Also fetch the latest published version of the npm package
   (`https://registry.npmjs.org/<pkg>/latest` via `fetch`). Report it as a **candidate** only; the
   Verifier proves it later.
4. **LLM fallback, as an Omega agent.**
   - It runs only when steps 1 and 2 find nothing, or when invoked with `--method llm` for
     comparison.
   - Use Omega's Gemini provider (`GeminiProvider`, which `@future-agi/omega-core` exports; read
     its `.d.ts` for the options) with model `gemini-3.5-flash` and `GEMINI_API_KEY` from the
     environment. Never log the key.
   - Run it as an `agentStep` in the diagnoser workflow, with the failing excerpt and the manifest
     as input, and instructions to answer in JSON:
     `{ component, kind, confidence (0-1), evidenceLines: string[], explanation }`.
   - **Anti-hallucination check:** every `evidenceLines` entry must appear verbatim in the excerpt.
     Drop lines that don't. If none remain, the diagnosis becomes `unknown` with
     `needsBisect: true`.
   - **Cache** the LLM result in the checkpoint store, keyed by a hash of the job and the excerpt,
     so a resume never pays for the same call twice.
   - Tests use a scripted model (see `liveOrScripted` / scripted models in the cookbook); there are
     no live calls in tests.
5. **The Omega workflow `src/crew/diagnoserWorkflow.ts`.**
   - Steps: `load_canary_result`, `match_signatures`, `match_manifest`, `llm_fallback`
     (conditional), `find_fix_surface`, `write_diagnosis`.
   - Checkpointed and resumable like the others, with ledger lines for each step.
   - Output `Diagnosis[]`, written to `runs/<date>/diagnosis-<repo>-<sha7>.json`:
     `{ workflow, job, failedStep, component, kind, method: "signature"|"manifest"|"llm",
       confidence, evidence: string[], manifestRef?, signatureId?, sourceUrl?, fixSurface[],
       candidateVersion?, needsBisect }`.
   - Plus a short human-readable markdown block per diagnosis (the Reporter will reuse it),
     sanitized.
6. **CLI.** `brownout diagnose --canary <path-to-canary-result.json> [--method auto|llm]`. Also make
   `brownout resume --run <runId>` cover the diagnoser.
7. **Tests.**
   - Signatures, against the **real** failing log excerpt saved by the live canary run in
     `.brownout-state/.../logs/`. Copy the relevant lines into `test/fixtures/` with a note on where
     they came from.
   - Manifest matching.
   - Fix surface, against fixture copies of the fork's `package.json` and `ci.yml`.
   - The LLM path with a scripted model, including the anti-hallucination drop.
   - Cache hit on resume.
   - Kill and resume mid-workflow.

## Done when
- `npm run build` and `npm test` pass; the SonarQube rules stay clean (no duplication, no
  unhandled promises, no `any`, paths through `safePath`).
- **Live.** `npx tsx src/cli.ts diagnose --canary runs/<date>/canary-KaustubhUp025-keep-a-changelog-08d0df5.json`
  (the v2 result). Expected real outcome: `axe`, component `playwright`, kind `os-support`, method
  `signature`, evidence including the "does not support chromium on ubuntu26.04-x64" line, and a
  fix surface naming `package.json`, `package-lock.json` and the `ci.yml` install step. Report what
  actually happens.
- **Live comparison.** Run once with `--method llm` to show what Gemini concludes from the same
  excerpt, and whether its evidence survives the verbatim check. One call only.
- Summarize, stating plainly any mismatch with the expected outcome.

Do not commit or push.
