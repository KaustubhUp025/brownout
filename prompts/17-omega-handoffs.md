# Step 17: typed Omega handoffs, checkpoint ids, and a resume that finishes a pending Guard

The night runs five Omega `defineWorkflow` pipelines (scout, canary, diagnoser, migrator, verifier) and then the
Guard, but the ledger shows only each workflow's own steps (`omega` events with `superstep` and `nodeId`). Nothing
records how one pipeline hands its result to the next, or which Omega checkpoint that came from. Judges score Omega
on this. Second, since step 15 a `kill -9` during the Guard leaves `brownout/guard` at `pending` on GitHub; the
resumed night must finish it and say so. Files: `src/crew/omegaRunner.ts`, `src/store/checkpointStore.ts`, the five
workflows in `src/crew/` only where they must return their run key, `src/night/run.ts`, `src/night/stages.ts`,
`src/night/types.ts`, `src/guard/arm.ts`, `src/guard/run.ts`, and the tests named below.

1. **Checkpoint ids in the ledger.** In `createWorkflowRunner` (`src/crew/omegaRunner.ts`), for a
   `workflow.checkpointed` event also log `checkpointId` (`event.checkpoint.id`), `phase` and `workflowRunId` in the
   `omega` ledger entry; other events keep their current fields plus `workflowRunId`. Read the checkpoint fields
   defensively (`AgentWorkflowCheckpoint` in `@future-agi/omega-core/dist/workflow.d.ts`: `id`, `phase`,
   `superstep`); never log `checkpoint.state`.
2. **Where each stage's Omega run is.** `StageOutput` (`src/night/types.ts`) gets
   `omega?: { runKey: string; workflowRunId: string | null; checkpointId: string | null }`. Each stage in
   `src/night/stages.ts` that runs an Omega workflow fills it: `runKey` from the workflow's result (make each workflow
   function return the run key it used, as `runVerifierWorkflow` already does), and `workflowRunId` / `checkpointId`
   from the last checkpoint saved under that key (add `CheckpointStore.lastCheckpoint(runKey)` returning
   `{ workflowRunId, checkpointId } | null`). The Guard stage is not an Omega workflow; its `omega` stays undefined.
3. **Typed handoffs.** In the night's chain (`src/night/run.ts`), when a stage completes as usable and the next stage
   is about to start, append `omega.handoff` with:
   `{ from, to, nightId, cycle, runKey, workflowRunId, checkpointId, repo, sha, payloadKeys }`.
   - `from` and `to` are the stage names. `runKey`, `workflowRunId` and `checkpointId` come from the `from` stage's
     `omega` (null for the Guard).
   - `sha` is the commit the next stage works on: the base SHA, or the fix head once there is a fix.
   - `payloadKeys` are the sorted top-level keys of the `from` stage's result file (`.sort((a, b) => a.localeCompare(b))`);
     **never values**.
   - A reused stage (one whose result came from an earlier night) logs its handoff with `reused: true`.
   - A stage that is not usable logs no handoff; the existing `stage.completed` stays as it is.
4. **The resumed Guard.** When a night resumes and the journal shows a `guard` `stage.started` for this repo and fix
   SHA with no `stage.completed` or `stage.failed` after it, append `guard.resumed { repo, fixSha, startedAt }` before
   the Guard runs again. The Guard then runs normally: pending, decide, arm, success or failure. In `armIfPassed`
   (`src/guard/arm.ts`), when the PR already has `autoMerge` on (armed by the killed run with the same
   `expectedHeadOid`), do not call `enableAutoMerge` again; go straight to confirming it, and record
   `alreadyArmed: true` in the outcome and the `guard.armed` ledger entry.
5. **Report.** The morning report gets a short "Omega handoffs" section (add it if there is none) that lists the handoffs per repo as
   `scout → canary → diagnose → migrate → verify → guard`, each arrow with its checkpoint id (first 8 characters) or
   `reused`. Also print one line per `guard.resumed`. Keep the escaping in `src/report/render.ts` unchanged.

Tests:
- `test/omegaRunner*.test.ts` (new, or the nearest existing Omega test): a `workflow.checkpointed` event gives an
  `omega` ledger entry with `checkpointId`, `phase` and `workflowRunId`, and no `state`.
- `CheckpointStore.lastCheckpoint` returns the last saved id and null for an unknown key.
- A night test with the fake stages (follow the existing night tests and `test/fixtures/runNightChild.ts`): one
  `omega.handoff` per usable stage boundary in order, with `payloadKeys` sorted and with no values from the result
  files; a reused stage logs `reused: true`; an unusable stage logs no handoff.
- A kill test: the child is killed with SIGKILL after the Guard posted `pending`. The resumed night appends
  `guard.resumed`, posts a final `brownout/guard` (`success` on the fake's pass path), and calls `enableAutoMerge` at
  most once in total across both processes. No duplicate PR; no second migration.
- `armIfPassed` on an already-armed PR does not call `enableAutoMerge`, confirms, and reports `alreadyArmed: true`.
Do not loosen the no-merge safety tests in `test/noFakesInSrc.test.ts`. Don't use `.sort()` without a compare
function (SonarQube S2871); keep every function under SonarQube's cognitive complexity limit (15). Don't run vitest;
you may run `npx tsc --noEmit`. No commit or push.
