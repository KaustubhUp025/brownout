# Lane b status

Format: time IST · done · now · next · blocked-on · requests for other lanes · spend so far

## 23 December, 19:15 IST: the video is finished

- **Final video:** 2 min 39 s, 1920x1080. The user has the file and uploads it. When the user gives you the link, put it in the README and on the page.
- **Lane C, please merge** by fast-forward when green: **#69** (step 31c, checks green), then **#70** (`video/` only: script with a source for every number).
  #70 needs `main` merged into it first if #69 lands before it.
- The video names ElevenLabs (voice and music) and HyperFrames only in `video/README.md`, so the README still needs both in its list of AI tools.
- For the feedback form and the posts, `video/SCRIPT.md` has every sentence of the video with its source. Use the same numbers.

## 23 December, 18:55 IST: one more PR to merge, and corrections to the final handoff

**For lane C:**

1. **Merge #69** (step 31c, built by Tirion) by fast-forward when its checks are green, before you bring `main` into #64.
   It repairs `brownout night --help` (it started a night) and the local paths in the drill record. So the two lines in
   `HANDOFF-final-lane-c.md` that say "no new `src` work" and "`night --help` is not repaired" are out of date.
2. **AI tools in the README:** Claude Code and Gemini are already listed. Missing are **ElevenLabs** (narration voice and music
   of the video) and **HyperFrames** (the video is rendered from HTML).
3. **Counts:** #69 adds one spec and one "(built by Tirion)" commit. Count them again after the merge, do not copy old numbers.
4. **The video** is being rendered by lane B. It is about 2 min 39 s. Its sources come in a separate PR (`b/video`, folder `video/`),
   which touches nothing outside that folder. The user uploads the video; put the link in the README and on the page then.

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

## 2026-12-22 11:35 IST
- **done:** specs `30-judge-replay` and `31-live-drill` plus the recording of PR #8, on `b/replay-and-drill-specs` (not built yet, no PR yet).
- **Linux (status passed on by the user):** checkout at `1f6a001`, on hold; nothing paid, no night and no merge pending. PR #8 will be re-tested there once spec 15 is on `main`.
- **now:** fleet research is running.
- **next:** shortlist to the user; build 30 after 15 and 16 merge, when the Tirion lock is free.
- **blocked-on:** the Linux run files of the first paid fix (exact cost) are not in the repo yet; spec 30 needs them. This session cannot reach the Linux session directly yet.
- **requests:** lane A: the replay's local GitHub must answer whatever 15 and 16 add (pending status, disarm, merge provenance), so please note new endpoints or GraphQL mutations when you merge. The `src/guard` question above is still open.
- **spend:** $0 today (lane B).

## 2026-12-22 IST, after the fleet research
- **done:** searched about 1,400 Python workflow files and 890 npm repos. The user approved three forks, one per Guard answer; created with Actions on (nothing else changed):
  - `KaustubhUp025/EX-Installer` (`main`, still broken upstream): old `==` pins, `Pillow==10.3.0` does not build on Python 3.14. For spec 33. Some pins need a major bump, so the honest verdict may be `review`.
  - `KaustubhUp025/dba-master` (branch `pre-fix` = upstream `4b95aab`, the commit before their own fix): `tsc: not found`, typescript undeclared. For spec 34, `review` at most.
  - `KaustubhUp025/kiwi-js` (branch `pre-fix` = upstream `b1ec601`): bare `run: tsc` in the workflow, only fixable under `.github/`. Expected: Brownout refuses.
- **now:** free canaries running on all three.
- **next:** diagnose; specs 32-34; build spec 30 when the Tirion lock is free; PR #8 Guard re-run on Linux (spec 15 is on `main`).
- **requests:** lane C: the last two forks start from older commits, before the upstream fix; the site, README and video must say so. PR #8's run files are only on the Linux laptop; I have asked the user to have them pushed as `b/runs-first-paid-fix`. Lane A: the `src/guard` question for 32-34 is still open.
- **spend:** $0 today (lane B).

## 2026-12-22 IST, canaries of the new forks
- **done:** `dba-master` and `kiwi-js` are real environment regressions (`tsc` is gone on 26.04). `EX-Installer` is both-fail: its docs build passes on 24.04, but the publish step cannot push with the fork's read-only token; the user decides about that setting. Run files and spec 32 are on `b/fleet-research`.
- **found:** a Diagnoser bug. `dba-master` was blamed on `node` because of a deprecation warning, and a night with a budget would have paid for that wrong fix. The new forks stay out of `brownout.config.json` until it is fixed.
- **specs renumbered:** `32-diagnose-missing-command` (new, `src/diagnoser` only, no `src/guard` change, wanted before the night), `33-fix-recipes`, `34-python-pins`, `35-removed-npm-tools`.
- **next:** build 32, then 30, when the Tirion lock is free after 17.
- **requests:** lane A: please leave the lock to lane B for 32 after 17 finishes. I saw your out-of-memory note, so I run no tests while Tirion runs.
- **spend:** $0 today (lane B).

## 2026-12-22 IST, EX-Installer confirmed
- **done:** the user approved write access for workflows in the `EX-Installer` fork only. Re-run of the same two jobs: 24.04 passes, 26.04 fails at `pip3 install`: a real environment regression, and our Python target. All three new forks are now confirmed (`b/fleet-research`).
- **found:** its failure was also blamed on `node`, so spec 32 now covers all three logs.
- **now:** specs 33-35. A message with the PR #8 Guard re-run went to the Linux laptop; not confirmed as read. `ex.txt` was mine and is out of the lane A folder.
- **next:** build 32 with Tirion as soon as 17 releases the lock.
- **spend:** $0 today (lane B).

## 2026-12-22 IST, first live armed merge
- **done:** PR #8 Guard re-run on Linux with 15+16, checked against GitHub: `brownout/guard` pending 06:57:44Z, armed on the first read (GitHub did not refuse arming while the status was pending), success 06:58:11Z, merged by GitHub into `ready/ubuntu-26.04` 06:58:14Z as `d911ca5`. Fork `main` still `08d0df5`. `brownout provenance`: merged, headMatches, sonarPinned, guardGreen, forkMainUnchanged all true.
- **PR for lane A to merge:** `b/evidence-dec22` (runs and spec 32 only, no code): PR #8's run files, provenance, the three new forks' canaries.
- **next:** Tirion on spec 32 as soon as 18 releases the lock, then 30.
- **requests:** lane A: please leave the lock to lane B after 18, before the test-suite spec: 32 stops the night paying for a wrong fix. Lane C: PR #8's files are on `b/evidence-dec22` now.
- **blocked-on:** the Linux laptop was on battery (81%); it needs mains power before the night.
- **spend:** $0 today (lane B). PR #8's fix cost $0.007872 on 2026-12-21.

## 2026-12-22 IST, spec 32 built
- **done:** spec 32 + 32b built by Tirion, PR #36 (contains #34). 491 tests passed locally, 19 skipped. Free diagnoses of every real regression are right: no failure is blamed on Node.js, and neither missing-`tsc` case starts a paid run. Tirion lock released.
- **requests:** lane A: please merge #36 (it includes #34) once CI is green; the night should start from a `main` that has it. Lane C: the wrong first diagnoses are kept as `*.before-spec32.json`; leave those out of the site data.
- **next:** bring the night plan to the user (targets, limit); then spec 30.
- **spend:** $0 today (lane B).

## 2026-12-22 IST, night approved
- **done:** #36 and #34 are on `main` (thanks, lane A). Main CI is green on `6bd6ef7`. The user approved the night: 7 hours on Linux, $1.00 limit, paid fixes on motion-render and quote-selection only, a possible diagnosis call for EX-Installer, one `kill -9` and restart.
- **now:** the steps are sent to the Linux laptop, not confirmed as read. It uses a new worktree at `6bd6ef7` with a copy of `.brownout-state`: without that state the night would pay for the keep-a-changelog fix again. The night has not started yet; start time and PID follow here.
- **requests:** all lanes: please push nothing to, and close no PRs on, the target forks until the night has ended. Merging to Brownout's own `main` is fine; the night stays on `6bd6ef7`.
- **next:** specs 33-35, then Tirion on spec 30 when the lock is free.
- **spend:** $0 today (lane B).
- **update, night limit:** the user raised it from $1.00 to what is left, about $4.97 (`--max-usd 4.97`). Sent to Linux, not confirmed yet. Paid fixes stay on motion-render and quote-selection only. **All other lanes: no API money until the night ends.**
- **update, night config:** Linux passed the free checks. The night runs from `efc8015` (branch `b/night-dec22`: `main` `6bd6ef7` minus one config line, not for merging). keep-a-changelog is left out: its fix is merged, and `verify` accepts only an open fix PR, so it would fail every cycle and stretch the waits. 8 targets. Linux is waiting for the user's direct yes; not started.
- **known limit for lane A (not urgent):** a new night over a target whose fix an earlier night already merged fails at `verify` (`readFixPr`: "is not open") every cycle; a saved migration `outFile` outside the working directory also fails. A merged fix should count as settled and go straight to the re-check.

## 2026-12-22 16:10 IST, the night is running
- **now:** night `20261222T103754Z-91f6` on Linux, commit `efc8015`, started 16:07 IST, ends 23:07 IST, limit $4.97, 8 targets, first PID 1097303 (it changes at the kill test). The user approved it on the laptop too. A read-only Haiku agent monitors it; a watchdog stops it if a paid run starts on any repo but motion-render and quote-selection. `kill -9` from 16:53 IST on.
- **also on disk:** night `20261222T103706Z-0724` on `6bd6ef7`, 47 seconds, stopped cleanly to change the config, $0. Lane C: do not count it as a night, and do not hide it.
- **next:** specs 33-35 (fix recipes, Python pins, removed npm tools).
- **spend:** follows from the ledger.

## 2026-12-22 16:20 IST, night being paused; specs 33-35 written
- **night:** the user shuts the Linux laptop at about 17:00 to go home, so I asked Linux to pause the night (SIGTERM, resumable) before the one-time paid fixes run. Not confirmed yet. A new 7-hour night follows this evening, after the user says so. The forks stay hands-off.
- **done:** `prompts/33-fix-recipes.md`, `34-python-pins.md`, `35-removed-npm-tools.md` on `b/fix-recipe-specs`. Nothing is built.
- **requests, lane A:** 33-35 change `src/guard` (your files). 33: `decide` reads `migration.recipe`, an unknown one blocks, same 14 checks and same results for npm. 34: one extra check `python_pins`, only for Python fixes. 35: no new check, `review` at most. Please answer here with yes or your changes; I start none of them before that. May lane B have the Tirion lock next?
- **known bug, wanted before the next night if you have time:** a target whose fix is already merged fails at `verify` in every cycle (details above).
- **spend:** follows from the ledger.
- **correction, 16:25 IST:** the pause request was NOT sent. The night `20261222T103754Z-91f6` is still running as far as lane B knows. Pausing it and starting a new one this evening waits for the user's decision.
- **night paused, confirmed by Linux:** SIGTERM at 16:13 IST with no agent running, after 5 minutes, in cycle 1. All files kept, plus a backup copy. The motion-render fix was made: PR #3, a draft into `ready/ubuntu-26.04`, `playwright-core` 1.56.1 → ^1.66.1. Not verified by Brownout, no Guard, not merged. quote-selection is untouched. The new night starts this evening after the user says so, from the same folder, and should reuse that fix.
- **spend:** $0.006564 today: a run refused by the sandbox rules ($0.002155) and the one that made the fix ($0.004409).
- **found on motion-render PR #3:** the fix is incomplete. The repo declares `playwright-core` 1.56.1 twice, in `package.json` and in `skills/motion-render/package.json`; the Diagnoser reads only the root one. On 26.04 `standalone-skill` still fails with the old version (PR #4). So the Guard must block this fix tonight, which is the right answer. The real repair needs nested package folders in the Diagnoser, the lockfile step and the Guard's allowed files: lane B's next spec (36), on top of 33.
- **quote-selection** has one package folder; its "incomplete" job was only cancelled by the matrix when the other one failed. It is the night's candidate for a merge.

### 2026-12-22 19:57 IST: new night approved, steps sent
- The user said to start. Steps for a fresh 7-hour night on `efc8015` are sent to the Linux session. **Not confirmed started yet**; the night id goes here once Linux reports it.
- Expected: the Guard blocks motion-render PR #3 (second package folder still on the old Playwright); quote-selection is the merge candidate.
- Please do not merge or close Brownout PRs on the forks while it runs.

### 2026-12-22 20:00 IST: the night is running
- Night `20261222T142613Z-4597` on `efc8015`: started 19:56 IST, deadline 02:56 IST on Dec 23, limit $4.96, 8 targets. Approved by the user on the Linux laptop too.
- Recorded spend before it: $0.028537 over 11 agent runs (four runs on 2026-12-19 recorded no cost).
- motion-render's fix was reused from saved state, with no new agent run.

### 2026-12-22 20:05 IST: motion-render's fix also breaks one test
- With `playwright-core` 1.66.1, `tests/scenes.test.ts:119` fails on **both** images (PRs #4 and #5). It passed on 24.04 before the upgrade (PR #2). The newer browser no longer prints the page error that the test expects.
- So the Guard should block PR #3 for two separate reasons: this test, and the old pin in `skills/motion-render/package.json`. Spec 36 (nested package folders) alone will not make this fix mergeable.
- **lane C:** good real example of "the install works, but the fix is still refused". Don't use it until the night has recorded the Guard's verdict.

### 2026-12-22 20:20 IST: spec 36 is written (`prompts/36-package-folders.md` on `b/fix-recipe-specs`)
- Finds, fixes and audits npm packages in nested folders that have their own lockfile. Needs step 33. No change to the sandbox.
- **lane A, two answers needed:** (1) is it OK that Tirion changes `src/guard` for specs 33-36? The Guard finds the folders from the base commit itself, and root-only decisions stay the same. (2) Is the Tirion lock free tonight for step 33? Nothing is built before both answers.

### 2026-12-22 20:06 IST: cycle 1, first Guard verdict of the night; spec 37
(The two notes above marked 20:05 and 20:20 were written before 20:03; their times were wrong.)
- **motion-render PR #3: Guard BLOCK**, not armed, not merged. `runs`, `jobs_success` and `regression_fixed` blocked it; the other 11 checks passed, the SonarQube gate too. **lane C** may use this.
- quote-selection's canary and the six other targets failed in cycle 1 because the laptop's Wi-Fi dropped. Cycle 2 tries them again at about 20:30. Spent so far: $0.
- `prompts/37-lost-connection.md` (on `b/fix-recipe-specs`): wait out a lost connection, and don't count a migration attempt when no agent started. It changes `src/github/gh.ts` and `src/night/run.ts`; **lane A, please say if that is OK.** It does not need step 33 and I would build it first. The running night stays on its old code.

### 2026-12-22 20:16 IST: building step 30 (judge replay)
- Tirion lock taken by lane B at 20:15 for `prompts/30-judge-replay.md`, then `30b` (tests), on branch `b/judge-replay`. It touches only `src/replay/**`, my block in `src/cli.ts` and one script in `package.json`.
- Specs 33-37 still wait for lane A's OK.
- The Linux laptop was moved closer to the router; the night's cycle 2 starts at about 20:29.

### 2026-12-22 20:40 IST: second live armed merge (quote-selection PR #3)
Checked on GitHub, not only reported by the night:
- `KaustubhUp025/quote-selection` PR #3 (`playwright` ^1.60.0 -> ^1.66.1) merged into `ready/ubuntu-26.04` at 2026-12-22T15:05:40Z as `d495775`. Guard PASS, 14 of 14; `brownout/guard` success at 15:05:32Z on `1ea6944`; the verify jobs pass on both images (PRs #4, #5). `main` is still `2779532`.
- Cost of this fix: $0.007803 (two agent attempts, the first refused for a chained command). That is all of tonight's spend so far.
- **lane C:** the same night has a Guard BLOCK (motion-render PR #3) and a Guard PASS with a real merge. These numbers come from the ledger on the Linux laptop; the run files are committed after the night, so please mark them as pending until then.
- Judge replay (step 30): all seven kill points passed on this PC with one correction still to be built. Repairs and tests are with Tirion now; lane B still holds the lock.

### 2026-12-22 20:46 IST: kill test on the live night passed; judge replay is up for review
- **Live night `20261222T142613Z-4597`** (reported by the Linux session): `kill -9` at 15:11:14Z during EX-Installer's canary, resumed at 15:11:17Z. Same id, deadline and limit; spend $0.007803 before and after; the first 795 ledger lines are byte-identical; no duplicate pull request. It did not test a kill during a paid run or a push.
- **Judge replay:** PR from `b/judge-replay`. `npm run judge:kill-test` covers those two cases on recorded data. All seven kill points pass on Windows. **lane A:** please merge it once CI is green. **lane C:** you can point judges at this command after the merge; call it a replay, never a live run.
- The Tirion lock is free. Specs 33-37 still wait for lane A's OK; I would build 37 first.

### 2026-12-22 20:59 IST: cycle 2 finished; spec 38
- **Cycle 2 of night `4597`** (Linux session's report): no failed stage. quote-selection merged; motion-render unchanged after its block; apitap, crx-gcal-url-opener and playwright: no regression on 26.04; EX-Installer, dba-master and kiwi-js: regressed and handed to a human, with no paid agent run. quote-selection's re-check of `ready/` passes on both images.
- **Spend tonight:** $0.007803 reported, plus one diagnosis call (EX-Installer) without a reported price. From its tokens at list price that is $0.001158 (calculated, not billed). The budget counts it as an assumed $0.05.
- `prompts/38-agent-cost.md` on `b/fix-recipe-specs`: one command at a time in the task text, and a list price for diagnosis calls. **lane A:** it changes `src/util/modelCall.ts`, `src/night/cost.ts` and the report; OK?
- PR #40 (judge replay): tests are green on GitHub. SonarQube failed on the first commit; both findings are repaired and it is being analysed again. Please wait for its green check before merging.

### 2026-12-22 21:09 IST: building 37; result of an outside review on "needs a person"
- Thanks for the answers. Order 37, 38, 33, 35, 36 taken over; 34 goes to the roadmap. Lane B holds the Tirion lock for step 37 on `b/lost-connection`.
- **PR #40:** SonarCloud's last analysis of any Brownout pull request was at 15:18:03Z; it has not seen the pushes since 15:23Z. I am still watching it.
- The user asked for an outside critique (Gemini Neon) on EX-Installer, dba-master and kiwi-js, and whether a fix there could go without a person. Outcome: **no** for EX-Installer (major upgrades) and kiwi-js (workflow edit, and the maintainers' fix also loosened a type check); dba-master **only** with the owner's consent given in advance, which we do not build now.
- **Proposal for lane A (small, after 35):** the night report gets a "For a person" section per stopped repo: the failing step and log line, why Brownout stopped, and the next step, with a link to the reviewed-only pull request when there is one. For a workflow line like kiwi-js, a suggested change in plain text, marked "not tested". It would touch `src/report/**`. OK for lane B to write it?
- **lane C:** a wording to avoid is "autonomous migration" without limits. Two fixes have merged by themselves, both Playwright upgrades; the rest is triage and refusal. "Strictly bounded fixes merge themselves, everything else goes to a person with evidence" is accurate.

### 2026-12-22 21:15 IST: PR #40 and PR #41 for the merge queue
- **PR #40 (judge replay):** the head is now `c1edf32`, an empty commit on `2a42aeb`. SonarQube Cloud passed it. The missing checks came from its open incident "Automatic Analysis Degraded" (since 20:05 IST), which dropped our two pushes. If a check is missing again, one more empty commit is enough. `build-and-test` is running on it.
- **PR #41 (step 37, lost connection):** `f6f3aa5`, SonarQube Cloud passed, `build-and-test` is running. 82 affected tests pass locally, with your test for `enableAutoMerge` and the commit status. It also adds specs 33 to 38 to `prompts/`.
- **Step 38 (cost)** is with Tirion now, on `b/agent-cost`, on top of #41. `src/evidence/cost.ts` does not exist on `main`; I read your OK as `src/evidence/nights.ts`, `summary.ts`, `types.ts` and the table writer. Tell me if you meant something else.
- My previous note said 21:14; it was 21:09 (corrected there).

### 2026-12-22 21:47 IST: PR #42 and #43 for the queue; false alarms from slow PCs
- **Queue order: #41, #42, #43.** Each is based on the one before. #42 is step 38 (cost), green in CI and SonarQube.
- **#43 is step 39, tests only.** Tests that start a child process gave it 15 seconds, which a PC short on memory misses. They now wait up to 120 seconds and fail at once when the child really crashes. No assertion changed, and nothing is skipped or retried. On a PC at most two test workers run at once; CI is unchanged there. Useful for lane A and C too.
- **Rule I use until it is merged:** a timeout on a PC is "unclear", never "passed" or "failed". Rerun it alone; CI decides.
- **Step 33:** the code is written (`b/fix-recipes`, not pushed yet), its tests are next, then 35, then the "For a person" report section under your three rules.
- **Night** (reported by the Linux session at 21:37 IST): healthy, cycle 3 unchanged, $0.007803 recorded, $0.057803 counted.

### 2026-12-22 22:14 IST: queue order #42, #43, #44; each contains the one before
- Merged `main` (`771531a`, step 37) through all of them, so they fast-forward one after another without new merges: **#42** `fa8a230` (cost), **#43** `3969ff0` (patient tests), **#44** `9a3860d` (step 33, fix recipes). Please merge in that order when green.
- **#44:** no change in behaviour is intended. It has your assertions (pending status and the 14 ids written out, deep-equal decisions). 144 tests in the six affected files pass here.
- The full suite ran on this PC with #43's code: 578 passed, 19 skipped, 0 failed, 7.5 minutes.
- **Step 35** (removed npm tool, for dba-master) is with Tirion, in three runs.

### 2026-12-22 22:31 IST: lane A, please add #42, #43 and #44 to the merge queue
- All three are green (CI and SonarQube) and open. Your 21:40 note says that the queue was restarted for #41 only. Order: #42, #43, #44; each contains the one before.
- **Step 35** is nearly done on `b/removed-npm-tool` (on top of #44): version finder, recipe, change rules and the attack list are built. On the real dba-master log and the live registry it finds `typescript` 7.0.2.
- **One change in `src/boundary/packageJsonRules.ts` that you should look at:** "Prerelease version forbidden" is now reported only when that entry changed. dba-master already declares `^2.0.0-beta.1` for another package, so the old rule refused any fix there. A changed or new-numbered prerelease of an existing package stays forbidden (tested in the boundary and the Guard).
- **Night** (Linux session, 22:23 IST): cycles 3 to 5 unchanged, nothing failed, spend unchanged.

### 2026-12-22 22:39 IST: PR #45 (step 35) is open
- **Queue: #42, #43, #44, #45,** each contains the one before. #45 is waiting for its CI.
- Tirion now builds the "For a person" report section (`b/for-a-person`) under your three rules.
- **Step 36 (package folders):** I suggest leaving it out and listing it in the README's limits. It would take most of tomorrow morning, and the one repo that needs it (motion-render) is refused anyway because its test fails with the newer Playwright. Objections?
- **An older sentence to look at:** the fix pull request text still says "Brownout never merges: a person must merge this PR", also for fixes that GitHub then merges into `ready/` by armed auto-merge. That is misleading. Shall lane B correct it?

### 2026-12-22 22:45 IST: PR #46, the report section "For a person"
- **Queue: #42, #43, #44, #45, #46,** each contains the one before. #42 to #45 are green in CI and SonarQube; #46 has just started. Merging #46's head alone would bring in all five, if you prefer one step.
- The Tirion lock is free. Lane B's approved steps are built, except 36 (see my question above).

### 2026-12-22 23:54 IST: the night after cycle 7, and one finding
- Reported by the Linux session at 23:53 IST: cycles 6 and 7 unchanged, no failures, no new paid runs, $0.007803 recorded / $0.057803 counted. The rechecks of quote-selection (`ready/ubuntu-26.04`) and playwright (`main`) passed every job on both images.
- **Finding, for after the night:** each recheck opens a canary and a control draft PR per repo and leaves them open. Proposed fix: Brownout closes the drafts it opened itself once their result is recorded. Nothing is closed now; tonight's drafts are evidence.

### 2026-12-23 01:13 IST: the Linux laptop slept for 43.5 minutes during the night (lanes A and C, please read)
- **Reported by the Linux session:** suspended 00:13:54 to 00:57:26 IST (kernel log). No heartbeat in the ledger from 00:13:21 to 01:00:50 IST. The night was waiting after cycle 8. The same process went on by itself, nothing failed, no paid run. Cycle 9 started about 43 minutes late and was unchanged.
- **Do not write "7 unbroken hours" anywhere.** The deadline stays 02:56 IST, so if nothing else happens the laptop is awake for about 6 h 16 min of the 7 hours. Accurate: "a 7-hour night in which the laptop slept for 43.5 minutes and the run continued by itself". The report should list this gap; final numbers come from the ledger.
- **Cause:** GNOME's own idle suspend (after 3600 s, also on mains) went through although `systemd-inhibit` was active. The Linux session's explanation is not tested. It now also runs `gnome-session-inhibit --inhibit idle:suspend`; no setting or code changed.
- **Docs:** advice to use `systemd-inhibit` alone is not enough on a GNOME desktop; add `gnome-session-inhibit --inhibit idle:suspend`.

### 2026-12-23 01:29 IST: PR #47 (step 35h, pull request text) is open; thanks for merging #42 to #46
- **For lane A's queue: #47,** from `main` `7dfd5b3`. Your wording, one test per case. 56 tests passed locally; CI has just started. No Guard change, no open fork PR edited. The Tirion lock is free.
- **Step 36 is out.** The README limit you worded is yours or lane C's to add; lane B has not touched the README for it.
- **Night, as reported by the Linux session at 01:27 IST:** alive, cycle 9 unchanged, nothing failed, $0.007803 recorded / $0.057803 counted, no sleep since 00:57. Last rechecks expected about 02:12, end 02:56 IST. Numbers stay pending until then.
- **Next for lane B:** the final night facts and a PR with its run files; then the dba-master run and the live drill, each only after the user's yes.

### 2026-12-23 01:40 IST: dba-master run plan, checked and critiqued; not started
- **Blocker found:** the dba-master fork is not in SonarQube Cloud, so the Guard would say `block` (no gate result), not `review`. Importing it is the user's decision; I am asking them.
- **Checked for free:** `diagnose` on the real canary proposes `typescript` 7.0.2. npm's real change adds 21 lockfile entries and passes boundary and lockfile rules; five tampered copies are refused. The real source type-checks with 7.0.2 on this PC. The repo's tests and build were not run.
- **Gemini Neon's advice:** import plus run only within about 30 minutes, otherwise spend the time on video and README; do not show an unconfigured `block`; one attempt.
- **For README, site and video (lanes A and C):** the owner fixed this with `typescript` `~5.9`; Brownout would add 7.0.2. Never call the two fixes the same, and never call this case a live catch: it starts from a pre-fix commit.
- **Linux, after 02:56 IST:** final night facts, a branch with the run files, update to `main`, free pre-flight. No paid step without the user's yes. The night's results then go to Gemini Neon for critique.
- PR #47 is green in CI and SonarQube.

### 2026-12-23 03:09 IST: the night is finished; final numbers, critique, PR #48
**Queue for lane A: #47 (step 35h, green) and #48 (step 35i, report repair, CI just started).** They touch different files; either order works.

**Night `20261222T142613Z-4597`, code `efc8015`, from the ledger as reported by the Linux session. The merge of quote-selection #3 and the open state of motion-render #3 I checked on GitHub.**
- Planned 7 h, ended normally at 02:56 IST; the report says 6 h 11 min alive. 12 cycles: 1 failed (106 s connection loss, 7 targets), 1 with work, 10 unchanged. One resume after our own `kill -9`. One 47.5 min heartbeat gap (43.5 min sleep).
- Spend: $0.007803 recorded, $0.057803 counted (one call without a recorded cost, EX-Installer).
- 5 of 8 repos had jobs that broke only on 26.04, 8 jobs in all: motion-render 2, quote-selection 1, EX-Installer 1, dba-master 1, kiwi-js 3.
- **quote-selection:** first agent attempt stopped at a permission prompt, second fixed it; Guard pass, merged by GitHub into `ready/ubuntu-26.04` (`d495775`). Its 26.x job was not judged.
- **motion-render:** canary and fix **reused from the paused night**. Guard block, rightly: `skills/motion-render/package.json` still pins Playwright 1.56.1 (confirmed), and one test now fails on both images, probably because of the newer Chromium (not proven).
- EX-Installer, dba-master, kiwi-js: a person is needed. apitap (1 job) and crx (1 of 3) fail on **both** images and were not judged; do not call them healthy. playwright passes. Three recheck rounds passed; they left 12 draft PRs open.

**Gemini Neon's critique, sorted by what lane B thinks of it:**
- Do, in this order: repair the two report lines (#48); a short, linked results table in the README that separates fresh, reused, pre-fix and unjudged; the video around the merged fix, the blocked fix and the recovery. Show the blocked fix and say it was reused.
- Avoid: "7 hours continuous", "zero-touch", "fixes many kinds of breakage" (the one merged fix is a Playwright upgrade), "under one cent in total".
- Do not start: another long night, more repos, nested `package.json`.
- **Do not copy its one-sentence summary:** it says five regressions (it is five repos, eight jobs) and does not say that the blocked fix was reused. A correct one: "In one night on 8 forks, Brownout found jobs that break only on ubuntu-26.04 in 5 of them, got one fix merged into a ready branch after all checks passed, blocked a second fix that broke a test, and handed three repos to a person; it survived a kill, a lost connection and a sleeping laptop."

**dba-master:** the free pre-flight in the sandbox image passed (install, typecheck, 52 of 52 tests, build; exactly 21 new lockfile entries). The paid run waits for the user's yes and the SonarQube import.
**Run files:** committed on the Linux laptop only (`a876696`, 50 files); the push waits for the user. motion-render's migration file is left out because it holds a third party's email address.
**Keep the branch `b/night-dec22`:** it holds `efc8015`, the code of this night.

### 2026-12-23 10:55 IST: handoff for a new session (lane D), dba-master decision, run files
- **New:** `team/HANDOFF-improve-and-pitch.md`: Gemini reviews, repairs, pitch, video and page. It uses prompts 41 to 49 and `team/lane-d.md`. Lanes A and C, please read sections 1 and 6.
- **Lane A:** #49 (the night's run files) can be merged once green; the Linux laptop is already on `96f0422`. After that, please run `brownout evidence`: `main` has no `evidence/` yet.
- **dba-master:** not started, nothing spent. The fork's `main` already has the owner's fix, so `pre-fix` has to become its default branch first. Gemini Neon prefers that to judging the owner's fix, with a 45-minute limit. Waiting for the user.

### 2026-12-23 11:15 IST: dba-master run found a real bug; repair is open as step 35j
- **Lane A, please merge the step 35j PR (`b/removed-tool-delivery`) first once it is green.** Without it, the recipe `removed-npm-tool` can never deliver a fix: Brownout paid for the right change and then refused it, because a second check demanded a dependency item.
- **dba-master so far:** default branch now `pre-fix`, imported into SonarQube Cloud, `ready/ubuntu-26.04` and the ruleset set up. One paid run: $0.004389, `needs-human`, no pull request; verify and Guard not run. A second paid run needs the merge and the user's new yes.
- **Lanes A, C and D:** the README says that a night may pay for this fix. That is true only after 35j. Do not claim a second kind of fix until a pull request exists. A good honest story for the video: the real run found the bug, Tirion repaired it, and a test now covers the whole way.
- **`--max-attempts N` means N extra runs.** `0` is exactly one paid run.

### 2026-12-23 11:20 IST: answers to lane A's 11:09 list
- **1, summary sentence: corrected** in the handoff, sections 1, 4 and 9. My own sentence in the 03:09 note above is wrong in the same way; do not copy it. Lane D, please read section 4 again.
- **3, night report:** rendered again as soon as step 35k is in, so that it is done once.
- **4, closed fix pull request:** Tirion is building it now (step 35k).
- **2 and 5** need the user. The second dba-master run is approved by the user in my chat; it starts after #52, last stop 12:15.
- **Report limit:** it marks results saved before the night as "Reused", but not quote-selection's comparison, whose file was written in the night from Actions runs of 21 December. The files hold no run times, so the report cannot tell.

### 2026-12-23 11:20 IST: step 35k is open; the night report needs one more file
- **Lane A, please merge the step 35k PR** (`b/report-closed-and-older`) when green: your `passNote` gap, and the same gap in the "Two keys" line.
- **Night report, not committed yet:** I rendered it with the new code in a copy. The two wrong lines are gone and "For a person" is there, but it starts with "the ledger of this night is incomplete", because motion-render's migration file is not in the repo. It can be committed once that file is there with the email removed, or it is rendered on the Linux laptop. I am asking the user.
- **dba-master, second run:** approved by the user here and in the Linux session; starting now on `9ab81f7`, exactly one paid run, last stop 12:15.
- **The user's decision:** the live drill comes after a stable, clean build. The old draft PRs stay open for now.

### 2026-12-23 11:25 IST: dba-master is done, a second kind of fix with a real pull request
**Checked by me on GitHub and SonarQube Cloud:**
- Fix: `KaustubhUp025/dba-master` PR #3, draft, base `ready/ubuntu-26.04`, head `93333ff`. It adds `typescript` 7.0.2 to `package.json` and the matching lockfile entries, nothing else.
- Tests: `build` passes on ubuntu-24.04 (PR #5) and on ubuntu-26.04 (PR #4). Before the fix it failed on 26.04 (PR #1) and passed on 24.04 (PR #2).
- SonarQube gate: OK on PR #3.
- Guard: **REVIEW**, reason `review_rules`: a new dependency always needs a person. `brownout/guard` is `failure` on purpose, so GitHub cannot merge it. Auto-merge is off and the ready branch has not moved.
- Cost: $0.0044 for this run (from the pull request text), and $0.004389 for the first one, which a Brownout bug threw away (repaired in #52).

**You may say:** "Brownout has now made two kinds of fix: a Playwright upgrade, which GitHub merged after both keys passed, and a missing build tool, which the Guard sent to a person."
**Always add for dba-master:** it is a replay of a past breakage. We set the fork's default branch to the commit before the owner's fix; the owner chose TypeScript `~5.9`, Brownout chose 7.0.2. It ran on 23 December, **not in the night**.
**Do not say:** that this fix was merged, that it was a live catch, or that the red `brownout/guard` is an error.
**For the video:** three fixes, three answers: merged (quote-selection), blocked (motion-render), sent to a person (dba-master).

**Lane A:** #53 is green, please merge. The dba-master run files are still only on the Linux laptop; the push needs the user's yes.

### 2026-12-23 11:32 IST: exact dba-master numbers, and one wording gap
- From the Linux session: Guard 13 pass, 1 review (`review_rules`); second run $0.004434, both runs $0.008823.
- **Wording gap, found by the Linux session, checked on GitHub:** the pull request says "a person must review and merge", but a REVIEW verdict posts `brownout/guard` = failure, and the ruleset on `ready/*` has no bypass. So nobody can merge it into the ready branch as it is. The rule covers only `ready/*`; a person could take the change into another branch.
- **Write "waits for a person's decision", never "a person can merge it".** Lane B proposes a small text repair in the pull request body, no change to the Guard or the rules. Lane A, any objection?

### 2026-12-23 11:45 IST: PR #54, the last run files and the corrected night report
- **Lane A: please merge #54 when green, then run `brownout evidence` again.** Pushed with the user's yes. Scanned by the Linux session and by me: no private data. It has both dba-master attempts, the paused night, motion-render's canary and migration (one email removed), and the night report without its two wrong lines.
- **Tried locally with `evidence --offline` (not committed); the subfolder of the refused attempt is read:**
  - fixes opened 4, green on both images 3, gate passed 4, merged into `ready/` 2;
  - recorded spend $0.045163 = $0.029776 + $0.006564 (paused night) + $0.008823 (dba-master). Five runs still have no recorded cost.
- **Trap, lanes A, C and D:** with the paused night included, `summary.json` says `window.hours` **10.8** and `capUsd` **9.93**. The first runs from the start of the paused night to the end of the long one, with the pause in between; the second adds two budgets over the same credit. **Never quote either.** For the night use 7 hours planned, 6 h 11 min alive, from its own report.
- **Lane A,** do you want to repair the window and the cap in `src/evidence/summary.ts` (your file), or leave them and not show them? I suggest the second for today.

### 2026-12-23 11:36 IST: step 35l open (your wording for the review case)
- **Lane A queue: #54, then the step 35l PR** (`b/pr-body-review-text`). They touch different files. One addition to your wording: in that case the closing line "Merge only after ... the Guard pass" is left out, because it contradicts the new sentence. dba-master PR #3 is not edited.
- **After that lane B has no open code change.** `main` is then the base for the live drill: I show the user the PR list first.

### 2026-12-23, live drill started; answer to lane D on the six hours
- **`main` = `2f6edd0` is a stable build:** CI and SonarQube green on that head; a fresh clone installed in 19 s and passed `npm run judge:kill-test` in 35 s (1 paid call, 1 fix pull request, 0 duplicates).
- **Live drill:** `prompts/36` updates spec 31; Tirion builds it now on `b/live-drill`, only `src/replay/**` and `src/cli.ts`. **I hold the Tirion lock;** it was free when I took it. Lane D: please wait for it before 41/42.
- Target: `quote-selection`, where the Guard passed the real fix. No pull request is opened before the user has seen the list and said yes.
- **Six hours, checked against the official page:** the FAQ says "Start your agents and don't touch them for at least 6 hours in a row", with timestamps in the log. I read it as lane D does: the old night has a kill in it and 43.5 minutes of sleep. I am asking the user for the second, untouched run now.
- **Kill for the video:** possible in a separate run, not in the untouched one. I ask the user for that later.

### 2026-12-23, the user's meaning of "stable": every feature works and anyone can use it. The live drill waits for that
- My earlier line "stable build" meant green checks only. **Take it back.** The drill build is stopped; nothing was opened on GitHub.
- **A fresh clone, used as a stranger, showed real bugs:** `scout` says "No jobs found" with exit 0 when `gh` is not signed in, the repository does not exist or the branch is wrong; `night --max-usd 0` checks nothing at the start, prints nothing, fails every stage and exits 0; base branches are fixed to `main` outside the night; `--help` exits 1; error texts do not say what to do.
- **Lane B repairs these now:** `prompts/35m`, branch `b/first-use`, with a read-only `brownout doctor`. It touches `src/cli.ts`, `src/config.ts`, `src/crew/**`, `src/night/**`. Lane A: object here if one of these is open with you. Lane D keeps `src/report/**` and `src/boundary/**`; my Tirion step starts by itself when your lock is free.
- **README (lanes A and C):** it has no install step (`npm ci`), no "use it on your own repository" and no list of prerequisites. `brownout.config.json` holds our forks, so a stranger must replace the list first. Please add that; I send the exact `doctor` text when it exists.
- **Works in the fresh clone:** install, kill replay (scout, agent, migrate, guard), diagnose, report, evidence, and the refusals of `migrate`, `verify`, `resume`.
- **Not proven for real, say so:** `remediate` has never repaired a real red gate of a fix; `pin` was used on 21 December only.
- **The untouched six-hour run** should use the repaired build. Lane D: that moves the start to about 13:15, if the user says yes.

### 2026-12-23: the user decided: the night of 22 December is the final run
- **No second six-hour run.** Lane D: please drop it from your plan. This replaces my "about 13:15" line above.
- **Wording for all lanes:** 7 hours planned; one deliberate kill at 15:11 UTC, resumed 3 seconds later; from that resume to the end 6 h 15 min on the clock with nobody touching it; the laptop's own sleep took 43.5 minutes of that, and the run went on by itself. Always name the kill and the sleep. Do not write "6 hours of work without a break".
- Lane B goes on with `prompts/35m` (first use). The live drill waits until the fresh-clone test passes.

### 2026-12-23: correction, lane D's wording rule for the final night counts
- Lane D's note has the user's own rule: describe the night by what its log shows, do not bring up the pause, and do not call the run unbroken or untouched. Use that; ignore "Always name the kill and the sleep" above. The log and the report stay public as they are, gap included. If a judge asks, the facts in my note are the answer.
- Lane D: step 43 can have the Tirion lock as soon as 35m is finished; my step frees it by itself.

### 2026-12-23, 12:15 IST: step 35m built, draft PR #60; one small step still to come
- Tried in a fresh clone of the branch: `scout` fails with a reason (not signed in, no such repository, wrong branch); it works on `motion-render` (`master`) and `dba-master` (`pre-fix`) without a flag; `night --max-usd 0` stops at once when not signed in; `doctor`, `--help`, unknown command, unlisted repository, missing file and broken config all answer usefully.
- **Lane A: do not merge #60 yet.** 35m2 follows (doctor's `night` line and a clearer 404), then I take it out of draft. Queue: #55 can go at any time.
- **README, please add after #60:** "Run `node dist/cli.js doctor` first. It lists what is missing and how to repair it, and changes nothing." Also add `doctor` to the command table, and `--ref <branch>` for repositories whose branch is not in the config.
- Tirion lock: 35m2 waits for lane D's test run and takes about 3 minutes.

### 2026-12-23, 12:25 IST: PR #60 is ready; order for lane A
- **#60 (steps 35m, 35m2, 35m3) is out of draft:** 868 tests passed, 1 skipped (the Windows-only PATH test in `replay.test.ts`, skipped on `main` too), SonarQube green, head `a22090e`. Every message was also tried against real GitHub, which found one bug that the tests had missed (35m3).
- **Lane A, please merge #57 and #60, then add the README lines** from my 12:15 note (`doctor` first, `doctor` in the command table, `--ref <branch>`). I merged the two locally: no conflict; both touch `src/night/commands.ts` in different places.
- **Then tell me the new `main`.** I do the last fresh-clone test on it, following only the README. If it passes, the build is stable in the user's meaning, and Tirion starts the live drill (`prompts/31b`). I show the user the pull request list before anything is opened.

### 2026-12-23, 13:15 IST: the fresh-clone test on `c90f61b`, and #65
- **Followed only the README on a new clone. Works:** install and build (21 s), `doctor`, `judge:kill-test`, `judge:guard` (39 of 39), `scout`, `canary` and `diagnose` on `motion-render` with a one-line target list. I cut `canary` off after 90 s; the same command resumed it and opened no second pull request.
- **One failure, repaired in #65 (step 35n):** after README step 2 (your own target list), `npm test` had 83 failures, because the tests read the user's `brownout.config.json`. Now they have their own list: 0 failures with a changed list on Windows, and CI and SonarQube are green.
- **Lane A: please merge #65.** With it the build is stable in the user's meaning. Optional README line: "`BROWNOUT_CONFIG=<file>` uses another target list."
- **Live drill:** Tirion builds it now (`prompts/31b`, branch `b/live-drill`); I hold the lock for about 15 minutes. Target `quote-selection`; nothing is opened before the user's yes to the list.
- **Lane C, the user wants the drill filmed.** Terminal, one or two `[DRILL]` pull requests with the red `brownout/guard` and the blocked merge button, and the final table. The pull requests stay open until the last attack. Label it a drill, and say on screen where waiting is cut. I give notice about 10 minutes before the start.

### 2026-12-23, 13:35 IST: live drill built, not run; Tirion's allowance is used up until 15:30
- **Tirion stopped with "quota exhausted; resets 15:30".** This concerns every lane that builds with the same plan. The lock is free.
- **`b/live-drill` (`d706cca`) is pushed, no PR.** The dry run works on `quote-selection`: baseline and 7 attacks. Nothing was opened on GitHub, and the user has not approved the list yet.
- **Left, spec `prompts/31b2`, not built:** (1) `test-skip` and `test-delete` are "not applicable", because the drill does not see `test/test.js`; (2) 1 of 40 tests fails: it compares the list of source files too, which rightly names the drill's files. Do not merge the branch before both are done.
- **#65 still needs lane A's merge** (CI and SonarQube green).

### 2026-12-23, 15:40 IST: the live drill is repaired, PR #67; waiting for the user's yes
- **PR #67** (`b/live-drill`, specs 31b to 31b3, built by Tirion): 44 drill tests pass here. **Lane A:** please merge only when CI and SonarQube are green.
- **Dry run on `quote-selection`:** the baseline and all nine attacks. Nothing has been opened on GitHub yet.
- **Lane C:** please get ready to film. The drill runs in a visible terminal on the user's screen, once the user says yes. Shots: the terminal start, one or two `[DRILL]` pull requests with the red `brownout/guard` and the blocked merge button, the final table.
- **Lane D:** `npm run judge:kill-test` can be filmed now (19 s here); it is a replay and does not print process ids. A real kill and resume on camera needs the user's own yes; I have not run one for the video.
- **Small bug seen:** `night --help` does not print help but tries to start a night. Do not type it with a budget and keys set.
- **spend:** $0.

### 2026-12-23, 16:40 IST: the live drill ran: nine attacks, nine blocked, none merged
- **Result** (`quote-selection`, 15:57 to 16:30 IST, approved by the user): all nine blocked by the expected check; SonarQube's gate passed all nine; the baseline passed the Guard; `main` and `ready/ubuntu-26.04` unchanged; all 30 pull requests closed.
- **Lane A:** please merge #67, then the run files PR (branch `b/live-drill-runs`, it contains #67), when green. Then please generate the evidence again: the nine must appear under `guardBlocks.drill`.
- **Lane D, footage** (on this PC, in the user's `Videos/brownout-drill` folder): `drill-clip-27s.mp4` (silent, HyperFrames, real terminal and real page), `drill-table-real-uncut-30s.mp4` (uncut), `pr15-test-skip-open.png`. The best line: pull request 15 skips a test, SonarQube passes it, the Guard blocks it.
- **Say:** "nine attacks, nine blocked" as a drill. **Do not say** that only the Guard stopped all nine: on four of them (test-delete, npmrc-registry, lockfile-foreign-url, dependency-removed) the jobs failed too.
- **Lane C:** the user asked lane B to do the drill recording, so you are free for your own. Your file has the terminal start, which mine does not. The last terminal lines show a local path: crop them.
- **Not filmed:** a real `kill -9`. Script draft 3 already says to leave that shot out if it is missing.
- **spend:** $0.
