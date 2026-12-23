# Brownout: handoff for the next Claude session

Updated 2026-12-21, evening. Read all of it before acting. The hackathon deadline is
**Wed 2026-12-23 23:59 IST**. This file is public: keep keys, account details, emails and local paths
out of it.

**The next session runs on the user's Linux laptop.** Its job is section 6.1, the first paid run, then
6.2 to 6.4 in order. Ask the questions in section 7 first.

## 1. What Brownout is and the rules you must keep

Brownout tests a repo's **unchanged `main`** against the **next** GitHub Actions runner image
(ubuntu-24.04 → ubuntu-26.04). It decides whether a failure comes from the environment or the code,
and has **Tirion** write a forward, dual-compatible fix. The **SonarQube Cloud gate** and our own
deterministic **Merge Guard** judge that fix, and a morning report says what happened. It is an entry
for WeMakeDevs **Night Shift** (rubric: https://www.wemakedevs.org/hackathons/nightshift, section "Judging").

- **Tirion writes the product code. You write the prompts and specs** (`prompts/NN-*.md`) and verify
  the result. Do not hand-write code in `src/` or `test/` unless the user explicitly says so; if they
  do, say so in the commit message and the README.
- **Ask, don't assume.** For anything that isn't trivial, first ask the user detailed questions about
  every decision that is theirs, with options and trade-offs. Assume only what they leave unanswered,
  and say so.
- Agents run on **Omega** (`@future-agi/omega-core`).
- The SonarQube gate must stay green on `main`, and must never be weakened.
- The submission needs a 6h+ unattended run log in `runs/`, a pull-the-plug test, a demo video of 3
  minutes or less, a public repo with a licence and no secrets, and the feedback form. Faked logs or a
  staged demo mean disqualification.
- **Secrets:** never print, paste or commit secret values. The user enters keys, passwords and 2FA
  codes, and buys credits, themselves.
- **GitHub:** the user allowed pushing branches, opening PRs on `brownout`, fast-forwarding `main`
  when green, draft fix PRs on the forks, and on forks that get a real fix PR: `ready-setup` (a
  `ready/<label>` branch, "Allow auto-merge", and the `brownout-ready` ruleset). Brownout only **arms**
  GitHub's auto-merge into `ready/<label>`; it never merges, and nothing is merged into a fork's `main`.
  Ask before anything else that is visible to others, costs money or changes settings.
- **Never touch upstream repos** (`olivierlacan/*`, `umiyosh/*`, `github/*` and the others behind our
  forks). Work only on the `KaustubhUp025/*` forks. An upstream PR needs the user's approval of the
  exact text and diff first.
- **Merge to `main`** only by fast-forward, after PR CI (no skipped tests) **and** the SonarQube gate
  are green for that exact commit. Then check `main` again. **Write the check as an explicit `if`:**
  on 2026-12-21 a script relying on `set -e` pushed a red-gate commit to `main` (fixed forward in PR #22).

## 2. Models, keys and money

| Use | Model | Access |
|---|---|---|
| Building Brownout with Tirion | Claude Sonnet 5.5 | the user's Claude plan |
| Brownout itself: sandboxed Tirion, Diagnoser fallback, one hint per fix | Claude Haiku 5.5 | prepaid API key in `BROWNOUT_ANTHROPIC_KEY` |

- Never set or use `ANTHROPIC_API_KEY`, and never put the plan login in the sandbox.
- `SONAR_TOKEN` is needed by `verify` and by a night with a budget. `BROWNOUT_WEBHOOK_URL` is only for `--slack`.
- **Limit: $5 for all of the work, tests and the night together.** About $0.014 has been spent so far.
  On 2026-12-21 the user said to spend **all of what is left (~$4.98) on testing today, with no reserve**;
  more money will be added later. Per-fix cap `--max-usd 0.25`; the night's `--max-usd` is what is left after
  the first paid fix.
  Ask before every paid run, and report the cost of each.

## 3. State on 2026-12-21

Everything below is on `main` (green: 463 tests, gate OK).

| Command | What it does |
|---|---|
| `scout`, `canary`, `diagnose` | find jobs at risk, run them on both images, name the cause |
| `migrate` | sandboxed Tirion writes the fix under a supervisor; boundary check; draft PR (into `ready/<to>` if it exists) |
| `verify` | runs the fix on both images and reads the SonarQube gate; on a red gate also its issues |
| `remediate` | one Tirion run per fix on the SonarQube issues of a red gate, then verify again |
| `guard` | deterministic verdict; posts the `brownout/guard` status; on pass, arms auto-merge into `ready/` only |
| `ready-setup` | on a fork: `ready/<label>`, "Allow auto-merge", no-bypass ruleset requiring both keys |
| `pin` | a pin-only draft PR plus its migration file, so the Guard can judge a pin |
| `night` | runs all of it until a deadline, with resume, heartbeat and spending limit |
| `report` | Markdown and HTML from the ledger, with the "two keys" line per fix; optional Slack |

**Done for real:** scout, canary and diagnose on `keep-a-changelog`; the **pin-only PR** (`keep-a-changelog#5`):
`verify` showed every job green on 24.04 and `CI checks / axe` still red on 26.04, and the **Guard blocked it**
on five checks with no pin-specific rule (`runs/2026-12-21/`). `ready-setup` on `keep-a-changelog`
(rules: https://github.com/KaustubhUp025/keep-a-changelog/rules).

**Never run for real yet:** a paid `migrate` (the first real fix PR), `remediate`, arming auto-merge, a
night with a budget, the pull-the-plug test.

**The fleet** (`brownout.config.json`), forked 2026-12-21, Actions on. Playwright before **1.61.0** does
not know ubuntu-26.04 (checked in `playwright-core`'s own bundle). Canaried for real on 2026-12-21 evening
(`runs/2026-12-21/canary-*.json`, `diagnosis-*.json`, `logs/`):

| Fork | Locked Playwright | Canary 24.04 → 26.04 | Fix target | Set up (app access, SonarQube, `ready-setup`) |
|---|---|---|---|---|
| `keep-a-changelog` | 1.60.0 | environment regression | **yes** (first paid fix) | yes |
| `motion-render` | playwright-core 1.56.1 | environment regression (`b941b52`, 2 jobs) | **yes** | yes |
| `quote-selection` | 1.60.0 | environment regression (`2779532`) | **yes** | yes |
| `Lightning` | 1.50.1 | incomplete: 24.04 hung in "Install Playwright Browsers" on 2 of 2 attempts (run 50804940361), 26.04 Playwright OS error | **quarantined: removed from `brownout.config.json`** | no |
| `apitap` | 1.58.1 | both fail: a date-dependent unit test on 24.04; Playwright OS error hidden behind it on 26.04 | no (proposed) | no |
| `crx-gcal-url-opener` | 1.49.0 | both fail: `e2e` config imports a type as a value (code bug) | no (proposed) | no |
| `playwright` (mswjs) | 1.63.0 | pass on both: **healthy control** | never | no |

Both-fail and incomplete repos stop after the canary in `night` (`src/night/stages.ts`, no
environment-regression job), so they cost no model money.

`KaustubhUp025/u-elements` was forked too but is not a target: its Playwright workflow is disabled.

### Known limits

- `migrate` regenerates npm lockfiles only (no pnpm or yarn).
- The npm guard in the sandbox checks arguments, not `.npmrc` or environment variables.
- Commands run by the agent share a container with the model key. The proxy allows only the model API
  and the npm registry.
- If the process dies while the agent is running, that migration is not repeated in the same night; it
  is reported as `needs-human`.
- The Guard blocks a removed dependency (since #57) and any change to a test file, because only `package.json`
  and the lockfile may change; the README's Limits list what it does not cover. `verify` and `guard` fail if
  the fork's `main` moves.
- `brownout/guard` is posted with the user's token, so it cannot be pinned to an app like the SonarQube
  check (integration 12526); it is tied to the commit, and arming passes `expectedHeadOid`.
- **Before `ready-setup`, add the fork to the SonarQubeCloud GitHub App's repository access**
  (GitHub settings → Applications → SonarQubeCloud; the user enters a sudo code). Otherwise GitHub refuses the
  ruleset with "Invalid integration ids" (HTTP 422). Importing the project in SonarQube Cloud does not add it.
- `canary` takes the base branch from `--ref` (default `main`), not from `brownout.config.json`: pass
  `--ref master` for `motion-render` and `Lightning`. `--from ubuntu-24.04` works for motion-render's pin.
- Right after `ready-setup` turns on auto-merge, GitHub may still read the old value for a few seconds,
  so a second run can print "turned on Allow auto-merge" again. Harmless.
- **The Guard's status order (spec 15, 2026-12-22).** GitHub refused to arm keep-a-changelog PR #8 with "Pull request
  is in clean status", because every required check was already green. The Guard now posts `brownout/guard` =
  pending before its checks, arms while pending, re-reads the PR to confirm arming (up to 5 reads), then posts
  success. A pass that cannot be armed posts `error` (`PASS_NOT_ARMED: <reason>`) plus a non-required
  `brownout/verdict` = success. A block, review or exception posts failure or error first, then disables any armed
  auto-merge. That GitHub accepts arming while a required **commit status** is pending is documented only
  indirectly, and one community report (2026-03) saw a 422 there. Lane B's re-run on PR #8 is the live check.
- **A kill right after success (spec 17).** If the process dies in the milliseconds between posting `success` and
  writing the Guard record, and GitHub merges before the restart, the resumed Guard finds the PR merged and posts
  `PASS_NOT_ARMED` on an already-merged commit. The night doesn't poll that PR (the record says not armed). The
  report reads the real merge from GitHub, and `brownout provenance` records it.
- **SonarQube Free plan:** pull request analysis may run only for PRs into the main branch. PR #8 into `ready/` was
  analysed, so check each new fork's first fix PR the same way.

## 4. Running Tirion to build Brownout (Windows laptop)

```powershell
$env:Path = [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path
$env:TIRION_BUILD_PROVIDER_PROFILE = 'claude_code'
tirion --prompt "@prompts/NN-name.md" --build-base-model claude-sonnet-5-5 --mode build --access workspace `
  --max-model-requests 80 --timeout 560 --format jsonl --result-file "<out>\result.json" `
  -o "<out>\final.md" > "<out>\stream.jsonl" 2> "<out>\stderr.log"
```

- Leave out `--build-provider-profile`. The dollar amounts it prints are estimates, not charges.
- Put the task in a prompt file; PowerShell 5.1 breaks quotes inside a `--prompt "..."` string.
- **8 GB laptop:** tell Tirion in the spec not to run vitest; run the tests yourself between Tirion runs.
  When Tirion starts a test run, Claude Code behind it dies ("Claude Code stopped before it answered").
  If a resumed session keeps failing, start a fresh one that names the remaining work.
- Tirion keeps writing `.sort()` without a compare function (SonarQube S2871, a gate failure). Say so in specs
  and check with `grep -rnE "\.sort\(\)" src` before pushing.

## 5. Lessons

- **Check every claim.** Tirion has claimed fixes it never applied, invented data and written tests that did
  not check what their name said. Rendering the real task before paying found a wrong package name (PR #17).
- **Give it the root cause**, with exact files and messages from the logs. Batch related fixes.
- **Run the real thing early and cheaply.** Free runs keep finding what tests miss.
- Linux and Windows differ: on Linux, Tirion allows unquoted and wrapped npm commands that Windows refuses.

## 6. What's left, in order

### 6.1 Next session, on the Linux laptop: the first paid fix (ask first)

Prerequisites: Docker without sudo, Node 22.18+, a signed-in `gh`, `BROWNOUT_ANTHROPIC_KEY` and
`SONAR_TOKEN` set by the user, the laptop on mains power.

```bash
git switch main && git pull --ff-only && npm ci && npm run build
node dist/cli.js migrate --fresh --diagnosis runs/2026-12-18/diagnosis-KaustubhUp025-keep-a-changelog-08d0df5.json
```

- `migrate` builds the sandbox and proxy images itself. Expected cost: cents; it has no dollar limit of its own,
  only the 4-run cap.
- The fix PR must target `ready/ubuntu-26.04`. Review its diff: only `package.json` and `package-lock.json`,
  `@playwright/test` (and `@axe-core/playwright` only if needed) at 1.61.0 or later.
- Run it again without `--fresh`: it must neither pay nor open a second PR.
- Then `verify --migration <file>`; if the gate is red, `remediate`; then `guard --verification … --migration …
  --canary runs/2026-12-18/canary-KaustubhUp025-keep-a-changelog-08d0df5.json`. On a pass, check on GitHub that
  `brownout/guard` is green, auto-merge is armed, and GitHub merges into `ready/ubuntu-26.04` only after the
  SonarQube check; `main` of the fork must not move.
- If a run fails, read the ledger: a refused command is now recorded by name.
- Commit the new `runs/` files through a PR (the usual green gate). Report the cost.

### 6.2 The fleet: canary all targets (free) — done 2026-12-21 except Lightning (see section 3)

- `canary --repo <fork> --to ubuntu-26.04` for each fork in section 3 (motion-render needs `--from ubuntu-24.04`
  because of its pin; check that this works). GitHub Actions minutes only, no model money.
- `diagnose` the ones that break. For each fork that will get a fix PR: `ready-setup`, and import it into
  SonarQube Cloud (the user wants Claude to do it through Chrome, from the Windows laptop; stop for passwords,
  codes and permission screens). Without the import, the required SonarQube check never reports.

### 6.3 Short supervised night and the pull-the-plug test

Run `night` for about 30 minutes with a small `--max-usd`, kill the process in the middle (`kill -9`), start it
again, and keep the ledger: finished stages must be skipped and nothing paid twice. This is a submission
requirement; the judges also run it themselves.

### 6.4 The overnight run

6 hours or more over the whole fleet, with what is left of the $5 and a per-run `--max-usd`. Keep the laptop
awake with `systemd-inhibit --what=sleep:idle:handle-lid-switch`. The healthy control and repos that canary
green fill the night with real CI work at no model cost; do not pad with sleeps.

### 6.5 Submission (Dec 23)

1. **README:** the "one glance" lines for the judges (both tools, Guard block on the pin PR, the ruleset link,
   the 6-hour log, the kill and resume, SonarQube issues fixed in the open in this repo's PR history), honest
   limits, and the framing: runner images change every week and GitHub runs brownouts before cutovers, so this is
   a nightly fleet chore (check that claim against GitHub's runner-images announcements before writing it).
2. **Demo video, under 3 minutes**, made by Claude with HyperFrames from real runs only. Order suggested by the
   Gemini review: the red/green split, the crew diagram, the 6-hour log with kill and resume, the pin PR blocked,
   the real fix: Tirion diff → SonarQube → Guard → armed → merged into `ready/`, the morning report.
3. Feedback form, social post, submission.
4. **Upstream PR:** the user wants to offer a proven fix upstream (decided 2026-12-21, against Gemini's advice).
   Only after the fix is proven on the fork; the user approves the exact text and diff; say an AI tool made it.

## 7. Questions for the user before the next session's work

1. The overnight run: Gemini (2026-12-21) advises starting it **tonight** after a short dry run, with the
   kill -9 done live 45-60 min in, and Dec 22 kept as a backup night. Decided: the paid fix first on Linux,
   then the night tonight if it works (section 8). The night's `--max-usd` is what is left after the
   first paid fix (section 2).

## 8. Decisions

### 2026-12-20
1. Supervisor as built (4 runs per fix, one Haiku question for unexplained failures).
2. **$5 covers all of the work, tests and the night together.** Ask before each paid run.
3. If time runs short, drop Libre-Closet first (it was dropped: replaced by the fleet above).
4. The night on the Linux laptop, on mains power.
5. Claude makes the demo video with HyperFrames, from real runs only.

### 2026-12-21, after a Gemini review against the official rubric
1. **SonarQube remediation loop:** built (PR #20).
2. **Merge:** "arm, don't merge" (PR #21, #22) replaces "no auto-merge". GitHub merges a fix into
   `ready/<label>` only when SonarQube and `brownout/guard` pass; the fork's `main` stays human.
3. **Fleet:** 6 to 8 forks (section 3).
4. **Upstream PR:** keep the offer, with the user's approval of text and diff.

### 2026-12-21, evening
1. Free fleet work on the Windows laptop; the paid fix and the kill/resume test on the Linux laptop (free today).
2. Night money: `--max-usd 0.25` per run. (First: keep $1.50 in reserve; revised the same evening: spend all
   that is left on testing today, more money later.)
7. The kill -9 / resume test happens inside the real night, 45-60 minutes in, while the user is awake.
3. Every fork the canary confirms broken gets SonarQube and `ready-setup` (done for motion-render and quote-selection).
4. apitap and crx-gcal-url-opener: no setup, canary-only night load (they show Brownout refusing to blame the runner).
5. Lightning: re-run once; it hung again, so it is quarantined and removed from the config (Gemini agreed: a known
   60-minute hang per cycle would delay the real targets). Mention it once in the README and the report.
6. Night order: on Linux, the paid fix on keep-a-changelog first (migrate → verify → guard), then the night tonight.
