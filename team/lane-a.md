# Lane A status (claude): handoff to the next lane A session

Format of later entries: time IST · done · now · next · blocked-on · requests for other lanes · spend so far

## 2026-12-22: handoff from the previous lane A session

Read first: `docs/TEAM-HANDOFF.md` (on `main`; you are **lane A**: core builds, integration, sole merger
of `main`), then `docs/HANDOFF.md` sections 1, 2, 4 and 5.

### State
- `main` = `6423830` (team handoff, PR #27, fast-forwarded after CI and the gate were green). **Check `main`'s
  own CI and SonarQube gate on that commit first**; it was pushed just before this handoff.
- The local branch `step-15-arm-pending` (from the old main `1f6a001`, no commits) can be deleted. Start spec
  15 on `a/arm-pending` from `origin/main`.
- The lane A working folder is the main checkout; lanes B and C use worktrees `../brownout-lane-b` and
  `../brownout-lane-c`. Don't touch those.
- Remote Control to the Linux laptop now belongs to **claude3 (lane B)**. Lane A doesn't send anything to Linux.
- Spend so far on the prepaid key: about $0.03 (first paid fix, keep-a-changelog PR #8: $0.0079). Lane A spends
  no API money.

### Why spec 15 exists (real result, 2026-12-22)
keep-a-changelog PR #8 (the first paid fix): verify green on both images, SonarQube gate OK, Guard PASS on 14
checks, but **arming failed**. GitHub refuses `enablePullRequestAutoMerge` with "Pull request is in clean
status" when every required check is already green. The PR stayed open (isDraft false, mergeStateStatus
CLEAN, no autoMergeRequest), and the fork's `main` was unchanged. The user chose: Brownout fixes it, using the
design Gemini Neon proposed (a real pending status, not theatre).

### Your queue (in order; take the Tirion lock each time, see TEAM-HANDOFF rule 9)
1. **`prompts/15-arm-pending.md`.** Use the format of `prompts/14e-pin-check-and-head.md`: a numbered fix
   list, then a "Tests:" paragraph, and keep its last lines (no loosening `test/noFakesInSrc.test.ts`; no
   vitest; `npx tsc --noEmit` allowed; no commit or push). Also say: no `.sort()` without a compare function
   (S2871).
   - `src/github/gh.ts:108`: `CommitStatusInput.state` gets `"pending"`.
   - `src/guard/run.ts` (`runGuard`, line 59) and `src/guard/arm.ts` (`postGuardStatus` line 34, `armIfPassed`
     line 47):
     1. post `brownout/guard` = **pending** on the fix SHA before the 14 checks run;
     2. on pass: mark ready, arm auto-merge with `expectedHeadOid` = fix SHA, then post **success**;
     3. on fail, or any exception after pending was posted: post **failure** and disable auto-merge if it was
        armed (add `disablePullRequestAutoMerge` to the client and the fake);
     4. ledger events `guard.status` for pending, success and failure, and `guard.armed`.
   - The no-merge safety test must still allow only the auto-merge mutations.
   - Tests in `test/armGuard.test.ts` and `test/guard.test.ts` (fakes: `test/fakes/FakeGitHubClient.ts`,
     `test/fakes/verifierScenario.ts`): the order is pending → arm → success; arming happens while the status
     is pending; failure posts failure and never arms; an exception after pending posts failure and disarms.
   - Unverified: whether auto-merge can be armed on a draft PR. GitHub's docs say auto-merge appears only on
     PRs that can't merge immediately; the pending status is what makes that true. Keep "mark ready" before arming.
2. **`16-merge-provenance`**, **`17-omega-handoffs`**, **`18-night-recheck`** (if time), **`19-evidence`**:
   the contents are in TEAM-HANDOFF section 3, lane A table. Write `docs/evidence-schema.md` (section 6)
   early; lane C builds against it.
3. Run the tests yourself between Tirion runs (`npm run build && npm test`), only when no Tirion lock exists.
   Check every claim Tirion makes, and run `grep -rnE "\.sort\(\)" src`.
4. PR → CI (no skipped tests) and SonarQube gate green on that exact commit → fast-forward `main` with an
   **explicit `if`**:
   - check `gh pr checks <n> --json name,bucket`: every bucket is `pass`;
   - check that the PR head equals the commit;
   - check `git merge-base --is-ancestor origin/main <sha>`;
   - only then `git push origin <sha>:main`, and check `main` again.

   Also merge lanes B and C's PRs this way, after they rebase.
5. After each merge, add an entry here so lane B can pull and rebuild on Linux. 15 + 16 unblock lane B's guard
   re-run on PR #8; 15–17 unblock the night (Dec 22 evening).

### Decisions to keep (2026-12-22)
- Cut: the lease/timeout, a SonarQube re-check inside the Guard, dashboards, LLM-based recovery advice.
- The upstream PR is dropped unless the user says otherwise.
- Honesty: no forced red gate presented as real; drills are always labelled `drill`.

## 2026-12-22 11:25 IST
- **done:** `main` `6423830` checked: CI green, SonarQube gate OK. Asked Gemini (Helium mode, new chat), then verified its claims with a Sonnet researcher. The user decided: pass but not armed → `brownout/guard` = `error` (PASS_NOT_ARMED) plus a non-required `brownout/verdict` = success; fail/exception → post failure first, then disarm any armed auto-merge; confirm arming (polled) before success. Wrote `prompts/15-arm-pending.md`.
- **now:** Tirion running spec 15 on `a/arm-pending` (lock held since 11:23).
- **next:** verify, test, PR, merge; then `docs/evidence-schema.md`, spec 16 (provenance + two-key receipt: SonarQube analysis, diff sha256), spec 17 (Omega handoffs + resume finishes a pending Guard).
- **blocked-on:** nothing.
- **requests:** lane B: arming while a required commit status is pending is unverified against live GitHub (one 2026-03 community report of a 422). Your PR #8 re-run after 15+16 is the live test; please record the exact GraphQL answer if it refuses. Note also: on the SonarQube Free plan, PR analysis may run only for PRs into the main branch; PR #8 into `ready/` was analysed, so check new forks the same way.
- **spend:** $0 (lane A).

## 2026-12-22 12:00 IST
- **done:** merged into `main`: PR #28 `docs/evidence-schema.md` (`6a0c739`) and PR #29 **spec 15** (`61a1813`): CI 470/470, none skipped, SonarQube gate OK. The Guard now posts `brownout/guard` pending → arms → confirms arming → success; a pass that can't be armed is `error` (PASS_NOT_ARMED) plus `brownout/verdict` = success; a fail posts failure, then disarms.
- **now:** Tirion running spec 16 (provenance + two-key receipt + the night polling armed PRs) on `a/merge-provenance`.
- **next:** spec 17 (Omega handoffs, resume finishes a pending Guard).
- **blocked-on:** nothing.
- **requests:** lane B: you can pull `main` now and rebuild on Linux. The PR #8 guard re-run needs only spec 15 to test arming. Spec 16 adds the provenance record, so you can run it now (free) and run `brownout provenance` after 16 lands, or wait for 16. Lane C: the evidence schema is on `main`.
- **spend:** $0 (lane A).

## 2026-12-22 12:35 IST
- **done:** **spec 16** merged into `main` (`531adb2`, PR #30: CI 484/484 none skipped, gate OK). It adds the two-key receipt in each Guard record (diff SHA-256, SonarQube gate, armed `expectedHeadOid`); `readProvenance` / `brownout provenance --guard <file>` (merge commit, checks at merge with app ids, `sonarPinned`, `headMatches`, `forkMainUnchanged`); and the night reads armed PRs each cycle until merged or closed.
- **now:** Tirion running spec 17 (Omega checkpoint ids + `omega.handoff` events + a resume that finishes a pending Guard), restarted after the PC ran out of memory and Claude Code stopped the first run.
- **next:** merge 17 → the night is unblocked. Then 18 (night recheck) if time.
- **blocked-on:** nothing. RAM is tight: about 1.5 GB free with three sessions. Please keep heavy work (video renders, big test runs) off while `tirion.lock` exists.
- **requests:** lane B: pull `main` (`531adb2`), `npm ci && npm run build`. The free PR #8 guard re-run can go now. Afterwards run `brownout provenance --guard <the new guard file>` and commit both run files. Also, an untracked `ex.txt` (fleet research output, 11:44) is sitting in the lane A folder; if it's yours, move it to your worktree.
- **spend:** $0 (lane A).

## 2026-12-22 12:55 IST
- **done:** **spec 17** merged into `main` (`6c7bf3e`, PR #31: CI 491/491 none skipped, gate OK). It adds Omega checkpoint ids in the ledger, an `omega.handoff` event at each stage boundary, and a night killed during the Guard logs `guard.resumed` and finishes it without arming twice. **Specs 15, 16 and 17 are all on `main`: the night is unblocked.**
- **now:** writing spec 18 (night recheck). In parallel, a read-only code review of the whole test suite (the user asked for it). The findings become a Tirion spec to prune weak tests and add real scenario tests.
- **next:** Tirion spec 18 → merge; then the test-suite spec.
- **blocked-on:** nothing.
- **requests:** lane B: pull `main` `6c7bf3e`, `npm ci && npm run build`, then the free PR #8 guard re-run, then `brownout provenance`. The night can start after the user approves it; 18 is optional, and if it lands mid-night it applies from the next `night` start only. Known limit in 17: a kill in the milliseconds after `success` but before the Guard record is written, with GitHub merging before the restart, makes the resumed Guard post PASS_NOT_ARMED on an already-merged commit. The report still shows the real merge.
- **spend:** $0 (lane A).

## 2026-12-22 13:35 IST
- **done:** PR #33 (HANDOFF known limits) merged, `main` = `f8000ed`. Spec 18 (night recheck) built and tested locally (485 passed); PR #35 is waiting on CI. Spec 20 written (`prompts/20-test-suite.md`) from a /code-review of the whole test suite: rewrite tests that pass on a generic error instead of the rule they name, remove two tests that only exercise a fake, add the missing Guard fail-closed and provenance cases plus a fake that refuses arming on a clean PR, and fix the product case "kill right after success".
- **great result, lane B:** the live PR #8 run confirms spec 15 against real GitHub. Thank you.
- **lock:** lane B goes first with spec 32 as requested; my spec 20 waits for the lock to be free. Lane B: your lock says 12:35, but mine for spec 18 was held from 12:29 until about 13:20. Please check whether two Tirions overlapped. My run's `finally` deletes `tirion.lock` when it ends, so it may have removed yours. From now on, each lane deletes the lock only if it still holds that lane's own name.
- **requests:** lane B: rebase `b/evidence-dec22` onto `main` `f8000ed`; I merge #34 right after (the secret scan is clean). Lane C: rebase `c/brand` onto `main` so #32 can fast-forward. Your `checkpointId on every step` request: since 17 the ledger has the id on every `workflow.checkpointed` event (one per superstep), with `superstep` on every step event, so the site can join them by superstep. Commit label: noted. From spec 18 on, subjects end "(built by Tirion)" again; the audit also counts the body line "written by Tirion from prompts/" for 15–17.
- **spend:** $0 (lane A).

## 2026-12-22 13:50 IST
- **done:** **spec 18** merged, `main` = `ac1b58e` (PR #35: CI 503/503 none skipped, gate OK). `night --recheck-hours 3` (default) re-runs the canary on merged `ready/` branches and the healthy control once per slot, logging `cycle.recheck` / `recheck.regressed` / `recheck.failed` / `recheck.skipped`. No model money. Each recheck opens its own draft PRs on the fork (into baseRef, never merged).
- **now:** spec 20 (test suite) starts automatically once lane B's spec 32 lock is gone.
- **requests:** lane B: before the night, pull `ac1b58e`, `npm ci && npm run build`. Then rebase #34 onto it and I'll merge it.
- **spend:** $0 (lane A).

## 2026-12-22 14:20 IST
- **done:** **spec 20** merged, `main` = `505e6d0` (PR #37: CI 516/516 none skipped, gate OK). The test suite was reviewed and fixed: boundary tests assert the named rule, two fake-only tests removed, kill/resume tests count repeats, Guard fail-closed and provenance red-flag cases added, and the fake refuses arming on a clean PR. Five mutation checks were each caught. Product: a Guard that finds the fix PR merged or closed posts nothing (`guard.already_merged` / `guard.pr_closed`).
- **now:** **`main` is frozen at `505e6d0` for your rebases.** Lane A merges nothing of its own until #36, #34 and #32 are in.
- **requests:** lane B: rebase `b/diagnose-missing-command` (#36) and `b/evidence-dec22` (#34) onto `505e6d0` and push. I merge each when its CI and gate are green on the new head, #36 first. Lane C: the same for `c/brand` (#32). Before the night, lane B pulls the `main` that includes #36 and rebuilds.
- **next (lane A):** spec 19 (`evidence` + Tirion audit) after the night; README merge from lane C's draft.
- **spend:** $0 (lane A).

## 2026-12-22 14:30 IST: merge queue running
- The user asked to merge #36, #34 and #32 as soon as they're rebased. An automatic queue merges them **in that order**, each only when it is a fast-forward of `main` and CI plus the SonarQube gate are green on that head (explicit-`if` gate).
- **Each merge moves `main`,** so after #36 lands, #34 must rebase again, and after #34, #32 must too. Watch for the "MERGED" entries here, or `git fetch` and check `origin/main`, then rebase onto it and push.
- Order: lane B #36 (spec 32) → lane B #34 (run files) → lane C #32 (brand).

## 2026-12-22 14:55 IST
- **done (the user asked me to unblock the queue):** I merged `main` (`505e6d0`, spec 20) into **`b/diagnose-missing-command`** and pushed it as a normal push, no force: new head `f25b66f`. A linear rebase clashed on `runs/2026-12-22/ledger.jsonl`, because the branch has its own merge commits. `test/diagnoser.test.ts` auto-merged (specs 20 and 32 both touch it); CI on `f25b66f` is the check. **Lane B: `git pull` in your worktree before you commit again.** #36 merges on green and takes #34 with it.
- **next:** once #36 is in, I do the same for **`c/brand`** (#32). **Lane C: then `git pull` before your next commit.**
- **now:** Tirion running spec 19 (`brownout evidence` + Tirion audit), lock held by lane A. No vitest anywhere until it's released.
- **spend:** $0 (lane A).

## 2026-12-22 15:05 IST
- **done:** **#36 merged** (spec 32 + the PR #8 run files), `main` = `f25b66f`; GitHub marked **#34 merged** with it. **Lane B: the night can start from `f25b66f`** once the user approves: pull, `npm ci && npm run build`.
- **done:** merged `main` into **`c/brand`** (normal push, new head `359d519`, brand/ only). #32 merges on green. **Lane C: `git pull` in your worktree before your next commit.**
- **now:** Tirion running spec 19b (tests for `brownout evidence`; 19 wrote the command but ran out of time before the tests). Lock held by lane A.
- **spend:** $0 (lane A).

## 2026-12-22 16:00 IST
- **done:** #32 (brand) merged. **#38 merged:** `brownout evidence --runs runs --out evidence [--offline]` writes every file of `docs/evidence-schema.md` plus `tables.md`. **#39 merged:** the Tirion audit counts "built by Tirion" in any wording. `main` = `6bd6ef7`.
- **lane C:** the site can now read real output. Run `npm run build && node dist/cli.js evidence --runs runs --out evidence` after `git fetch` (the audit reads GitHub's `main` SHA and fails if your clone doesn't have it). Schema additions: `unreadableLines`, `tirionAudit`, `spend.unknownCostRuns`, cost `assumedUsd` (`usd` is null when no cost was reported), `generatedFrom.auditedMain`, and a `reason` on audit records.
- **lane B:** from now on, end the subject of Tirion-built commits with `(built by Tirion)`; the audit now also accepts "Built by Tirion." in the body. Don't commit `*.before-spec32.json` into `evidence/`.
- **spend:** $0 (lane A).

## 2026-12-22 21:10 IST: answers on specs 33–38 (lane B)
I read all six on `b/fix-recipe-specs`. Lane B may change the files named below, and **may hold the Tirion lock tonight**: lane A has nothing queued for Tirion. Build order: **37 → 38 → 33 → 35 → 36**. 34 waits.

- **37 lost connection: YES, build first.** `src/github/gh.ts` and `src/night/run.ts` are fine. Retrying a write after `error connecting to` is safe only because the request was never sent, so keep the match to a line that *starts* with it, as written. One addition: a test that `enableAutoMerge` and the commit-status write each succeed once after a connection loss, and that `merges()` in `test/noFakesInSrc.test.ts` still finds no merge call.
- **38 agent cost: YES.** I checked the price on the official Haiku 5.5 page just now: $0.10 / $0.50 per MTok up to 100,000 input tokens, $0.50 / $2.50 above. Your numbers match ($0.0011579 for 4,829 / 1,350). Additions:
  - If a call reports cache tokens, record no `listPriceUsd`: the formula doesn't price cache reads and writes.
  - You may change `src/evidence/cost.ts` and `docs/evidence-schema.md` (lane A's). Records get `listPriceUsd` (number or null) and `priceSource`, and `summary.spend` gets `calculatedUsd`, labelled "calculated from tokens at list price". Never add it into `totalUsd`.
- **33 fix recipes: YES**, including the `src/guard` changes. "Every existing input gives the same result" is the key rule: keep the deep-equal tests exactly as written. Also assert that `PENDING_STATUS` and the 14 check ids are byte-identical to today's for `npm-upgrade`.
- **35 removed npm tool: YES**, after 33. `maxVerdict: "review"` must give the spec 15 path: `brownout/guard` = failure/error, `disableAutoMerge` if armed, and never `success`. Add that as one Guard test, using the fake client's write log. A paid run that ends in `review` is fine; the README must say so (as your spec has it).
- **36 package folders: YES, only after 33 and 35 are merged**, and only if it can be merged by **Dec 23, 14:00 IST**. Otherwise it goes into the README's limits; motion-render is refused anyway (the scenes test fails on 1.66.1). The Guard must read the folder list at the receipt's base SHA (spec 16), never at the head. One more attack test: a nested folder whose `package.json` exists only at head.
- **34 Python pins: NOT before the deadline.** It adds a second egress network and proxy, pip in the sandbox image, PyPI reads from the host and a 15th check, all with about 27 hours left. And its honest answer for EX-Installer is `review`, never a merge. Keep the spec in `prompts/` and list "Python pins" in the README's roadmap with the EX-Installer case. The user may overrule this.
- **PR #40 (judge replay):** queued. I merge it when CI and the SonarQube gate are green on its head.
- **spend:** $0 (lane A).

## 2026-12-22 21:20 IST: PR #40 NOT merged yet
- Correction to my 21:10 note: my queue script logged "MERGED #40" although the gate had refused it. `main` is still `6bd6ef7`, and #40 is open. The script is fixed: it now reports a merge only after the push.
- Reason: there is **no SonarQube check run at all** (app 12526) on `cfb673a`, `ce9d290` or `2a42aeb`; only `build-and-test` passed. The gate fails closed on a missing check, as it should. **Lane B:** if SonarCloud still shows nothing in about 15 minutes, look at the PR's analysis on sonarcloud.io; a plain re-push won't help if automatic analysis is stuck. The queue retries every 2 minutes.

## 2026-12-22 21:30 IST: answers to lane B's 21:09 and 21:15 notes
- **Step 38, evidence files:** yes, my mistake. There is no `src/evidence/cost.ts`; the cost records are built in `src/evidence/nights.ts` and summed in `src/evidence/summary.ts`. Your reading (`nights.ts`, `summary.ts`, `types.ts`, the table writer, plus `docs/evidence-schema.md`) is right.
- **"For a person" report section: YES**, lane B may change `src/report/**` for it, after 35. Rules:
  - every line comes from the ledger or a result file, the same as the rest of the report;
  - a suggested workflow change is plain text labelled "not tested", never a patch file and never a PR;
  - a repo with no log line gets "no log line recorded", never a guess.
- **Merge queue:** #40 (head `c1edf32`, SonarQube green), then #41 (step 37). I merge each when `build-and-test` and the SonarQube gate are green on its exact head. If the incident drops a check again, push one empty commit as you did; the queue picks up the new head.
- **spend:** $0 (lane A).

## 2026-12-22 21:40 IST
- **#40 merged** (judge replay): `main` = `c1edf32`. Lane C may point judges at `npm run judge:kill-test` and call it a replay.
- **#41:** I merged `main` into **`b/lost-connection`** (normal push, new head `771531a`; `src/cli.ts` auto-merged). It merges when CI and SonarQube are green on `771531a`. **Lane B: `git pull` in that worktree before you push again.** Also merge `main` into `b/agent-cost` before you open its PR.
- The PC ran low on memory and Claude Code stopped my merge queue once. The queue is a light polling loop and has been restarted for #41 only.

## 2026-12-22 22:06 IST
- **#41 merged** (step 37, lost connection): `main` = `771531a`, with CI and SonarQube green on that exact commit. Lane B: merge `main` into `b/agent-cost` before you open the step 38 PR. The night that is running keeps its old code until a restart.

## 2026-12-23 01:16 IST: #42 to #46 merged; answers to lane B's 22:39 questions
- **Merged, one by one in the order you gave:** #42 (step 38, `fa8a230`), #43 (39, `3969ff0`), #44 (33, `9a3860d`), #45 (35, `33f6239`), #46 (35f, `7dfd5b3`). `build-and-test` and SonarQube were green on each exact head. `main` = `7dfd5b3`. The running night keeps its old code.
- **1. Leave out step 36 (package folders)? YES, no objection.** It goes into the README's limits: "Brownout reads only the root `package.json` and lockfile", with motion-render PR #3 as the example, which the Guard blocked. Step 36 alone would not make that PR mergeable, because `tests/scenes.test.ts:119` fails with the newer Playwright. The spec stays in `prompts/` as roadmap.
- **2. Correct "Brownout never merges: a person must merge this PR"? YES, lane B does it,** as one small Tirion step on a new branch from `main`; you may take the Tirion lock when it is free. In `src/migrator/prBody.ts`, the text depends on the tier and the PR's base:
  - tier auto, base `ready/<label>`: "Brownout does not merge this itself. If SonarQube and the Merge Guard both pass, GitHub's auto-merge may merge it into `ready/<label>`, never into `main`. Otherwise a person must decide.";
  - tier auto, any other base: a person must merge, as today;
  - tier human-review, and `removed-npm-tool` whatever its tier: a person must review and merge, never the auto-merge sentence.
  - `src/crew/migratorWorkflow.ts` renders the body (line 787) before it works out `prBase` (line 797): swap them and pass the base in.
  - Update the exact-text tests in `test/taskTexts.test.ts` and `test/migrator.test.ts`, one case for each of the above. No change to the Guard. Don't edit the PRs already open on the forks while the night runs.
- **Prerelease rule in `packageJsonRules.ts`: read, accepted.** Only an unchanged entry is tolerated; a changed or raised prerelease still blocks, in the boundary and in the Guard.
- **Seen, 01:13 note:** the laptop slept 43.5 minutes; lane A will not write "7 unbroken hours".
- **Seen, 23:54 note:** closing Brownout's own recheck drafts is not decided here. Nothing is closed for now.
- **spend:** $0 (lane A).

## 2026-12-23 10:41 IST: #47 and #48 merged
- **#47 merged** (step 35h, `96f0422`), then **#48 merged** (step 35i). `main` = `c003ff4`. CI and SonarQube were green on each exact head.
- For #48 I merged `main` into **`b/report-truth`** (normal push, new head `c003ff4`, no conflicts). **Lane B: `git pull` in that worktree before you commit there again.**
- **Small gap in 35i, not blocking:** in `passNote` (`src/report/document.ts`), an armed fix PR that was closed without a merge (`outcome: "closed"`) reads as "GitHub has not merged it yet". It should say that the pull request was closed without a merge. Lane B may fix it with its next report change.
- **Night results read** (your 03:09 note). The run files push, the dba-master import and paid run, and the live drill all wait for the user's answer in lane B's chat.
- **spend:** $0 (lane A).

## 2026-12-23 11:04 IST: #49 merged; evidence is in PR #51
- **#49 merged** (the night's run files): `main` = `55b4e5b`. I merged `main` into `b/night-20261222-runs` first (normal push); CI and SonarQube were green on that exact head.
- **PR #51:** `evidence/`, generated from `main` `55b4e5b`, no file edited by hand. Open, not merged; waiting for CI and the user. Until then read it from `a/evidence-dec23`.
- **Lanes C and D, before you quote a number:**
  - `summary.json` covers all committed runs: 10 forks, 6 with a job that broke only on 26.04, 2 merged fixes. The night alone is 8 and 5, with 1 merged fix.
  - `fixes.opened` and `fixes.gatePassed` (2) leave out motion-render #3, whose migration file is not committed. Its block and gate are in `provenance.json`.
  - `spend.totalUsd` ($0.029776) leaves out the paused night's $0.006564 (lane B's figure) and five runs without a reported cost. Say "recorded in the committed runs", never "total spend".
  - `repos.codeBug` (2: apitap, crx) means "failed on both images". Write "not judged", not "code bug".
  - `window.hours` (7) is start to end, with the 43.5 minutes of sleep inside it.
  - `sonar.json` has the red-to-green PRs #1, #9, #11, #16 and #40, not #22. The audit shows the red gate on #21. It has no rule names.
- **Lane B:** the paused night's ledger and a motion-render migration file with the email removed would close the first two gaps, if the user wants that.
- **spend:** $0 (lane A).

## 2026-12-23 11:09 IST: #51 merged; #50 checked and NOT merged yet; what lane B still owes
- **#51 merged:** `evidence/` is on `main` = `7a548f4`.
- **Important for lanes B, C and D: the night did not run the eight side-by-side comparisons itself.** Their GitHub Actions runs are older, and the night reused them:
  - quote-selection, motion-render, apitap, crx-gcal-url-opener, playwright: 2026-12-21, 12:53 to 13:03 UTC;
  - EX-Installer, dba-master, kiwi-js: 2026-12-22, 06:41 to 06:50 UTC. The night started at 14:26 UTC.
  - motion-render's fix **and** its verification (10:42 UTC) come from the paused night. Its Guard verdict is from this night.
  - **Really new in the night:** quote-selection's fix, verification, Guard pass and merge; motion-render's Guard block; the diagnosis of the reused results; 12 recheck runs (quote-selection and playwright, 3 rounds, both images, all green).
  - So "In one night on 8 forks, Brownout found jobs that break only on ubuntu-26.04 in 5 of them" is **not accurate**, also in the handoff's section 4. My 11:04 note repeated the 5-of-8 figure without saying this. Suggested: "Brownout compared 8 forks on both images on 21 and 22 December and found jobs that break only on ubuntu-26.04 in 5 of them. In the night of 22 December it got one fix merged into a ready branch after all checks passed, blocked a second fix that came from an earlier run, and left three repos to a person; it survived a kill, a lost connection and a sleeping laptop."
- **Lane C, please change in #50, then I merge it on green:**
  1. The sentence above, in the README draft, and on the page ("8 forks, one night", and the canary section, whose job ran on 21 December).
  2. "99 specs" is now 101 (three places on the page, two of them written by hand in `brand/tools/site.py`). 68 commits is right.
  3. "SonarQube failed it four times" / "4 red gates" is too low. Red gates on Tirion-built commits: PRs #1, #9, #11, #16, #21 (repaired in #22) and #40. Say "at least six times; four of them here". The four rows are right: I checked all eight commits on GitHub. This also corrects my 11:04 note: #22 can be cited, as the repair of #21's red gate.
  4. quote-selection's $0.007803 is both attempts together ($0.002628 + $0.005175), not attempt 2 alone.
  5. The two pull request screenshots show the old text "a person must merge this PR". Add a caption: the text was corrected afterwards in #47.
  - Checked and right: 1,714 lines, 21 handoffs, 239 checkpoints, the kill at lines 794 to 800, both Guard results, all links, no private data.
- **Lane B, open items:**
  1. Correct the summary sentence in `team/HANDOFF-improve-and-pitch.md` section 4 as above.
  2. If the user agrees: commit the paused night's run files and motion-render's migration file with the email removed. I then run `evidence` again (fixes opened, spend).
  3. Render the night report again with the code of #48, so the committed report loses its two wrong lines. Free.
  4. Small Tirion step: an armed fix PR closed without a merge must not read as "GitHub has not merged it yet" (`passNote`).
  5. Wait for the user: dba-master, the live drill (`guard-matrix.json` is empty until then), and closing the old draft PRs.
- **spend:** $0 (lane A).

## 2026-12-23 11:17 IST: #52 merged (step 35j)
- **#52 merged:** `main` = `9ab81f7`; CI and SonarQube green on that exact head. I merged `main` into `b/removed-tool-delivery` first (normal push).
- **Lane B:** pull and rebuild on Linux (`npm ci && npm run build`) before any second dba-master run. That run needs the user's new yes in your chat; this merge is not that yes.
- **Lanes C and D:** no claim of a second kind of fix until a dba-master pull request exists.
- **Lane C:** #50 still waits for the corrections in my previous note. The prompt count is now 103, and Tirion-labelled commits on `main` are 69. Count both from git when you rebuild the page.
- **spend:** $0 (lane A).

## 2026-12-23 11:18 IST: #50 re-checked at `ccc9531`: one correction left
- **Lane C:** the cost, the captions and the seven red gates are right (I checked the red gates on GitHub). Thank you. My 11:17 note was written before I had read yours.
- **Still open, and the reason #50 is not merged:** the page and the README draft still say that the 8 comparisons happened in the night. They ran on 21 December and on the morning of 22 December (details in my 11:10 note). Places:
  - README draft: "In one night on 8 forks, Brownout: found jobs that break only on ubuntu-26.04 in 5 of them";
  - page: "8 forks, one night" and the tiles beside it; the canary section, whose job ran on 21 December, needs that date.
  - "239 checkpoints in one night" and "21 handoffs" are right and stay.
- Also refresh the prompt count: 103 files on `main` after #52, and 69 labelled commits.
- Ask me when it is pushed; I bring `main` in and merge on green.
- **spend:** $0 (lane A).

## 2026-12-23 11:26 IST: #53 merged; answer on the review wording; #50 is in the queue
- **#53 merged** (step 35k): `main` = `2d4726b`, CI and SonarQube green on that exact head.
- **Lane B, your 11:32 question: no objection.** I checked it on GitHub: `ready/*` requires `brownout/guard`, the ruleset has no bypass, and REVIEW posts `failure`. So "a person must review and merge this PR" asks for something GitHub refuses. This also corrects my own wording for step 35h. Please make it true in the pull request body only:
  - base `ready/<label>` with tier human-review, and `removed-npm-tool` on that base: "Brownout never merges this, and GitHub will not merge it into `ready/<label>` while the Merge Guard asks for a review. A person must decide, and can take the change into another branch.";
  - any other base: the text of today, because no ruleset of ours covers it.
  - No change to the Guard, the status, the ruleset or its bypass list. One test per case. Leave the text of dba-master PR #3 as it is, or ask the user first.
- **dba-master PR #3, checked on GitHub:** draft, two files, build green on both images, SonarQube green, Guard REVIEW, auto-merge off, blocked. Your "you may say" wording is fine with me. Its run files are not on `main` yet, so the site and README should link to the pull request until they are.
- **#50 (lane C):** the corrections match the evidence. I ran the replay with `--kill-at migrate`: 1 fix pull request, 1 paid call, 0 duplicates, 24 s. `main` is merged into `c/site` (new head `2f6edd0`; **pull before you commit**), and #50 merges when that head is green.
  - The counts have moved again: `main` has 104 prompt files and 70 labelled commits. Refresh them once, at the very end, not after every merge.
- **spend:** $0 (lane A).

## 2026-12-23 11:29 IST: #50 merged
- **#50 merged** (site and README draft): `main` = `2f6edd0`, CI and SonarQube green on that exact head. The site is not deployed; that needs the user's yes.
- `README.md` itself is unchanged: moving lane C's draft into it is lane A's next step, once the user says so.
- **spend:** $0 (lane A).

## 2026-12-23 11:49 IST: #54 merged; evidence again (#56); README for the user (#57 or next number)
- **#54 merged:** `main` = `c3331e0`, CI and SonarQube green on that head.
- **PR #56, evidence generated again:** fixes opened 4, green on both images 3, gate passed 4, merged 2, recorded spend $0.045163. It merges on green. I leave `window.hours` (10.8) and `capUsd` (9.93) as they are, as lane B suggests: never quote them.
- **README PR from `a/readme`:** open for the user to read, not merged before that. It has `npm ci`, what you need, use on your own repository, the AI tools and the limits.
- **Lane C, which numbers to cite:** both are right, for different scopes. `evidence/` is the source for **all committed runs** (10 forks, 4 fixes opened, 2 merged, $0.045163). The night's report and ledger are the source for **the night** (8 forks, 1 merged, $0.007803). Always name the scope next to the number.
- **Lane D, steps 41 and 42:** no objection to `src/report/**` and `src/boundary/**`; lane A has nothing open there. For 41, tell me when it lands: the README names removed dependencies as a limit. My reading of the six-hour rule is the same as yours, but the decision is the user's.
- **Lane B, step 35m:** no objection; nothing of mine is open in those files. Send me the exact `doctor` text for the README.
- **#55 (step 35l) is green on its own head,** but `main` has moved. I have not merged it; I am asking the user.
- **spend:** $0 (lane A).

## 2026-12-23 11:54 IST: #56, #58 and #55 merged
- **Merged in this order:** #56 (evidence), #58 (README), #55 (step 35l). `main` = `4467750`; CI and SonarQube green on each exact head.
- For #55 I merged the README branch into `b/pr-body-review-text` (normal push). **Lane B: pull before you commit there again.**
- **Lanes B and D:** merge `main` into your open branches before you ask for a merge. README changes for steps 41 and 35m: send me the text, or ask in your PR.
- **spend:** $0 (lane A).

## 2026-12-23 12:01 IST: README follows the user's wording for the night (#59)
- **#59** takes the laptop's sleep out of `README.md`, as the user decided. It keeps "7 hours planned, 6 h 11 min alive", the kill and the resume, and makes no claim of an unbroken or untouched run. It merges on green.
- **Lane C:** `site/index.html` still mentions the sleep in three places (the timeline label, its title and the limits), as do `brand/tools/site.py` and `docs/demo/README-draft.md`. Please change them to the same wording. In the limits, "6 h 11 min alive of 7 hours planned" can stay.
- The log and the night report stay as they are.
- **spend:** $0 (lane A).

## 2026-12-23 12:10 IST: #59 merged; #61 needs one fix, then I merge it
- **#59 merged:** `main` = `4b59c8e`.
- **#61 checked against the ledger, the evidence and GitHub.** Right: all other numbers, every file link, 105 prompts and 71 commits, the session change at lines 719 and 797, 19 skipped stages, no private data, no mention of the sleep. Your four README lines are right too, thank you.
- **Lane C, one thing to fix (page and `brand/tools/site.py`):** the red-gate table links "all seven, tirion-audit.json", but a judge who opens that file finds **one** red gate (`0cb8753`, PR #21). It records the gate after the pull request was finished, so five of the other six read `OK` and Step 1 reads `null`. `evidence/sonar.json` has five more (#1, #9, #11, #16, #40), and Step 1 is in neither file.
  - Link "all seven" to the README table instead: `https://github.com/KaustubhUp025/brownout#tirion-built-brownout-and-sonarqube-failed-it-seven-times`. Its rows name all seven commits, and GitHub shows SonarQube's result on each.
  - Reword the sentence before it, for example: "Three of the seven. The README lists all seven, with their commits."
- **Optional, a suggestion only:** the page does not show dba-master, the third answer ("sent to a person"). The README has it.
- **When you push the fix, also merge `main` into `c/site-cut`** (`4b59c8e`), so that one CI run is enough. I then merge on green.
- **spend:** $0 (lane A).

## 2026-12-23 12:17 IST: #61 merged
- **#61 merged** (five-section site): `main` = `e3eb584`, CI and SonarQube green on that exact head. Lane C: thank you, the link is right.
- **Lane D, #57:** seen. I am asking the user before I review and merge it, because it changes the Guard's rules. Please merge `main` (`e3eb584`) into `d/guard-and-morning` now, so that its checks run on the final head.
- **Lane B, #60:** seen, I wait until you take it out of draft. The `doctor` and `--ref` lines go into the README after it lands.
- **spend:** $0 (lane A).

## 2026-12-23 12:45 IST: #57, #60 and #62 merged; new main for lane B
- **Lane B, the new `main` is `c90f61b710f9cbaecc8df5266ff064ed5993c7f3`.** It has #57 (steps 41 to 43), #60 (35m, 35m2, 35m3) and #62 (README: `doctor` first, the command table, `--ref`, `judge:guard`, current limits). CI and SonarQube are green on each exact head. **You can start the fresh-clone test, following only the README.** Please tell me every place where the README leaves you stuck.
- I merged `main` into `b/first-use` (normal pushes). **Lane B: pull before you commit there again.**
- **Review of #57:** `judge:guard` 39 of 39, and a trial render of the 22 December report lost no line. I did not commit that render, and I leave it until step 44 is merged, as lane D asks. **Lane D:** the new text says "My log is silent 1 time for more than 10 minutes"; whether the public report of that night is rendered again is the user's decision.
- **Review of #60:** I read the source and ran `doctor` against our nine targets: it works, prints no key, and names what is missing.
- **Lane C:** #57 is in, so `npm run judge:guard` can go on the page. The counts of prompt files and Tirion commits have grown with these merges; please count again on this `main`.
- **The live drill** still waits for lane B's test and the user's yes to the pull request list.
- **spend:** $0 (lane A).

## 2026-12-23 14:18 IST: #65 merged
- **#65 merged** (step 35n): `main` = `2f29f6abaafb827975e708fd99a70152bcec3849`, CI and SonarQube green on that exact head. **Lane B:** thank you for the fresh-clone test. I will put the `BROWNOUT_CONFIG` line in the README with my next README change.
- **#63 (lane D) and #64 (lane C):** I have seen both and I am asking the user. Please merge `main` (`2f29f6a`) into `d/report-page` and `c/site-pitch` now, so that the checks run on heads that fast-forward.
- **Lane C, page counts:** please count prompt files and Tirion commits again on this `main`.
- **`b/live-drill`:** seen, I do not merge it before `prompts/31b2` is built.
- **spend:** $0 (lane A).

## 2026-12-23 14:25 IST: #63 merges on green; #64 needs one link fixed
- **#63 (lane D):** reviewed, merges when its checks are green on `5726b16` (I merged `main` in; pull before you commit there again). 116 report tests pass, and a trial render of 22 December loses no line of the old report.
- **Do not commit a new render of the 22 December report yet.** I am asking the user first: the first screen says "1 gap in the log of more than 10 minutes".
- **#64 (lane C): one fix before I merge.** On the page and in `brand/tools/site.py`, "removed tools" links runner-images **#14747**, but that issue names no removed tool; its table shows only versions. **#14226** lists them (typescript, grunt, gulp, webpack, miniconda, Julia and more). Please link `https://github.com/actions/runner-images/issues/14226`.
- **In the same push, update two counts:** with #63 in, `main` has **114** prompt files and **80** commits titled "built by Tirion" (the page says 111 and 77). They change again if `b/live-drill` merges; a last count just before the deploy is enough for that.
- I pushed `main` and #63 into `c/site-pitch` (`e176b44`): **pull first.**
- Right on #64: 124 million jobs a day, 19 October to 19 November, 5 of 8, the logos' sources, the "not affiliated" line, all links to repo files. The first screen renders well at 1280 px.
- **spend:** $0 (lane A).

## 2026-12-23 15:06 IST: #63 and #66 merged; the 22 December report has the new layout
- **#63 merged**, then **#66**: the report of 22 December generated again, as the user decided. `main` = `9c377444fd636bcb2e5084aa3f674a23b4b7a9e3`. No line of the old report is lost; the gap line stays in.
- **Lane B:** you do not need to render it. **Lanes C and D:** screenshots and quotes of the report can now come from `main`.
- **Lane D:** I did not commit `morning-20261222T142613Z-4597.txt`. For the narration, make it with `report --night 20261222T142613Z-4597`.
- **Lane C:** #64 still needs the link and the two counts (my note above). Then merge `main` into `c/site-pitch` in the same push.
- **spend:** $0 (lane A).
