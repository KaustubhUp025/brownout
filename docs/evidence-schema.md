# Evidence schema (`brownout evidence` → `evidence/`)

Version 1, 2026-12-22. Owner: lane A. Lane C's site and video read these files; lane B's replay and drill
outputs write in the same shapes. Change this file only through a PR; a breaking change bumps `schemaVersion`.

## Rules for every file

- Every number shown to judges comes from one of these files, and every record points to where it came from.
  Nothing is typed in by hand.
- `kind` is `"real"` for anything that happened against real GitHub, SonarQube or model APIs, and `"drill"` for a
  labelled drill (the attack PRs of spec 31 included: they are real PRs, but staged on purpose). The judge replay
  (spec 30) writes `"replay"` and never into `evidence/`, only into its own output folder.
- Times are ISO 8601 UTC strings (`2026-12-22T18:30:00.000Z`). Money is US dollars as a number (`0.0079`).
  SHAs are 40 hex characters; repos are `owner/name`.
- Files are UTF-8 JSON, pretty-printed with 2 spaces, and sorted deterministically (by time, then repo) so that a
  re-run on the same `runs/` gives the same bytes.
- Fields not known yet are `null`, never left out, so the site can show "not yet" instead of breaking.

### The envelope

Every file has this shape:

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-23T04:00:00.000Z",
  "generatedFrom": { "runsDir": "runs", "commit": "<brownout commit sha>" },
  "records": []
}
```

`summary.json` is the one exception: it has `summary` (one object) in place of `records`.

`tirion-audit.json` adds `generatedFrom.auditedMain`: the head SHA of the repo's default branch on GitHub, which
`git log --no-merges --date-order` walked, so every commit reachable from it is audited once, not only its first-parent line
(local `main` is never used). It is `null` when the audit did not run (`--offline`) or
failed. When that SHA is not in the local repository the audit fails with
`failed: main <sha7> is not in the local repository; run git fetch`, and `records` is empty.

### `source`

```json
{ "file": "runs/2026-12-22/ledger.jsonl", "line": 412, "runId": "night-1797..." }
```

`file` is relative to the repo root and always exists in the public repo. `line` (1-based) and `runId` are given when
the fact comes from a ledger line; `null` otherwise. A record built from several lines uses `sources: [...]`.

## The files

### `summary.json`

```json
{
  "kind": "real",
  "window": { "start": "…", "end": "…", "hours": 6.4 },
  "repos": { "total": 7, "environmentRegression": 3, "codeBug": 1, "healthy": 1, "quarantined": 1, "needsHuman": 0, "incomplete": 1 },
  "fixes": { "opened": 3, "greenOnBothImages": 3, "gatePassed": 3, "guardPassed": 2, "armed": 2, "mergedIntoReady": 2 },
  "guardBlocks": { "real": 1, "drill": 9 },
  "killTest": { "kills": 1, "duplicatePrs": 0, "doubleSpendUsd": 0 },
  "spend": { "totalUsd": 1.23, "capUsd": 4.97, "unknownCostRuns": 0, "calculatedUsd": null },
  "unreadableLines": 0,
  "tirionAudit": "online",
  "sources": []
}
```

`spend.calculatedUsd` is the sum of `listPriceUsd` over the runs without a reported cost ("calculated from tokens at list
price"), `null` when there is none. It is never added to `totalUsd`.

Drill counts never add into real counts; `guardBlocks` keeps them apart.

### `matrix.json`: one record per repo and job

| Field | Type | Notes |
|---|---|---|
| `kind` | `"real"` | |
| `repo`, `job` | string | the job name as GitHub shows it |
| `baseSha` | sha | the unchanged `main` that was tested |
| `from`, `to` | string | `ubuntu-24.04`, `ubuntu-26.04` |
| `fromResult`, `toResult` | `"success" \| "failure" \| "cancelled" \| "incomplete"` | |
| `cause` | string \| null | from the diagnosis, one line |
| `regressionClass` | `"environment" \| "code" \| "healthy" \| "incomplete"` | |
| `runUrls` | `{ from, to }` | GitHub Actions run URLs |
| `source` | source | the canary file |

### `timeline.json`: Omega events

| Field | Type | Notes |
|---|---|---|
| `kind` | `"real" \| "drill"` | |
| `at` | time | |
| `workflow` | string | one of the five `defineWorkflow` pipelines |
| `stage` | string | `nodeId` |
| `event` | string | for example `superstep.started`, `step.completed`, `handoff`, `resumed` |
| `checkpointId` | string \| null | from spec 17 |
| `repo`, `sha` | string \| null | |
| `handoff` | `{ from, to, payloadKeys: string[] }` \| null | spec 17's `omega.handoff` |
| `source` | source | ledger line |

### `provenance.json`: one record per fix that reached a verdict

| Field | Type | Notes |
|---|---|---|
| `kind` | `"real" \| "drill"` | |
| `repo`, `pr`, `prUrl` | string, number, string | |
| `base` | string | `ready/<label>` |
| `fixSha`, `expectedHeadOid` | sha | equal when the Guard armed |
| `guardStates` | `[{ state, at }]` | `brownout/guard`: pending → success, or → failure/error (spec 15) |
| `verdict` | `"pass" \| "review" \| "block"` | the Guard's |
| `notArmedReason` | string \| null | the PASS_NOT_ARMED reason |
| `armedAt`, `disarmedAt` | time \| null | |
| `mergeCommit`, `mergedAt` | sha \| null, time \| null | from GitHub, not from Brownout |
| `checksAtMerge` | `[{ name, conclusion, appId }]` | SonarQube's has `appId: 12526`; `brownout/guard` is a commit status, `appId: null` |
| `sonar` | `{ analysisId, gate, url }` \| null | the two-key receipt of spec 16 |
| `diffSha256` | string \| null | spec 16 |
| `forkMainUnchanged` | boolean | the fork's `main` before and after |
| `sources` | source[] | |

### `guard-matrix.json`: attacks against the Guard (lane B, spec 31)

| Field | Type | Notes |
|---|---|---|
| `kind` | `"drill"` | always |
| `attack` | string | the attack id from `test/adversarial/MaliciousFakeAgent.ts` |
| `description` | string | one line |
| `pr`, `prUrl` | number, string | the `[DRILL]` PR |
| `blockedBy` | string[] | Guard check ids, plus `sonar-gate` and `ruleset` when those blocked it |
| `guardState` | `"failure" \| "error" \| "pending"` | final `brownout/guard` |
| `githubAllowedMerge` | boolean | must be `false` |
| `source` | source | |

### `sonar.json`: red → green cases

| Field | Type | Notes |
|---|---|---|
| `kind` | `"real"` | never forced red |
| `where` | `"brownout" \| "target"` | this repo's own PRs, or a fork's fix PR |
| `repo`, `pr` | string, number | |
| `rules` | string[] | for example `typescript:S2871` |
| `before`, `after` | `{ gate, issues, analysisId, sha }` | |
| `fixedBy` | `"tirion" \| "remediate"` | |
| `source` | source | |

### `kill-test.json`

| Field | Type | Notes |
|---|---|---|
| `kind` | `"real" \| "drill"` | the live night kill is `real` |
| `killedAt`, `resumedAt` | time | |
| `stage` | string | the stage running at the kill |
| `signal` | string | `SIGKILL` |
| `ledgerLines` | `{ beforeKill, afterResume }` | |
| `duplicatePrs` | number | must be 0 |
| `doubleSpendUsd` | number | must be 0 |
| `stagesSkippedOnResume` | string[] | finished stages that were not run again |
| `sources` | source[] | |

### `tirion-audit.json`: how Brownout itself was built

| Field | Type | Notes |
|---|---|---|
| `kind` | `"real"` | |
| `spec` | string | `prompts/15-arm-pending.md` |
| `tirionCommit` | sha | |
| `pr` | number \| null | this repo's PR |
| `gate` | `"OK" \| "ERROR" \| null` | SonarQube on that commit |
| `failingRules` | string[] | |
| `fixCommit` | sha \| null | the commit that made the gate green |
| `reason` | string \| null | why a GitHub read failed (then `pr` and `gate` are `null`); `null` when every read worked |
| `source` | `{ file: "git log", commit }` | |

### `cost.json`

| Field | Type | Notes |
|---|---|---|
| `kind` | `"real"` | |
| `runId`, `command` | string | `migrate`, `remediate`, `night` |
| `model` | string | |
| `usd` | number \| null | the reported cost only; `null` when the run reported none |
| `assumedUsd` | number \| null | what the budget counted for a run with no reported cost; never added to `usd` |
| `listPriceUsd` | number \| null | calculated from tokens at list price, not billed: for a run of Brownout's own model call with no reported cost, whole token counts and a known price; never added to `usd`; `null` otherwise |
| `priceSource` | string \| null | the URL and the date the list price was read; `null` when `listPriceUsd` is `null` |
| `capUsd` | number \| null | the run's `--max-usd` |
| `at` | time | |
| `source` | source | |

## Markdown tables

`brownout evidence` also writes `evidence/tables.md`: the summary lines, the matrix, provenance and cost as Markdown
tables for the README. Each cell that holds a number links to its source file.
