# Brownout: handoff for the next Claude session

Updated 2026-12-20, evening. Read all of it before acting. The hackathon deadline is
**Wed 2026-12-23 23:59 IST**. This file is public: keep keys, account details, emails and local paths
out of it.

## 1. What Brownout is and the rules you must keep

Brownout tests a repo's **unchanged `main`** against the **next** GitHub Actions runner image
(ubuntu-24.04 → ubuntu-26.04). It decides whether a failure comes from the environment or the code,
and has **Tirion** write a forward, dual-compatible fix. The **SonarQube Cloud gate** and our own
deterministic **Merge Guard** judge that fix, and a morning report says what happened. It is an entry
for WeMakeDevs **Night Shift**.

- **Tirion writes the product code. You write the prompts and specs** (`prompts/NN-*.md`) and verify
  the result. Do not hand-write code in `src/` or `test/` unless the user explicitly says so; if they
  do, say so in the commit message and the README.
- **Ask, don't assume.** For anything that isn't trivial, first ask the user detailed questions about
  every decision that is theirs, with options and trade-offs. Assume only what they leave unanswered,
  and say so.
- Agents run on **Omega** (`@future-agi/omega-core`).
- The SonarQube gate must stay green on `main`, and must never be weakened.
- The submission needs a 6h+ unattended run log in `runs/`, a pull-the-plug test, a demo video of 3
  minutes or less, and a public repo with a licence and no secrets. Faked logs or a staged demo mean
  disqualification.
- **Secrets:** never print, paste or commit secret values. The user enters keys, passwords and 2FA
  codes, and buys credits, themselves.
- **GitHub:** the user allowed pushing branches, opening PRs on `brownout`, fast-forwarding `main`
  when green, and draft fix PRs on the forks. On 2026-12-20 they also approved the items in section 6.
  Nothing is merged on a fork. Ask before anything else that is visible to others, costs money or
  changes settings.
- **Never touch upstream `olivierlacan/*`.** Only the fork `KaustubhUp025/keep-a-changelog`. For any
  other upstream repo, the user must approve the exact text and diff before anything is posted.
- **Merge to `main`** only by fast-forward, after PR CI (no skipped tests) **and** the SonarQube gate
  are green for that exact commit. Then check `main` again.

## 2. Models and keys

| Use | Model | Access |
|---|---|---|
| Building Brownout with Tirion | Claude Sonnet 5.5 | the user's Claude plan |
| Brownout itself: sandboxed Tirion and the Diagnoser fallback | Claude Haiku 5.5 | prepaid API key in `BROWNOUT_ANTHROPIC_KEY` |

- Never set or use `ANTHROPIC_API_KEY`, and never put the plan login in the sandbox.
- `SONAR_TOKEN` is needed by `verify` and by a night with a budget. `BROWNOUT_WEBHOOK_URL` is only for
  `--slack`.
- **Limit: $5 for all of the work, tests and the night together.** About $0.014 has been spent on this key so
  far. Ask before every paid run, and report the cost of each.

## 3. State on 2026-12-20

Everything below is on `main`.

| Command | What it does |
|---|---|
| `scout`, `canary`, `diagnose` | find jobs at risk, run them on both images, name the cause |
| `migrate` | sandboxed Tirion writes the fix; boundary check; draft PR |
| `verify` | runs the fix on both images and reads the SonarQube gate |
| `guard` | deterministic verdict: pass, review or block; never merges |
| `night` | runs all of it until a deadline, with resume, heartbeat and spending limit |
| `report` | Markdown and HTML from the ledger; optional Slack summary |

**Verified for real:** scout, canary and diagnose on the fork; sandboxed Tirion on Haiku, which once made the
right Playwright upgrade (an early rule in our boundary check then rejected it; that rule is fixed); a short night (under a minute) with a $0 limit, which reused the saved canary.

**Never run for real yet:** pushing a fix branch and opening its PR, `verify`, `guard`, and a night with
a budget. Tests cover them with a fake GitHub, agent and SonarQube.

The target's `axe` job fails on ubuntu-26.04 because Playwright 1.60 does not support it. Base SHA:
`08d0df5a7e93b71d902def8be0f0d40025b56289`. Canary PR #3, control PR #4.

### Known limits

- The npm guard in the sandbox checks arguments, not `.npmrc` or environment variables.
- Commands run by the agent share a container with the model key. The proxy allows only the model API
  and the npm registry.
- A script can rewrite Tirion's settings files in the container. CI shows that Tirion still refuses
  the added permission in that run.
- If the process dies while the agent is running, that migration is not repeated in the same night; it
  is reported as `needs-human`.
- From the outside review whose other findings step 10 fixed: the Guard does not notice removed
  dependencies or emptied test bodies; `verify` and `guard` fail if the fork's `main` moves; a
  migration that used up its agent runs keeps failing until the base changes or `--fresh` is passed;
  `migrate` without a key fails late.
- `npm audit` reports vulnerabilities in vitest (development only). The fix is a major upgrade.

## 4. How to run Tirion (headless, Windows)

```powershell
$env:Path = [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path
$env:TIRION_BUILD_PROVIDER_PROFILE = 'claude_code'
tirion --prompt "@prompts/NN-name.md" --build-base-model claude-sonnet-5-5 --mode build --access workspace `
  --max-model-requests 60 --timeout 570 --format jsonl --result-file "<out>\result.json" `
  -o "<out>\final.md" > "<out>\stream.jsonl" 2> "<out>\stderr.log"
```

- Leave out `--build-provider-profile`. The dollar amounts it prints are estimates, not charges.
- Resume a stopped session with `--resume sess_<id> --no-resume-picker`. The id is in `stderr.log`.
- The Windows laptop has 8 GB of memory: one Tirion run at a time, and `vitest --maxWorkers=1`.
  Background jobs get stopped when memory is low; run Tirion in the foreground and resume its session.
- Docker tests run in CI only. Real migrations run on the user's Linux laptop.

## 5. Lessons

- **Check every claim.** Tirion has claimed fixes it never applied, invented data, reopened closed
  holes under new names and written tests that did not check what their name said.
- **Give it the root cause**, with exact files and messages from the logs. Batch related fixes.
- **Run the real thing early and cheaply.** A free two-minute night found three problems that every
  test had missed: newer `gh` versions refuse logs with colour codes, old canaries had no log excerpt,
  and ledgers contained local paths.
- Linux and Windows differ in paths and permissions. A local pass is not enough.

## 6. What's left, in order

### 6.1 Supervisor for the sandboxed agent: built

One refused command used to end a paid run, and the ledger did not say which one. Specs: `prompts/11*.md`.

- **Watch** (`src/sandbox/agentWatch.ts`): a run is stopped after 180 s without an event (announced provider
  waits do not count), after one command over 180 s, or at the third identical command in a row with no file
  change. Limit per run: 10 minutes. In 48 real runs the longest silence was 135 s and the longest command 96 s.
- **Report** (`sandbox/run-agent.cjs`): Tirion's output never names a refused command; its session log does. The
  wrapper puts it into the ledger. The host treats that report as untrusted text.
- **Supervisor** (`src/migrator/supervise.ts`, `supervisor.ts`): plain rules name the failure, and the next run's task
  gets a correction. At most 4 runs per fix, also after a crash; it stops when the same failure comes twice in
  a row, and waits 60, 120 and 240 s after provider failures. At most one Haiku question per fix, only for a
  failure no rule explains; the answer goes into the task text and nowhere else.
- **Money:** the budget is checked before every run and before that question. A run without a reported cost
  counts as $0.01 per model request, at least $0.05.
- **Network rules:** only `npm install`, `ci`, `clean-install`, `view`, `v`, `info`, `show`, `update` and `up`. Not `npm *`:
  that would give the network to `npm run` scripts, which the agent can write.

It has **not run with the paid model yet**. We still do not know which command ended the fifth paid run. Linux
allows every wrapped or unquoted npm command that Windows refuses, so test permissions on Linux (the CI step
prints the decisions). `npm ci` and `npm info` were refused under the old rules and are allowed now.

### 6.2 First real fix PR

Run `migrate --fresh` on the Linux laptop, then review the diff. Check that a second run neither pays
again nor opens another PR. Then run `verify` and `guard` on it. Also show the Guard blocking a PR that
only pins ubuntu-24.04.

Done so far:
- Before paying, rendering the task for the real diagnosis showed it would ask the agent for
  `@axe-core/playwright@^1.66.1`, a version that does not exist. The diagnosis now names the package the
  candidate version belongs to, and `playwright-core` is found too (PR #17).
- `brownout pin --canary <file>` (PR #18) opens a draft PR that only pins `runs-on`, and writes a migration
  file marked `madeBy: "brownout pin"`. The Guard has no pin-specific code. The pin PR on the fork is
  `keep-a-changelog#5`; its files are under `runs/2026-12-21/`.
  Verified on both images: every job passes on 24.04, `CI checks / axe` still fails on 26.04. **Guard: BLOCK**
  on five checks (runs, jobs_success, regression_fixed, allowed_files, no_github_changes).
- The paid `migrate` runs on the Linux laptop; the user runs it and pastes the output.

### 6.3 Show impact beyond one repo (approved by the user)

- **Fork two more projects** into `KaustubhUp025`, with draft PRs on the forks only:
  1. `umiyosh/motion-render` (MIT, `playwright-core` 1.56.1, issue #46). Do this one first.
  2. `Lazztech/Libre-Closet` (AGPL-3.0, `@playwright/test` ^1.57.0, issue #177). Its lockfile is
     977 KB, just under our 1 MB limit. It has Docker publish and tag workflows, so read their
     triggers before enabling Actions.

  For both, an upgrade to 1.66.1 passes the package and lockfile rules; CI on 26.04 is untested. Both
  workflows pin ubuntu-24.04. Check that `scout` and `canary` handle an explicit pin, since they have
  only been tried on one repo. Brownout may not edit workflows, so removing the pin is a separate
  change made by a person.
- **SonarQube for the forks:** the user wants Claude to import them into SonarQube Cloud through Chrome.
  Stop for passwords, codes and permission screens.
- **Read-only survey, with repo names:** run the diagnosis on about 50 public CI failures, link each log,
  use neutral wording, and publish the misses too. A pilot on 11 hand-picked repos matched 4, all the
  Playwright bug: HaysCountyMasterNaturalist, jasonvaughan.com, partwright, Libre-Closet. No match: spring-cloud-alibaba,
  arcade, gplugins, agent-o-rama, arp142-hana, hpack, TobiasRoland123/work. `sol/hpack` ("cannot find
  ld") may be a second kind of image break. Don't present the pilot as a rate.
- **Offer a proven fix upstream as a pull request**, saying that an AI tool made it. The user approves
  the exact text and diff first. Read the project's contribution rules.

### 6.4 Auto-merge: not built

The user decided to leave it out; see the decisions below. The README has to list it as future work.

### 6.5 The night and the submission

1. A short supervised night, then the **pull-the-plug test**: kill it in the middle, start it again, and
   keep the ledger.
2. **The overnight run**, planned for Dec 21 to 22: 6 hours or more, with what is left of the $5, laptop kept awake with
   `systemd-inhibit --what=sleep:idle:handle-lid-switch`.
3. README with honest limits, demo video, social post, feedback form, submission.

### Decided by the user on 2026-12-20

1. Supervisor as in 6.1, after an outside review by Gemini. Its wish for at most 3 runs and no model question
   was not followed; its risks are covered by tests.
2. **$5 covers all of the work, tests and the night together.** Ask before each paid run and report its cost.
3. Auto-merge stays out. The README names it as future work, after the Guard notices removed dependencies and
   emptied test bodies.
4. If time runs short, drop Libre-Closet first.
5. The night: Dec 21 to 22, Linux laptop, on mains power.
6. Claude makes the demo video with HyperFrames, from real runs only.
