# Step 11e: say which package the candidate version is for

Two faults, found by rendering the task for a real diagnosis
(`runs/2026-12-18/diagnosis-KaustubhUp025-keep-a-changelog-08d0df5.llm.json`):

1. `candidateVersion` is the latest version of one package (`mainPkg` in `src/diagnoser/fixSurface.ts`), but the
   diagnosis does not say which. `commandExamples` in `src/migrator/taskTemplate.ts` takes the first dependency of
   the fix surface, so it told the agent to run `npm install "@axe-core/playwright@^1.66.1"`. That version does
   not exist.
   - Add an optional `candidatePackage` next to `candidateVersion`, from `fixSurface.ts` through `Diagnosis`,
     the diagnosis file and its Markdown summary.
   - `commandExamples` uses `candidatePackage` only if `package.json` in the fix surface declares exactly that
     package; a diagnosis without it, such as the saved ones, gets the fixed examples.
   - The "Candidate Version" line of the task names the package too.
2. For the component `playwright` the search leaves out `playwright-core`, so a project that declares only that
   package gets no dependency in its fix surface. Search for it as well. `candidatePackage` is the first of
   `@playwright/test`, `playwright`, `playwright-core` that `package.json` declares, and the registry is asked for
   that one. `@axe-core/playwright` has its own version numbers: it stays in the fix surface and is never the
   candidate. Without any of the three, or for another component that `package.json` does not declare, do not ask
   the registry and leave both fields out.

Tests, each failing without its part, with a stubbed `fetch`: a `package.json` with `@axe-core/playwright` before
`@playwright/test` gives commands for `@playwright/test` only; a `package.json` with only `playwright-core` gives
a dependency item, `candidatePackage` `playwright-core` and a registry request for it; the saved diagnosis named
above renders the fixed examples and never `@axe-core/playwright@`; another component still gets its own version.

Keep functions small; the SonarQube gate must stay green. Run `npx tsc --noEmit` and only the test files you
changed, one at a time with `--maxWorkers=1`. Do not change `.github/`, `runs/`, `docs/`, `sandbox/` or
`test/fixtures/keep-a-changelog*`. Do not commit or push.
