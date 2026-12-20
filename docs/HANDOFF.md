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
- **Limit for the overnight run: $5.** About $0.014 has been spent on this key so far. Ask before paid
  runs outside that night, and report the cost of each.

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

### 6.1 Stop one refused command from ending a paid run (blocks everything else)

The fifth paid run ended after 4 seconds ($0.003, `permission_fail`). The agent ran a shell command
that Tirion's rules did not approve, and `fail-on-ask` ends the run at the first refusal. The ledger does not
say which command it was: `migratorWorkflow.ts` keeps only the first 500 characters of stderr, and the
useful part comes last.

94 command spellings were checked with `tirion permissions check` (0.5.0.983, on Windows):

| Group | Commands | End the run today | With `NetCommand(npm *)` |
|---|---|---|---|
| Package names | 8 | 4 | 4 |
| Other npm words (`npm ci`, `npm info`) | 16 | 6 | 0 |
| Wrapped (`cd x && npm install`, `CI=1 npm install`) | 33 | 22 | 18 |
| Local commands | 16 | 1 | 1 |
| Must never be allowed | 21 | 12 | 11 |

What the tests showed:

- `npm install -D @playwright/test@^1.66.1`, the natural command for this fix, is refused. The same
  command with the package in quotes is approved. So are `~1.66.1`, `@1.66.1` and `@latest`.
- With `NetCommand(npm)` and `NetCommand(npm *)`, `curl`, `wget`, `git clone` and `npm install && curl`
  still need approval. Forbidden npm commands reach `npm-guard.cjs`, which refuses them as an ordinary
  failed command, so the run can go on.
- `allow-and-record` does continue after a refusal, but without the bare `--allow-network` it refuses
  approved npm commands too, and with it any command gets the network. Not usable.
- **A `deny` rule is not a refusal.** A denied `curl` was still started. Whether the container then
  closes its network is untested, so don't rely on it.
- Some commands in the last group are already allowed today (`npx cowsay`, `node -e "fetch(...)"`). The
  proxy limits those, not Tirion's rules.

**The user's decision:** up to **4 agent runs per fix**, with a **supervisor agent** that notices a
stuck agent, solves its problem, or else closes it and starts a new one, and that orchestrates all the
agents. Proposed design, to confirm with the user before writing `prompts/11-supervisor.md`:

1. Allow `NetCommand(npm)` and `NetCommand(npm *)`. In the task text, list exact commands to copy, with
   the package in quotes, and say that commands already start in `/workspace`.
2. Record the end of stderr and the refused command or its suggested rule in the ledger.
3. Plain code detects trouble: `permission_fail`, a timeout, no new output for some minutes, the same
   command repeated, or an empty diff. This needs streamed output (`--format jsonl`).
4. The supervisor, an Omega workflow, removes the old container, writes a short correction, and starts
   the next run with it. A headless run can't be corrected while it is running, so "solving" means a
   new run with better instructions.
5. It calls the model only when the plain rules don't explain the failure. Those calls count towards
   the $5. The limit of 4 survives a crash (`src/migrator/agentRuns.ts`). The code's default is 3.
6. The supervisor never widens permissions, skips the boundary check or overrides the Merge Guard.
7. The CI step "Verify Tirion permissions check in sandbox image" must cover the new rules on Linux,
   including the refused ones.

### 6.2 First real fix PR

Run `migrate --fresh` on the Linux laptop, then review the diff. Check that a second run neither pays
again nor opens another PR. Then run `verify` and `guard` on it. Also show the Guard blocking a PR that
only pins ubuntu-24.04.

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

### 6.4 Auto-merge: recommended not to build now

The user asked whether it would help a real user, and to build it if so. Owners who opt in on their own
repo would save a click. It can't help with someone else's repo, and merging on our own fork proves
little. The Guard also does not yet notice removed dependencies or emptied test bodies. Put it in the
README as future work unless the user decides otherwise.

### 6.5 The night and the submission

1. A short supervised night, then the **pull-the-plug test**: kill it in the middle, start it again, and
   keep the ledger.
2. **The overnight run**, planned for Dec 21 to 22: 6 hours or more, $5 limit, laptop kept awake with
   `systemd-inhibit --what=sleep:idle:handle-lid-switch`.
3. README with honest limits, demo video, social post, feedback form, submission.

### Questions to ask the user first

1. Supervisor: is the design in 6.1 right, and how long without output counts as stuck? (Suggested: 3
   minutes.)
2. Does the $5 cover only the night, or also the test runs before it?
3. Do they agree to leave auto-merge out?
4. If time runs short, which goes first: Libre-Closet, the survey or the upstream PR?
5. When is the Linux laptop free for the night, and is it on mains power?
6. Who records the demo video, and with or without a voice?
