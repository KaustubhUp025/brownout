# Brownout: handoff for the next Claude session

Updated 2026-12-20. Read all of it before acting. The hackathon deadline is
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
- Agents run on **Omega** (`@future-agi/omega-core`).
- The SonarQube gate must stay green on `main`, and must never be weakened.
- The submission needs a 6h+ unattended run log in `runs/`, a pull-the-plug test, a demo video of 3
  minutes or less, and a public repo with a licence and no secrets. Faked logs or a staged demo mean
  disqualification.
- **Secrets:** never print, paste or commit secret values. The user enters keys, passwords and 2FA
  codes, and buys credits, themselves.
- **GitHub:** the user allowed pushing branches, opening PRs on `brownout`, fast-forwarding `main`
  when green, and draft fix PRs on the fork. Nothing is merged on the fork. Ask before anything else
  that is visible to others, costs money or changes settings.
- **Never touch upstream `olivierlacan/*`.** Only the fork `KaustubhUp025/keep-a-changelog`.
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
- The user sets the spending limit. Ask for it before paid runs, and report the cost of each.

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

**Verified for real:** scout, canary and diagnose on the fork; sandboxed Tirion on Haiku, which made the
right Playwright upgrade; a short night (under a minute) with a $0 limit, which reused the saved canary.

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
  Background jobs get stopped when memory is low.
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

1. **First real fix PR** on the fork: `migrate --fresh` on the Linux laptop. Then review the diff, and
   check that a second run neither pays again nor opens another PR.
2. **`verify` and `guard`** on that PR. Show as well that a lazy pin to ubuntu-24.04 is blocked.
3. **A short supervised night** with a small budget, then the **pull-the-plug test**: kill it in the
   middle, start it again, and keep the ledger.
4. **The overnight run** of 6 hours or more, with the laptop kept awake (`systemd-inhibit`).
5. README, demo video, social post, feedback form, submission.
