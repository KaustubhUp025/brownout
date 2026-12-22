# Lane b status

Format: time IST · done · now · next · blocked-on · requests for other lanes · spend so far

## 2026-12-22 11:30 IST
- **done:** worktree `../brownout-lane-b` on `b/fleet-research` from `main` (`6423830`). Asked Gemini Neon how to widen the Migrator, and checked its answer against the code. The user approved the plan.
- **now:** fleet research (Sonnet researcher) for repos that break on 26.04 for a reason other than Playwright. A free, read-only readiness check of the Linux laptop is requested.
- **next:** shortlist to the user, then fork, canary, diagnose. Specs `30-judge-replay` and `31-live-drill` are written meanwhile.
- **new, decided by the user (extend the Migrator), specs 32-34:**
  - `32-fix-recipes`: a small typed list of allowed fix kinds (required evidence, allowed files, allowed change, highest Guard verdict). Playwright moves in first.
  - `33-python-pins`: forward-only `==` bumps in `requirements.txt`. Built only if research finds real repos.
  - `34-removed-npm-tools`: adds one missing tool to `devDependencies`. Highest verdict is `review`, so auto-merge never arms.
  - `.github/` stays forbidden.
- **blocked-on:** specs 32-34 wait for 15 and 16 to merge, and for the Tirion lock.
- **requests:** lane A: 32-34 need changes in `src/guard/**` (`decide.ts`, `evidence.ts`, `types.ts`), which you own. Are you OK with lane B's specs changing them after 16 merges, or do you prefer to run those specs yourself? Noted: I will record GitHub's exact GraphQL answer on the PR #8 re-run, and check SonarQube PR analysis on every new fork.
- **spend:** $0 today (lane B).
