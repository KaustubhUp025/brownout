# Build step 2: the Canary (crash-safe, idempotent)

Read `prompts/00-brief.md`, then `prompts/02-backlog.md`, then the existing code in `src/`.
Re-read `.reference/omega-cookbook/39-crash-safe-workflow/` for checkpoint and resume.

## Goal
Given a target repo, run its **unchanged** CI at one base commit on two runner labels:
- the **canary**: the `to` label, e.g. `ubuntu-26.04`;
- the **control**: the `from` label, e.g. `ubuntu-24.04`.

Collect per-job results and failure log excerpts. The pair answers "environment or code?": the same
SHA green on control and red on canary means the environment broke it.

This step has real outside effects (commits, branches, PRs, CI runs). **Every effect must be
idempotent and survive `kill -9` at any point without being repeated.**

## Deliver
1. **Target allowlist `src/config.ts`.**
   - Brownout only writes to repos listed in `brownout.config.json` (`targets: [{ repo, baseRef }]`)
     or in the `BROWNOUT_TARGETS` env var (comma-separated).
   - Any other repo is refused before any write, with a clear error and a ledger line.
   - Commit a `brownout.config.json` with `KaustubhUp025/keep-a-changelog` (baseRef `main`).
2. **Extend the GitHub client `src/github/gh.ts`** (and the fake) with what the Canary needs, all
   through `gh api` via `execFile`:
   - resolve a ref to a SHA;
   - get or create a ref;
   - create blob, tree and commit with the git data API (no local clone);
   - find an open PR by head branch, or create a **draft** PR;
   - list workflow runs by `head_sha`;
   - get a run and its jobs (with steps);
   - download a job's log.
   Handle HTTP 404 as "not found" (not an error) where it means that. Retry transient failures
   (5xx, network) with bounded backoff. Report rate-limit headers to the ledger when low.
3. **`src/canary/rewriteRunsOn.ts`.**
   - Given workflow YAML text, the `from` label set (`ubuntu-latest` plus the `from` label) and the
     `to` label, return new text where **only** the `runs-on` values of in-scope jobs change.
   - Use `yaml`'s `parseDocument` so comments and formatting survive. Change nothing else.
   - Leave jobs whose `runs-on` is an unresolved expression untouched, and report them.
   - Unit tests against `test/fixtures/keep-a-changelog-ci.yml`: the diff must be exactly the two
     `runs-on` lines.
4. **`src/canary/canary.ts`**, built as an Omega workflow `src/crew/canaryWorkflow.ts`. Steps, each
   a `toolStep`, each writing ledger lines:
   - `resolve_base`: base SHA of `baseRef`. It is fixed for the whole run and stored in the
     checkpoint.
   - `prepare_branches`: for each lane, canary (`to`) and control (`from`):
     - Branch `tm/canary/<sha7>/<to>` or `tm/control/<sha7>/<from>`.
     - If the branch already exists **and** its head commit's parent is the base SHA, reuse it.
     - Otherwise create a single commit on the base SHA that changes only `runs-on` in the
       workflow files, then create the ref.
     - The branch name is the idempotency key.
   - `open_prs`: the target's workflows trigger on `pull_request` to `main`, so open a **draft** PR
     per lane, base = baseRef. Reuse an open PR on the same head branch.
     - PR title: `[brownout] canary <to> @ <sha7>` or `[brownout] control <from> @ <sha7>`.
     - PR body: what this is, that it changes only `runs-on`, and that it is safe to close.
   - `await_runs`:
     - Find the workflow runs for each lane's head commit (`head_sha`). Runs can take up to a
       couple of minutes to appear, so keep polling.
     - **Persist the run ids to the checkpoint store before polling them for completion**, so a
       resume continues polling the same runs and never creates new ones.
     - Poll with a configurable interval (default 30 s) and a total timeout (default 90 min).
     - Survive transient errors.
   - `collect_results`:
     - For each lane and job: `{ name, conclusion, durationS, url }`.
     - For a failed job also: `failedStep`, plus a log excerpt (the last 60 lines of the failed
       step, sanitized with `src/util/sanitize.ts`, at most 8 KB).
     - Save excerpts under `.brownout-state/<runKey>/logs/`.
   - `verdict`: a deterministic classification per job:
     - `environment-regression`: control success, canary failure.
     - `both-fail`: likely code or flaky.
     - `pass`.
     - `canary-only-pass`: unusual, report it.
     - `incomplete`: cancelled or timed out.
     Output a `CanaryResult` JSON, written to `runs/<date>/canary-<repo>-<sha7>.json`.
   - **Omega resumes by re-running the interrupted tool step.**
     - Check whether `@future-agi/omega-core` 1.5.0 exports a durable tool journal (the warning
       `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` mentions one). Use it if it exists.
     - Either way, every effect step must first look up what already exists (ref, PR, run ids in
       the checkpoint store), so a re-run is safe.
     - Write a ledger line `resume.reused` whenever an existing branch, PR or run is reused. This is
       the visible evidence for the pull-the-plug test.
5. **CLI.**
   - `brownout canary --repo <owner/name> --to ubuntu-26.04 [--from ubuntu-24.04]
     [--poll-seconds 30] [--timeout-minutes 90]` runs the workflow and prints a per-lane, per-job
     table, plus the verdicts.
   - `brownout resume --run <runId>` must work for the canary workflow too.
   - The run key is deterministic, `canary:<repo>:<sha7>:<from>-><to>`. Starting the same canary
     again resumes it instead of duplicating it.
6. **Tests (vitest, fake GitHub client, no network).**
   - The `rewriteRunsOn` exact-diff test.
   - Idempotency: running `prepare_branches` and `open_prs` twice creates one ref and one PR per
     lane.
   - **Pull-the-plug.** Spawn a child that runs the real canary workflow against a file-backed fake
     GitHub client. Kill it with SIGKILL while `await_runs` is polling, then resume in the test
     process. Assert:
     - no second commit, ref or PR was created;
     - the same run ids were polled;
     - the ledger contains `resume.reused`.
   - Verdict classification table test.
   - Allowlist refusal test.

## Done when
- `npm run build` and `npm test` pass, and there is no duplicated block, no unhandled promise and no
  `any` without a comment; the SonarQube gate must stay green.
- **Live run.** `npx tsx src/cli.ts canary --repo KaustubhUp025/keep-a-changelog --to ubuntu-26.04
  --from ubuntu-24.04` completes against the real fork. The expected real outcome, from the Day-1
  manual check: `axe` is `environment-regression`, failing at "Install Playwright Chromium", and
  `test (3.3)` is `pass`. Report whatever actually happens; do not adjust code to force the
  expected result.
- **Live resume.** Run the live canary again; it must reuse the branches, PRs and runs (ledger shows
  `resume.reused`) and create nothing new.
- End with a summary: files, test results, the live canary table, PR and run URLs, the second-run
  evidence, and anything unverified.

Do not commit or push. Never write to any repo except the allowlisted fork.
