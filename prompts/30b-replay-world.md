# Step 30b: the replay's local world (`src/replay/world.ts`, `src/replay/remote.ts`)

Part of step 30. **You have about 9 minutes: write the first file within your first 8 requests, and read only what is
named here.** Everything about the outside is in this file; `src/github/gh.ts` need not be read in full.
Read: `data/replay/keep-a-changelog/recording.json`, `src/guard/arm.ts`, `src/github/ready.ts`,
`src/verifier/sonar.ts`, and `src/crew/laneRuns.ts` for the branch names. Write only the two files below.

**`remote.ts`**: git plumbing on a bare repository through `execFileSync("git", args, { cwd })`, always an argument
array. `createRemote(dir, dataDir)` makes `remote.git` with the files of `base/` as one commit on `main`, creates
`ready/ubuntu-26.04` on that commit, and returns the paths and SHA. The base commit differs from the recorded `baseSha`;
keep both and never print the local one as the real one. Also export `gitEnv(bare, repo)`: `GIT_ALLOW_PROTOCOL=file`, and
through `GIT_CONFIG_COUNT/KEY/VALUE` `url.<bare>.insteadOf = https://github.com/<repo>.git`, `core.autocrlf=false`,
`commit.gpgsign=false`, a user name and an email (`createRemote` in `test/nightChain.test.ts`, lines 63-96, is a model).

**`world.ts`**: `startWorld({ bare, recording, onRequest })` starts an `http` server on `127.0.0.1`, port 0, and returns
`{ url, counts, state, close }`. `counts`: `fixPullRequests`, `modelCalls`, `unknownEndpoints` (a list). `onRequest`
is called with `{ method, path, phase: "before" | "effect-done" }`, and may return a promise; the server waits for it
before it answers. State lives in this process, so it survives the child.

GitHub endpoints, all under `/repos/<repo>`; git data is always read from and written to the bare repository:
- `GET ""` -> `fork: true`, `default_branch: "main"`, `allow_auto_merge: true`; `GET /user` (no repo) -> a login
- `GET /contents/.github/workflows?ref=`, a listing with `type`, `name`, `path`; `GET /contents/<path>?ref=`, raw text
- `GET /commits/<ref>` -> `sha`; `GET /git/commits/<sha>` -> `sha`, `tree.sha`, `parents`, `message`
- `GET /git/refs/heads/<name>` (404 when missing), `POST /git/refs`
- `POST /git/blobs`, `POST /git/trees` (`base_tree`, `tree` items; `sha: null` deletes), `POST /git/commits`
- `GET /git/trees/<sha>?recursive=1` -> `tree` with `path`, `mode`, `type`, `sha`
- `GET /compare/<base>...<head>` -> `merge_base_commit.sha`, `files` with `filename`, `status`, `additions`, `deletions`
- `GET /pulls?state=open&head=<owner>:<branch>`, `POST /pulls`, `GET /pulls/<n>` with `node_id`, `state`, `draft`,
  `merged`, `merge_commit_sha`, `merged_at`, `closed_at`, `auto_merge`, `html_url`, `title`, `body`, and `head` and
  `base` with `ref`, `sha` and `head.repo.full_name`. The head SHA is always the branch's SHA in the bare repository
- `GET /actions/runs?head_sha=`, `GET /actions/runs/<id>`, `GET /actions/runs/<id>/jobs`, `GET /actions/jobs/<id>/logs`
- `GET /commits/<sha>/check-runs`, `GET /commits/<sha>/status`, `POST /statuses/<sha>`
- `GET` and `POST /issues/<n>/comments`, `PATCH /issues/comments/<id>`
- `GET /rulesets`, `GET /rulesets/<id>`: one ruleset as `src/github/ready.ts` expects a correct one
- `POST /graphql`: `markPullRequestReadyForReview`, `enablePullRequestAutoMerge`, `disablePullRequestAutoMerge`.
  Auto-merge is refused with an `errors` list when `expectedHeadOid` is not the head
Lists take `per_page` and `page`; `total_count` comes with `workflow_runs`, `jobs`, `check_runs` and `statuses`.

Workflow runs of a branch come from the recording: `canary.old`/`canary.new` for the control and canary branches,
`verify.old`/`verify.new` for the verify and re-check branches of the old and new image. One run per `workflowName`, all
completed. The `axe` job on the new image has its failed step and `failureLog.lines` as its log. The fix branch gets a
check run `SonarCloud Code Analysis` (app ID as `src/guard/arm.ts` or its import requires). The run and job URLs in the
answers are the recorded ones.

SonarQube, under `/api/`: what `src/verifier/sonar.ts` calls, with the recorded gate status, and the analysed revision
equal to the pull request's head SHA. Model: `POST /model` counts one paid call and answers `{ "ok": true }`.

When a pull request into `ready/<label>` is armed and both `SonarCloud Code Analysis` and the `brownout/guard` status are
successful on its head, land it: one squash commit on `ready/<label>` in the bare repository, then `merged: true`. Never
move `main`. Anything unknown: record it in `unknownEndpoints` and answer 501.

`src/` must not name test helpers: `test/noFakesInSrc.test.ts` also rejects `/merge`, `pr merge`, `Fake`, `fixtures` and
`fakes`; use other words. Do not loosen it. Give every `.sort()` a compare function (SonarQube S2871). Keep functions
small: a route table, not one long `if` chain (SonarQube S3776). Do not run vitest; you may run `npx tsc --noEmit`. No
commit or push.
