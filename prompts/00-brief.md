# Brownout — product brief (read before every build step)

## What Brownout is
Brownout is a night-shift agent crew. It tests a repository's **unchanged `main`** against the
**next** GitHub Actions runner image, before that image becomes `ubuntu-latest`. It works out
whether a failure comes from the **environment** (the image) or the **code**. It then gets a
**forward, dual-compatible** fix written. A fix merges only when SonarQube's quality gate and
Brownout's own Merge Guard both pass. Everything else becomes a review-ready PR. Every morning it
posts an honest report.

Real evidence that this happens (dated, reproducible):
- `actions/runner-images` issue #14226 is the official ubuntu-24.04 → ubuntu-26.04 diff:
  - Python moves 3.12→3.14 with no pre-cached versions; Node 22→24; Java 17→25; Go 1.26.
  - docker compose 2→5, helm 3→4, Postgres 16→18.
  - miniconda, Julia, fastlane and the global npm tools are removed.
- Day-1 validation on the fork `KaustubhUp025/keep-a-changelog`, same commit `08d0df5`, only
  `runs-on` changed:
  - On `ubuntu-26.04` (run 50248126775): the `axe` job fails at "Install Playwright Chromium" with
    `ERROR: Playwright does not support chromium on ubuntu26.04-x64` (Playwright 1.60.0 is locked).
  - On `ubuntu-24.04` (run 50248134450): everything passes.

## The crew (Omega agents / workflow steps)
1. **Scout.** Parses the target's `.github/workflows/*.yml`, loads the image-shift manifest and
   scores which jobs are at risk. (Built in step 1.)
2. **Canary.** Pushes branch `tm/canary/<base-sha>/<image>` with only `runs-on` swapped. It
   checkpoints the `run_id` **before** polling, so a restart resumes polling instead of dispatching
   again.
3. **Diagnoser.** Matches the failing log against the manifest first. It runs a one-axis-at-a-time
   matrix only when the cause is unclear. Its verdict: environment vs code, and which component.
4. **Migrator.** Runs Tirion headless as a supervised subprocess (Omega `CommandSubagentRunner`).
5. **Verifier.** Runs the fix on both images, then checks the SonarQube Cloud quality gate through
   `api/qualitygates/project_status`.
6. **Gatekeeper.** Runs the Brownout Merge Guard (deterministic, no LLM), then
   `gh pr merge --auto`, or leaves a review-ready PR.
7. **Reporter.** Writes the morning report as markdown and HTML in `runs/`, plus a Slack webhook
   message.

## Non-negotiable rules
- **Never pin back.** A fix must not move `runs-on` to an older image or lower any `setup-*`
  version. It must not add `continue-on-error` or `if: false`, and it must not delete or skip tests.
- **Crash-safe.** Every step that has an outside effect (push, dispatch, PR, comment, webhook)
  has a deterministic idempotency key. Checkpoints are written atomically (write `*.tmp`, then
  `renameSync`). Restarting after `kill -9` must not repeat finished work. Follow Omega cookbook
  recipe 39.
- **Honest logs.** Every event is appended to `runs/<YYYY-MM-DD>/ledger.jsonl`, one JSON object per
  line, with an ISO-8601 UTC `ts`, a `runId`, a `step`, an `event` and a `data` object. Never write
  a synthetic or back-dated entry. Errors are logged, not swallowed.
- **No secrets in the repo.** Read tokens only from environment variables:
  - `GEMINI_API_KEY`, `GH_TOKEN` (or the `gh` CLI's own auth), `SONAR_TOKEN`,
    `BROWNOUT_WEBHOOK_URL`.
  - Never log their values.
- **Runs on Linux and Windows.** Node ≥ 22.18, ESM, TypeScript. Use `node:path` everywhere; build no
  shell strings (`execFile` with an argument array only).

## Tech choices
- TypeScript (strict), ESM, Node ≥ 22.18. Tests use `vitest`. Use the `yaml` package for YAML.
- Omega: npm package `@future-agi/omega-core@1.5.0`. The cookbook in `.reference/omega-cookbook/`
  imports it as `@omega/core`; the published name is `@future-agi/omega-core`.
  - Verify an export exists before using it, e.g.
    `node -e "import('@future-agi/omega-core').then(m=>console.log(Object.keys(m)))"`.
  - Recipe 39 covers checkpoint and resume; 41 a nightly schedule; 45 handoffs; 46 teams;
    52 CLI subagents.
- GitHub access goes through the `gh` CLI via `execFile`, wrapped in one module that can be mocked
  in tests.
- LLM: Gemini via Omega's provider (`google:gemini-3.5-flash`, `GEMINI_API_KEY`). Use an LLM only
  where judgement is needed; parsing, scoring and the Merge Guard stay deterministic.
- Code quality: the SonarQube Cloud "Sonar way" gate must stay green. Keep functions small, avoid
  duplicated blocks, add no `any` without a reason, test every module, and leave no dead code.

## Repository layout (target)
```
src/
  cli.ts              entry: `brownout <command>`
  store/              checkpoint store + ledger
  github/             gh CLI wrapper
  scout/              workflow parser, manifest loader, risk scorer
  crew/               Omega workflow definitions (one file per agent as they are added)
data/image-shifts/    versioned JSON manifests of runner-image changes (sourced, with URLs)
runs/                 ledgers and reports from real runs (committed)
test/                 vitest tests + fixtures
```

## Targets
Primary target: `KaustubhUp025/keep-a-changelog`, an MIT fork of `olivierlacan/keep-a-changelog`.
Brownout never writes to the upstream repository.
