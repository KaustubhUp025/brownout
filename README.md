# Brownout CI

![Brownout CI: two keys before any fix lands](brand/social-preview.png)

**Video (2 min 39 s):** [https://youtu.be/M1RshKbJLJ0](https://youtu.be/M1RshKbJLJ0)  
**Page:** [storage.googleapis.com/brownout-ci-site](https://storage.googleapis.com/brownout-ci-site/index.html)

**Your code didn't change. The runner did.** `ubuntu-latest` moved from 24.04 to 26.04 between October and November 2026, and repositories that pass on 24.04 can now fail with no change to their code.

Brownout CI is an open-source crew that runs overnight:
- It runs a repository's unchanged code on both runner images.
- It names what broke, and has Tirion write a forward fix.
- It lets a fix through only when two keys both pass: the SonarQube Cloud quality gate and Brownout's own 14-check Merge Guard.
- Even then, GitHub merges the fix into a `ready/<label>` branch. `main` is merged by people.

The crew runs on **Omega** (`@future-agi/omega-core`) by Future AGI. **Tirion** and **SonarQube Cloud** are by SonarSource.

**Try it:** [pull the plug yourself](#pull-the-plug) in about a minute, with no keys.

## Results: three answers to a fix

| Answer | Fork | What happened |
|---|---|---|
| **Merged** | quote-selection | Playwright `^1.60.0` to `^1.66.1`. SonarQube and all 14 Guard checks passed, and GitHub merged it into `ready/ubuntu-26.04` in the night of 22 December. $0.007803 for both attempts ([PR #3](https://github.com/KaustubhUp025/quote-selection/pull/3), [Guard file](runs/2026-12-22/guard-KaustubhUp025-quote-selection-1ea6944.json)) |
| **Merged** | keep-a-changelog | The same kind of fix, made on 21 December and merged on the morning of 22 December, before the night ([PR #8](https://github.com/KaustubhUp025/keep-a-changelog/pull/8), [Guard file](runs/2026-12-22/guard-KaustubhUp025-keep-a-changelog-9b75440.json)) |
| **Blocked** | motion-render | SonarQube passed it; the Guard blocked it on 3 of 14 checks. A second `package.json` still pins the old Playwright, and one test fails on both images. The fix came from an earlier, paused run; the Guard's answer is from the night ([PR #3](https://github.com/KaustubhUp025/motion-render/pull/3), [Guard file](runs/2026-12-22/guard-KaustubhUp025-motion-render-d64433b.json)) |
| **Sent to a person** | dba-master | The new image no longer has `tsc`, so Tirion declared `typescript` 7.0.2. Green on both images and in SonarQube, but a new dependency always waits for a person's decision, so GitHub cannot merge it ([PR #3](https://github.com/KaustubhUp025/dba-master/pull/3), [Guard file](runs/2026-12-23/guard-KaustubhUp025-dba-master-93333ff.json)) |

**dba-master is a replay of a past breakage, run on 23 December, not in the night.** We set the fork's default branch to the commit before its owner's own fix. The owner chose TypeScript `~5.9`. The first paid attempt made the right change, but a Brownout bug threw it away; Tirion repaired the bug ([PR #52](https://github.com/KaustubhUp025/brownout/pull/52)) and the second attempt went through. $0.008823 for both.

All numbers, with their sources: [`evidence/tables.md`](evidence/tables.md). It covers every committed run, so its totals are larger than the night's. Its `spend.capUsd` adds the budgets of two nights over the same credit; it is not money spent.

## The night of 22 December 2026

Brownout compared 8 forks on both images on 21 and 22 December and found jobs that break only on ubuntu-26.04 in 5 of them. In the night of 22 December it got one fix merged into a ready branch after all checks passed, blocked a second fix that came from an earlier run, and left three repos to a person. It survived a kill and a lost connection.

| Fork | In the night |
|---|---|
| quote-selection | Fixed on the second attempt and merged into `ready/ubuntu-26.04` |
| motion-render | Fix blocked by the Guard |
| EX-Installer, dba-master, kiwi-js | Left to a person. dba-master and kiwi-js start from the commit before their owners' own fixes |
| apitap, crx-gcal-url-opener | One job in each fails on both images, so it was not judged. These are not called healthy |
| playwright | Passes on both images |

- **What was new in the night:** quote-selection's fix, verification, Guard pass and merge; motion-render's Guard block; and 12 recheck runs, all green. The side-by-side runs are older: 21 December (12:53 to 13:03 UTC) and 22 December (06:41 to 06:50 UTC). The night started at 14:26 UTC and reused them.
- **Time:** 7 hours planned, 6 h 11 min alive, with one deliberate `kill -9` and one resume.
- **Cycles:** 12. One had work, 10 were unchanged, and one failed on a lost connection; the next cycle picked the work up again.
- **Spend:** $0.007803 recorded, for Tirion's two attempts. One diagnoser model call (ledger line 874) has no recorded cost.
- **Sources:** the [night report](runs/2026-12-22/report-20261222T142613Z-4597.md), the [night ledger](runs/2026-12-22/night-20261222T142613Z-4597.jsonl) (1,714 lines: 21 Omega handoffs, 239 checkpoints) and the run files in [`runs/2026-12-22/`](runs/2026-12-22).

## How it works

```
Omega crew:  scout -> canary -> diagnoser -> migrator (Tirion) -> verifier -> Merge Guard
                                                                    |              |
                                                     key one: SonarQube gate   key two: 14 checks
                                                                    \______________/
                                                         both pass -> GitHub merges into ready/<label>
```

1. **Scout** ranks the jobs most likely to break.
2. **Canary** runs the unchanged commit on 24.04 and 26.04 side by side.
3. **Diagnoser** matches the failing log to a known signature and finds the fix surface. For quote-selection it found `ERROR: Playwright does not support chromium on ubuntu26.04-x64`.
4. **Migrator** runs Tirion headless in a Docker sandbox to write the smallest forward fix.
5. **Verifier** runs the fix on both images and reads the SonarQube gate.
6. **Merge Guard** checks what a code gate cannot:
   - the regressed job is green on both images;
   - no `.github/` edits;
   - tests intact;
   - lockfile audit;
   - diff size.

   It decides pass, review or block, and Brownout can only arm auto-merge.

Every stage is an Omega workflow that checkpoints each step, so a killed night resumes instead of starting over.

## Tirion built Brownout, and SonarQube failed it seven times

Brownout's code was written by Tirion from the specs in [`prompts/`](prompts/). Commits it built end with "(built by Tirion)". When the SonarQube gate failed, a later spec sent the findings back to Tirion until the gate passed:

| Tirion built | SonarQube Cloud | Repaired in |
|---|---|---|
| Step 1 `6667dff` | failed: reliability C, 5.5% duplication; still red at Steps 1b and 2 | Step 3 `28e0976` (pushed to `main`, before pull requests) |
| Step 5 `62830cf` | failed: 4.5% duplication; still red through Step 5f | Step 5g `fefc16e` ([PR #1](https://github.com/KaustubhUp025/brownout/pull/1)) |
| Step 6b `0d2c5b3` | failed: reliability D, S2871 | Step 6c `abb4cd8` ([PR #9](https://github.com/KaustubhUp025/brownout/pull/9)) |
| Step 8b `340c553` | failed: reliability C, S6324 | Step 8c `003473d` ([PR #11](https://github.com/KaustubhUp025/brownout/pull/11)) |
| Step 11 `63274dd` | failed: reliability D, S2871; still red at Step 11a | Step 11b `ac7ee17` ([PR #16](https://github.com/KaustubhUp025/brownout/pull/16)) |
| Step 14 `0cb8753` ([PR #21](https://github.com/KaustubhUp025/brownout/pull/21)) | failed: reliability D, S2871 | Step 14d `4f289ee` ([PR #22](https://github.com/KaustubhUp025/brownout/pull/22)) |
| Step 30 `b397bd5` | failed: security B | Step 30e `ce9d290` ([PR #40](https://github.com/KaustubhUp025/brownout/pull/40)) |

The quality gate on `main` passes today.

## Pull the plug

During the night, Brownout was killed with `kill -9` in the middle of a canary at 15:11:14 UTC:
- A new process resumed from Omega's last checkpoint 3.2 seconds later: the heartbeat session changes from `cf61b387` to `a1596d3c` ([ledger lines 719 and 794 to 799](runs/2026-12-22/night-20261222T142613Z-4597.jsonl)).
- 19 finished stages were not run or paid again ([`evidence/kill-test.json`](evidence/kill-test.json)).
- The duplicate case is shown by the replay below: killed right after it opens a fix PR, Brownout resumes with 1 pull request and 1 paid call.

You can replay a kill and a resume yourself. It needs Node.js and git, no keys and no forks, and costs nothing. On a fresh clone it took under a minute:

```bash
git clone https://github.com/KaustubhUp025/brownout
cd brownout && npm ci
npm run judge:kill-test
```

This is a replay. The real kill is in the night ledger above.

## Limits

- **Two kinds of fix so far.** Both merged fixes are Playwright upgrades; the third fix that passed its tests, a missing build tool, waits for a person. Other breakage was diagnosed and left to a person.
- **Only the root `package.json` and lockfile are read.** motion-render's second `package.json` is one of the two reasons its fix was blocked.
- **Two forks start before their owners' own fixes:** dba-master and kiwi-js, so that there is a real regression to find.
- **Jobs that fail on both images are not judged.**
- **Only `package.json` and lockfile changes can pass the Guard.** It blocks a removed dependency and any edited test file; a changed snapshot asks for a person's review.
- **The repair after a red SonarQube gate (`remediate`) is built and tested, but no real fix has needed it yet.**
- **Cost totals cover only what was recorded.** Five runs reported no cost.
- **The live drill ran on one fork.** On 23 December nine attacks were opened as real pull requests on quote-selection. The Guard blocked all nine, none was merged, and all are closed ([`runs/2026-12-23/drill-KaustubhUp025-quote-selection-1ea6944.json`](runs/2026-12-23/drill-KaustubhUp025-quote-selection-1ea6944.json)). On four of them the jobs failed too.

## Usage

### What you need

- Node.js 22.18 or newer, and git. That is enough for the tests and the kill replay.
- For real repositories, also the [GitHub CLI](https://cli.github.com/), signed in with `gh auth login`.
- For a paid fix and the full night, also Docker, a model key in `BROWNOUT_ANTHROPIC_KEY`, and a SonarQube Cloud token in `SONAR_TOKEN`.

### Install and test

```bash
git clone https://github.com/KaustubhUp025/brownout
cd brownout
npm ci
npm run build
npm test
```

Then run `node dist/cli.js doctor`. It lists what is missing and how to repair it, and changes nothing.

`npm run judge:guard` runs the Merge Guard's attack table: 39 cases, no keys.

### Use it on your own repository

1. **Fork the repository.** Brownout pushes branches and opens draft pull requests, and `ready-setup` refuses anything that is not a fork.
2. **Replace the list in `brownout.config.json`.** It holds our forks. Brownout refuses any repository that is not in it.

   ```json
   { "targets": [{ "repo": "you/your-fork", "baseRef": "main" }] }
   ```

   `baseRef` is the branch to test. Without it, Brownout uses the default branch on GitHub. `node dist/cli.js doctor --repo you/your-fork` checks the entry.

3. **Compare the two images.** No model key is needed:

   ```bash
   node dist/cli.js canary --repo you/your-fork --to ubuntu-26.04
   ```

4. **Name the cause:** `node dist/cli.js diagnose --canary <the result file>`.

For fixes, import the fork into SonarQube Cloud, give its GitHub App access to the fork, and run `ready-setup` once. Then use `migrate`, `verify` and `guard`, or let `night` run them all. `migrate`, and `night` with a budget, spend money on your model key; `night --max-usd 0` skips the paid stages.

### Commands

Build first, then run `node dist/cli.js <command>`. Run `node dist/cli.js help` for all options.

| Command | What it does |
|---|---|
| `doctor [--repo <owner/name>]` | Checks Node, `gh`, your targets, Docker and the keys, and says which commands work now; read-only, and it never prints a key |
| `scout --repo <owner/name>` | Ranks workflow jobs by how likely the new image is to break them |
| `canary --repo <owner/name> --to ubuntu-26.04` | Runs the unchanged code on both images and compares the jobs |
| `diagnose --canary <file>` | Names the cause of each regression, with log lines as evidence |
| `migrate --diagnosis <file>` | Has Tirion write a fix in a Docker sandbox and opens a draft pull request |
| `pin --canary <file> [--image <label>]` | Opens a pin-only draft pull request and writes a migration file for it, so the Guard can judge a pin; no agent, no Docker |
| `ready-setup --repo <owner/name> --to <label> [--require <context>]...` | On a fork: creates `ready/<label>`, allows auto-merge and keeps the `brownout-ready` ruleset (needs `brownout/guard` and `SonarCloud Code Analysis`); safe to run again |
| `verify --migration <file>` | Runs the fix on both images and reads the SonarQube gate |
| `remediate --verification <file> --migration <file>` | After a red SonarQube gate, has Tirion fix the listed issues once, as one new commit on the fix branch; needs Docker and `BROWNOUT_ANTHROPIC_KEY`; run `verify` again afterwards |
| `guard --verification <file> --migration <file> --canary <file>` | Decides pass, review or block by fixed rules; it never merges |
| `night [--hours 7] [--max-usd 1.00] [--recheck-hours 3]` | Runs all stages until a deadline and continues after a crash; every `--recheck-hours` it runs the canary again on merged `ready/` branches and on healthy targets; a night with a budget may pay for the fix that declares the `typescript` an old image provided, which then always stops for a person's review |
| `report --night <id>` | Writes the Markdown and HTML report of a night |
| `resume --run <runId>` | Resumes one interrupted workflow |
| `evidence --runs runs --out evidence` | Writes the evidence files and tables from the run files |
| `drill --repo <owner/name> --to <label> --canary <file> --migration <file> --verification <file> [--yes]` | A drill: opens deliberate bad changes as draft pull requests on a fork and checks that the Guard blocks each one, while `main` and `ready/<label>` stay unchanged; without `--yes` it is a dry run that only prints what it would open |
| `replay [--kill-at <stage>]` | Replays a kill and a resume on recorded data, with local servers; no keys |

GitHub merges a fix into `ready/<label>` only after both `brownout/guard` and SonarQube pass; Brownout can only arm, and `main` is merged by people.

`scout`, `canary`, `migrate`, `pin`, `ready-setup` and `verify` accept `--ref <branch>`, for a branch that is not in the config.

Targets are listed in `brownout.config.json`; set `BROWNOUT_CONFIG=<file>` to use another target list. Every command that works on a repository needs a signed-in `gh`. In addition:

- `migrate` needs Docker and `BROWNOUT_ANTHROPIC_KEY`.
- `verify` needs `SONAR_TOKEN`.
- `night` needs all three, unless it runs with `--max-usd 0`, which skips the paid stages.

## AI tools used

| Tool | Used for |
|---|---|
| Tirion | Writing Brownout's code and tests, and writing the fixes inside the crew |
| Claude Sonnet 5.5 and Claude Haiku 5.5 | The models behind Tirion: Sonnet to build Brownout, Haiku inside the crew |
| Claude Code | Specs, checking Tirion's work, running and merging, documents, the web page, the brand and the video |
| Gemini | Outside reviews of the plan, the results, the page and the video |
| ElevenLabs | The narration voice and the music of the video |
| HyperFrames | Rendering the video from HTML |

## Brand

The mark, colours and state language are in [`brand/`](brand/BRAND.md). Omega and Future AGI belong to Future AGI, Inc. Tirion, SonarQube and SonarSource belong to SonarSource SA. Brownout CI is an independent entry for WeMakeDevs Night Shift and is not their product.

## Licence

Apache-2.0.
