# Step 20: tests that test the feature, not the absence of a failure

A code review of the whole test suite (2026-12-22) found tests that pass whatever the product does. Some accept a
generic error in place of the rule they name, some exercise a test fake instead of `src/`, and some claim more in
their name than they assert. It also found missing scenarios on the paths judges will see: the Guard's fail-closed
paths, provenance red flags, and kills at awkward moments. Fix each item below. Remove what is listed for removal.
Each changed test must fail if the behaviour its name describes is removed from `src/`. Check that by reasoning
about the code (say which line would make it fail), not by running vitest. Product code changes only in item 10.

**Make tests prove the rule they name**
1. `test/adversarial/adversarial.test.ts` tests 1–4 (around line 97) and test 10 (around line 346): `checkBoundary`
   is called with no `fixSurface`, so every planted file already fails with "is not in the allowed fix surface"
   (`src/boundary/pathRules.ts`), and the tests accept that. Put the planted path in `fixSurface` so only the named
   rule can fire. Drop the `|| "allowed fix surface"` branch, and assert the specific violation text: denied
   configuration, non-regular file, secret pattern, tests intact. Test 10 must assert its violation text, not only
   `ok === false`. Do the same in `test/migrator.test.ts` around lines 687 and 722.
2. `test/migrator.test.ts` around line 960 (a kill during `run_tirion` re-runs Tirion on resume): assert the fake
   Tirion invocation count is 2, and that the pushed branch holds exactly one commit. Move the environment variable
   cleanup (`BROWNOUT_TARGET_REPO`, `BROWNOUT_BASE_SHA`, `BROWNOUT_TIRION_BIN`) into `finally`.
3. `test/canaryCrashResume.test.ts`: after seeding the second fake, snapshot `gh.writes` and the PR count, and make
   `createRef` and `createDraftPr` throw (as `test/verifier.test.ts` around line 167 does). Assert that the resume
   wrote no ref, PR or workflow dispatch. Remove the verdict assertions that repeat `test/canary.test.ts` (around
   lines 283–296).
4. `test/diagnoser.test.ts` around line 419 (kill and resume): count the effects of the completed steps
   (`load_canary_result`, `match_signatures`) before and after the resume, and assert that each completed step ran once.
5. `test/realRepo.test.ts` around line 416 ("push succeeds but getRef returns a different SHA"): assert that the
   failed entry's error contains "does not match local HEAD", and that the branch really reached the bare remote.

**Remove**
6. `test/migrator.test.ts` around lines 728 and 1215: the two "no secret leak" tests exercise
   `test/fakes/LocalProcessSandboxRunner.ts`, not `src/sandbox`, and the one at 1215 cannot fail. Remove both. The
   real Docker runner's environment handling stays covered by adversarial test 13 and `test/dockerRunAttempt.test.ts`;
   check that those two assert that the secret value is absent from the arguments and the environment, and add that
   assertion if one is missing.

**Add the missing scenarios**
7. `test/armGuard.test.ts`, the Guard failing closed:
   - arming is confirmed, then posting `brownout/guard success` throws: the writes are
     `[pending, READIED, ARMED, error, DISARMED]`, `autoMerge` ends false, and `runGuard` rejects with the original
     error;
   - the same, but posting `error` throws too: the disarm still happens;
   - the PR's head moves, or the PR is closed, after the evidence is read but before arming (use a hook in the fake):
     `error` PASS_NOT_ARMED plus `brownout/verdict`, and no `ARMED`.
8. `test/fakes/FakeGitHubClient.ts`: model GitHub's real refusal. `enableAutoMerge` throws
   `Pull request is in clean status` when the latest `brownout/guard` status on the head SHA is `success` and every
   other required check is green. Add a test proving that a Guard posting success *before* arming would be refused.
   This is the bug of 2026-12-22, kept from coming back.
9. `test/provenance.test.ts`: an `it.each` over the red flags. A merge into the default branch gives
   `mergeIntoReady: false`. A merge without `brownout/guard` success gives `guardGreen: false`. A merge whose receipt
   has `expectedHeadOid: null` gives `headMatches: false`. A merge where `listCheckRuns` or `resolveRef` throws gives
   `outcome: "unknown"`.
10. **Kill right after success** (product fix plus tests). If a night is killed after the Guard posted `success` and
    GitHub merges before the resume, the resumed Guard today posts pending and then failure or `PASS_NOT_ARMED` on an
    already-merged commit. Fix it in `src/guard/run.ts`: before posting pending, read the PR, and if it is merged,
    post nothing. Instead append `guard.already_merged { repo, prNumber, fixSha, mergeCommit }`, write the Guard
    record with `alreadyMerged: true` and `armed` left as it is (this run did not arm; a merge it did not see is not
    claimed as its own), and make the night's provenance watch (`watchArmed` in `src/night/run.ts`) also watch records with `alreadyMerged: true`, so the merge and its checks are recorded. Return without arming.
    A closed, unmerged PR also posts nothing: append `guard.pr_closed` and return a `block` record. Tests: add a `guard-success` hang step
    in `test/fakes/guardedNight.ts`, merge the PR in the fake before the resume, and assert: no new status after
    `success`, `guard.already_merged` appended, and `guard.provenance` merged in the next cycle.
11. `test/night.test.ts` around line 117 (kill during migrate): split it in two. A kill during the agent
    (`tirion.started` only) expects `migrate.not_repeated`. A kill after the agent finished and the PR opened
    (`agentFinished` true, as `src/night/stages.ts` would say) expects verify and guard to run once on the existing
    PR, with no second migration and no second PR.

**Efficiency.** Don't add new child-process (SIGKILL) tests beyond items 10 and 11. Reuse `test/fakes/guardedNight.ts`
and the existing fixtures. Where a test file repeats setup more than three times, move it into a local helper.

Do not loosen the no-merge safety tests in `test/noFakesInSrc.test.ts`. Don't use `.sort()` without a compare function
(SonarQube S2871); keep every function under SonarQube's cognitive complexity limit (15). Don't run vitest; you may
run `npx tsc --noEmit`. No commit or push.
