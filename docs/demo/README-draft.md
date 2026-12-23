<!-- Draft by lane C for lane A to merge into README.md. Every number links to its source. -->
# Brownout CI

![Brownout CI: two keys before any fix lands](brand/social-preview.png)

**Your code didn't change. The runner did.** `ubuntu-latest` moved from 24.04 to 26.04 between October and November 2026, and repositories that pass on 24.04 can now fail with no change to their code.

Brownout CI is an open-source crew that runs overnight:
- It reruns a repository's unchanged `main` on both runner images.
- It names what broke, and has Tirion write a forward fix.
- It lets the fix through only when two keys both pass: the SonarQube Cloud quality gate and Brownout's own 14-check Merge Guard.
- Even then, GitHub merges the fix into a `ready/<label>` branch. `main` is merged by people.

The crew runs on **Omega** (`@future-agi/omega-core`) by Future AGI. **Tirion** and **SonarQube Cloud** are by SonarSource.

## Real results: 21 and 22 December 2026

Brownout compared 8 forks on both images on 21 and 22 December and found jobs that break only on ubuntu-26.04 in 5 of them. In the night of 22 December it:
- got one fix merged into a ready branch after all checks passed;
- blocked a second fix that came from an earlier run;
- left three repos to a person.

It survived a kill, a lost connection and a sleeping laptop.

The side-by-side GitHub Actions runs are from 21 December (12:53 to 13:03 UTC) and 22 December (06:41 to 06:50 UTC). The night started at 14:26 UTC and reused them. New in the night: quote-selection's fix, verification, Guard pass and merge; motion-render's Guard block; and 12 recheck runs, all green.

| Fork | Result |
|---|---|
| quote-selection | Tirion fixed it on the second attempt (Playwright `^1.60.0` to `^1.66.1`; $0.007803 for both attempts). SonarQube and all 14 Guard checks passed, and GitHub merged it into `ready/ubuntu-26.04` ([PR #3](https://github.com/KaustubhUp025/quote-selection/pull/3), [guard file](runs/2026-12-22/guard-KaustubhUp025-quote-selection-1ea6944.json)) |
| motion-render | The fix and its verification were reused from an earlier, paused run; the Guard verdict is from the night. SonarQube passed it; the Guard blocked it on 3 of 14 checks: a second `package.json` still pins the old Playwright, and one test fails on both images ([PR #3](https://github.com/KaustubhUp025/motion-render/pull/3), [guard file](runs/2026-12-22/guard-KaustubhUp025-motion-render-d64433b.json)) |
| EX-Installer, dba-master, kiwi-js | Handed to a person. dba-master and kiwi-js start from the commit before their owners' own fixes |
| apitap, crx-gcal-url-opener | One job in each fails on both images, so it was not judged. These are not called healthy |
| playwright | Passes on both images |

- **The night itself:** 7 hours planned, 6 h 11 min alive. The laptop slept 43.5 minutes and the run went on by itself.
- **Cycles:** 12. One had work, 10 were unchanged, and one failed on a lost connection and resumed from its checkpoint.
- **Spend:** $0.007803 recorded, plus one model call without a recorded cost.
- **Sources:** the [night ledger](runs/2026-12-22/night-20261222T142613Z-4597.jsonl) (1,714 lines: 21 Omega handoffs, 239 checkpoints) and the run files in [`runs/2026-12-22/`](runs/2026-12-22).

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

Brownout's code was written by Tirion from the specs in [`prompts/`](prompts/) (103 files). Commits it built end with "(built by Tirion)". When the SonarQube gate failed, a later spec sent the findings back to Tirion until the gate passed:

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
- It resumed from Omega's last checkpoint 3.2 seconds later ([ledger lines 794 to 800](runs/2026-12-22/night-20261222T142613Z-4597.jsonl)).
- Finished stages were not run or paid again.
- The duplicate case is shown by the replay below: killed right after it opens a fix PR, Brownout resumes with 1 pull request and 1 paid call.

You can replay a kill and a resume yourself. It needs no keys, no forks, and costs nothing:

```bash
git clone https://github.com/KaustubhUp025/brownout
cd brownout && npm ci
npm run judge:kill-test
```

This is a replay. The real kill is in the night ledger above.

## Limits

- **One merged fix, and it is a Playwright upgrade.** Other kinds of breakage were diagnosed and handed to a person.
- **Only the root `package.json` and lockfile are read.** motion-render's second `package.json` is why its fix failed.
- **Two forks start before their owners' own fixes:** dba-master and kiwi-js, so that there is a real regression to find.
- **Jobs that fail on both images are not judged.**
- **The Guard does not notice removed dependencies or emptied test bodies.**

## Usage

### Build and Test

```bash
npm run build
npm test
npm run lint
```

### Commands

Build first, then run `node dist/cli.js <command>`. Run it without a command for all options.

| Command | What it does |
|---|---|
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

GitHub merges a fix into `ready/<label>` only after both `brownout/guard` and SonarQube pass; Brownout can only arm, and `main` is merged by people.

Targets are listed in `brownout.config.json`. The commands need a signed-in `gh`. In addition:

- `migrate` needs Docker and `BROWNOUT_ANTHROPIC_KEY`.
- `verify` needs `SONAR_TOKEN`.
- `night` needs all three, unless it runs with `--max-usd 0`, which skips the paid stages.

## Brand

The mark, colours and state language are in [`brand/`](brand/BRAND.md). Omega and Future AGI belong to Future AGI, Inc. Tirion, SonarQube and SonarSource belong to SonarSource SA. Brownout CI is an independent entry for WeMakeDevs Night Shift and is not their product.

## Licence

Apache-2.0.
