# Brownout: team handoff for three Claude sessions

Written 2026-12-22. Deadline: **Wed 2026-12-23 23:59 IST**. This file is public, so keep keys, account
details, emails and local paths out of it.

Three Claude sessions work in parallel, each on its own Claude Pro account. They are called **claude**,
**claude3** and **claude5**. Each session reads this file and `docs/HANDOFF.md` sections 1, 2, 4 and 5
(the rules, money, how to run Tirion, and lessons) before doing anything. Where the two files disagree,
this file wins for the split of work, and `HANDOFF.md` section 1 wins for the rules.

**Where they run (decided by the user, 2026-12-22):** all three sessions run on the **same Windows PC**
(8 GB RAM). The Linux laptop is reached only through Claude Code **Remote Control**, and only **claude3**
drives it. All Tirion builds run on the Windows PC with the same Tirion setup (`docs/HANDOFF.md`
section 4), **one at a time** (section 1, rule 9).

## 0. The goal in one paragraph

Win Night Shift by showing, with numbers produced from real runs, that Brownout keeps a fleet of repos
working across GitHub runner-image changes overnight:
- Omega runs the crew.
- Tirion writes every fix.
- SonarQube and a deterministic Guard both have to approve a fix before GitHub merges it into
  `ready/<label>`, never `main`.
- Pulling the plug costs nothing twice.

Judges score on these weights (checked 2026-12-22):

| Line | Weight |
|---|---|
| Tirion + SonarQube | 25 |
| Omega | 25 |
| Both together (also the tie-break) | 20 |
| Real-world readiness | 20 |
| Demo video | 10 |

They rerun the pull-the-plug test themselves. The video must show Tirion **building** the project, the
agents at work, and the pull-the-plug test. The feedback form is mandatory, and only the user can fill it in.

**Framing.** `ubuntu-latest` moved from 24.04 to 26.04 between October and November 2026. Don't call 26.04
"upcoming". Describe it like this: repos on `ubuntu-latest` are breaking now, repos that pin
`ubuntu-24.04` have to move, and the next image change will come too. Brownout is the nightly chore that
absorbs each change.

## 1. Rules for all three sessions

All of `docs/HANDOFF.md` section 1 applies. Below are the rules that matter most when three sessions
share one repo.

1. **Tirion writes everything in `src/` and `test/`.** Sessions write specs (`prompts/NN-*.md`), check
   the result, and run the tests. Specs use the format of `prompts/14e-pin-check-and-head.md` and keep
   its last lines (no loosening `test/noFakesInSrc.test.ts`, no vitest inside Tirion, no commit or push).
   Brand files, the evidence site, the video and docs are presentation, so Claude may write them (lane C).
2. **Prompt numbers are reserved by lane** so that file names never collide:
   - lane A (claude) uses 15–29;
   - lane B (claude3) uses 30–39;
   - lane C (claude5) uses 40–49.
3. **Only one session merges `main`: claude (lane A).**
   - Lanes B and C push branches and open PRs.
   - Lane A fast-forwards `main` after PR CI (no skipped tests) **and** the SonarQube gate are green for
     that exact commit, checked with an explicit `if`.
   - Before asking for a merge, rebase onto the latest `main`.
4. **File ownership** (section 3). Don't edit a file another lane owns. If you need a change there,
   write it in your lane status file as a request.
   - `src/cli.ts` is shared. Each lane adds only its own `else if` block and one import, and rebases
     right before its PR.
5. **Money.** Only lane B (on the Linux laptop, through Remote Control) runs anything that spends API money.
   The budget is what is left of the prepaid key (about $4.97); spend it first, and the user adds more
   if needed. Paid commands are `migrate`, `remediate`, and `night` with a budget. Ask the user before every paid run and report what it cost.
   Never set or use `ANTHROPIC_API_KEY`. The keys stay in their files on Linux and are read inline per
   command, as in the Linux commands of `docs/HANDOFF.md`. Never print them.
6. **Honesty.** Every number shown to judges comes from `runs/` or `evidence/`. Never type one in by
   hand.
   - A drill (for example the MaliciousFakeAgent attacks) is labelled `drill` everywhere: data, report,
     site, video.
   - Never force a red SonarQube gate and present it as real. Real red→green examples come from this
     repo's own PR history or from a gate that really fails during the night.
7. **Never touch upstream repos.** Work only on the `KaustubhUp025/*` forks. Lane B may fork new
   public repos for the fleet (allowed by the user on 2026-12-22). Ask the user before importing into
   SonarQube, granting app access, or changing any other setting; the user enters sudo and 2FA codes.
8. **Gemini.** Any session may ask Gemini through Claude in Chrome. Open **your own new tab and a new
   chat**, give the full context, and type each message as one paragraph. Never use another lane's
   tab. Gemini's answers are advice; they don't override the user or these rules.
9. **One shared PC, so:**
   - **Separate worktrees.** Each lane works in its own `git worktree`, never in another lane's folder:
     lane A in the main checkout, and lanes B and C in `../brownout-lane-b` and `../brownout-lane-c`
     (`git worktree add ../brownout-lane-b -b b/<topic> origin/main`). Don't switch branches in a folder
     you don't own.
   - **One Tirion at a time.** Before starting Tirion, create the lock file `tirion.lock` in the shared
     git directory (`git rev-parse --git-common-dir`), holding your lane and the start time. If it already
     exists, wait and say so in your status file. Delete the lock when the run ends, whether it passed or
     failed.
   - **No vitest while Tirion runs**, in any lane. Run the full test suite only when no Tirion lock exists.
   - **Remote Control:** only claude3 sends work to the Linux session. The other lanes ask claude3
     through `team/lane-b.md`.

## 2. Coordination

- **Status board:** the branch `team`. It holds one file per lane: `team/lane-a.md`, `team/lane-b.md`
  and `team/lane-c.md`. Each session edits only its own file, then commits and pushes straight to
  `team` (`git pull --rebase` first). Because no two lanes edit the same file, nothing conflicts.
  `team` is never merged into `main`.
- Each status entry has this shape:
  `time IST · done · now · next · blocked-on · requests for other lanes · spend so far`.
- Read the other two status files at the start of every work block and before every PR.
- **Branches:** `a/<topic>`, `b/<topic>` and `c/<topic>`.
- **Evidence contract** (section 6). Lane A writes `docs/evidence-schema.md` first, within its first
  hour. Lane C builds against it. Lane B's replay and matrix outputs follow it.

## 3. The lanes

### Lane A: claude, Windows PC: core builds, integration, `main`

Owns:
- `src/guard/**`, `src/github/**`, `src/crew/**`, `src/store/**`, `src/night/**`, `src/report/**`,
  `src/evidence/**` (new), and their tests;
- `docs/HANDOFF.md`, `docs/evidence-schema.md` and `README.md`. Lane C drafts the README; lane A merges it.

Tirion queue, in order:

| Spec | Build | Rubric | Needed before the night? |
|---|---|---|---|
| `15-arm-pending` | **Fail-closed Guard:** add `"pending"` to `CommitStatusInput` (`src/github/gh.ts`). Post `brownout/guard` = pending **before** the 14 checks; on pass, arm auto-merge with `expectedHeadOid`, then post success; on failure or any exception, post failure and disable auto-merge. Tests in `armGuard.test.ts` and `guard.test.ts`. | Together 20, Readiness 20 | **yes** |
| `16-merge-provenance` | A `guard.provenance` ledger event when a fix lands in `ready/`: `expectedHeadOid`, `mergeCommit`, `mergedAt`, and the check states at merge, with the app id for SonarQube. A report line per fix. The night polls armed PRs until they merge or close. | Together 20 | **yes** |
| `17-omega-handoffs` | Typed handoff events between the five `defineWorkflow` pipelines: `omega.handoff {from, to, runId, checkpointId, repo, sha, payloadKeys}`. `src/crew/omegaRunner.ts` already writes `omega` events (`superstep`, `nodeId`); add the checkpoint id and the handoffs. | Omega 25 | **yes** |
| `18-night-recheck` | Stop the night idling (`src/night/run.ts:225` only logs `cycle.unchanged`). Each cycle, re-run the canary on every merged `ready/<label>` branch and on the healthy control. This is free CI work, logged as `cycle.recheck`. | Readiness 20 | yes, if time |
| `19-evidence` | `brownout evidence --runs runs/ --out evidence/`: writes the JSON files in section 6 plus Markdown tables for the README. Also a Tirion build audit from `git log` and the SonarQube API: spec → Tirion commit → gate result → fix commit. | all lines | after the night |
| `40-report-theme` | Lane C writes it; lane A runs it. The morning-report HTML uses the brand tokens. | Video 10 | after the night |

After each merge, post in `team/lane-a.md` so lane B can pull and rebuild on Linux.

**8 GB RAM, shared by three sessions:** take the Tirion lock (section 1, rule 9). Lane A's specs 15–17
go first in the queue because the night waits on them.

### Lane B: claude3, Windows PC driving the Linux laptop by Remote Control: real runs, the night, the fleet, the judge replay

Owns:
- `brownout.config.json` and `runs/**`;
- `src/replay/**` (new), `test/replay*`, and `test/adversarial/**` (the export part).

claude3 is the only session that sends work to the Linux laptop's Remote Control session. The user
approves every paid run in claude3's chat, and approves the Linux session's own prompts there. An approval
relayed from claude or claude5 does not count. Code changes are never made on Linux: Linux only pulls
`main`, builds and runs.

Work, in order:
1. **Fleet research (free).** Run a `sonnet-researcher` agent on two questions:
   - What did the runner-images ubuntu-26.04 release remove or change? Apt packages, Python, OpenSSL,
     glibc, Node, browsers.
   - Which active public repos break on 26.04 for a reason that **isn't Playwright**?

   Then ask Gemini (own tab, new chat) which candidates give the strongest evidence for judges, giving
   it the research and the rubric weights. Fork the best 2–6 (allowed by the user), `canary` each with
   the right `--ref`, then `diagnose`. If one is a real environment regression, ask the user to add the
   SonarQube app access and the SonarQube import, then run `ready-setup`. This gives a second
   regression class. Tell the user which repos were forked and why.
2. **After lane A merges 15 and 16:** pull, `npm ci && npm run build`, and run `guard` again on
   `keep-a-changelog` PR #8. This is free. Check that `brownout/guard` went pending → success, that
   auto-merge armed, and that GitHub merged into `ready/ubuntu-26.04` while the fork's `main` stayed
   where it was. Commit the run files.
3. **Paid fixes (ask first):** `migrate` → `verify` → `remediate` if red → `guard` on `motion-render`,
   `quote-selection` and any new non-Playwright target.
4. **The night (ask first):** start it after 15, 16 and 17 are merged, with 18 if it is ready.
   - Use `systemd-inhibit --what=sleep:idle:handle-lid-switch` and `night --new`.
   - Use `--max-usd` set to whatever is left.
   - Do the `kill -9` live 45–60 minutes in, then resume without `--new`. Record the before/after ledger
     line counts and spend.
   - Post the start time and the PID in `team/lane-b.md`.
5. **Specs for Tirion.** claude3 runs them on the Windows PC with the same Tirion setup as lane A, holding
   the Tirion lock, in its own worktree:
   - `30-judge-replay`: `brownout replay [--kill-at <stage>]` runs the night loop against recorded
     fixtures and local fake GitHub, SonarQube and model servers (start from `test/fakes/*` and
     `test/fixtures/runNightChild.ts`). It needs no keys and no forks. It kills the child with SIGKILL at
     the stage you name, resumes, and prints a diff: duplicate PRs 0, double spend $0, stages skipped.
     Also add `npm run judge:kill-test`. **This is the test that judges run themselves.**
   - `31-live-drill`: the user prefers a **real** drill over a simulated one. `brownout drill --repo
     <fork> --to <label>` takes the attack patches in `test/adversarial/MaliciousFakeAgent.ts` (test
     edits, weakened assertions, workflow edits, secrets access, and so on) and opens each as a real
     draft PR into `ready/<label>` on a fork that has `ready-setup`. Each PR gets title prefix
     `[DRILL]` and the `brownout-drill` label. Then it runs the real `verify` and `guard` on each, so
     real GitHub Actions, the real SonarQube gate and the real ruleset decide. It records, per attack,
     the checks that blocked it, the `brownout/guard` status, and whether GitHub ever allowed a merge;
     the answer must be no. It writes `evidence/guard-matrix.json` with `kind: "drill"`, then closes
     the PRs. It uses no model money: the attacks are fixed patches, and no Tirion runs. Before the
     first live drill, show the user the list of PRs it will open, and wait for a yes.
   - A simulated version (the attacks through the Guard in-process, no GitHub) stays in the tests as a
     fallback and for the judge replay.
6. After the night: commit `runs/`, and tell lane A to run `evidence`.

### Lane C: claude5, Windows PC: product identity, UI/UX pack, evidence site, video, README draft

Owns `brand/**`, `site/**`, `video/**`, `docs/demo/**`, the README draft (`docs/demo/README-draft.md`),
and prompt `40-report-theme`. Lane C needs no money, no Linux and no Tirion, so it can start at once.
It shares the PC: keep the site and video previews light, and don't render video while a Tirion lock
exists.

Use these skills:
- `frontend-design` or `hallmark` for direction, and `unslop` to check;
- `dataviz` for every chart, table and stat tile;
- the `hyperframes` skills for the video;
- the 21st `check` tool on the site code.

The **UI/UX pack** (section 5) comes first. The rest follows from it.

## 4. Timeline (IST)

| When | Lane A (claude) | Lane B (claude3) | Lane C (claude5) |
|---|---|---|---|
| Dec 22, now → +2h | spec 15; evidence schema; ask Gemini if needed | fleet research; propose forks | brand directions → the user picks one |
| +2h → +5h | 15 merged; specs 16, 17 | fork and canary new targets (after a yes); replay spec 30 | brand pack v1; site skeleton on sample data marked SAMPLE |
| evening | 18 if time; merges | guard re-run on PR #8 (free); paid fixes (ask); **start the night** | storyboard; video kit; README draft |
| night → Dec 23 morning | 19 evidence | night running; kill -9 at 45–60 min; spec 31 | site sections for each evidence file |
| Dec 23 morning | run `evidence` on the real runs; merge the README | stop the night; commit `runs/` | swap in the real evidence; record and cut the video |
| Dec 23 afternoon | final gate check on `main`; submission checklist | judge replay on a fresh clone, as a judge would | video ≤ 3:00 final; social card |
| Dec 23 by 20:00 | **the user:** feedback form, submit | | |

If the night can't start by Dec 23 about 08:00 IST, a 6-hour log no longer fits comfortably before the
deadline. Lane B tells the user at once.

## 5. The UI/UX pack: product identity (lane C)

**Why it matters.** The video is worth 10 points, and every other line is judged through what the judges
see. One look across the README, report, site and video makes Brownout feel like a product, not a script.

**Concept.** A brownout is a dip in voltage before a blackout. GitHub also uses the word for the
scheduled failures it runs before removing an image. So the identity is about the warning before the
outage, fixed overnight.

**Name check (2026-12-22, a Sonnet researcher): keep "Brownout", with a qualifier.**
- No product, company or notable repo in dev tools or CI uses the name. No BROWNOUT trademark turned up
  in software classes; that was a web search, not a USPTO or EUIPO search.
- The npm name `brownout` is taken by an unrelated circuit simulator (since 2026-12-07). Never publish
  under the bare name. If we ever publish, use `brownout-ci` (check it first) or a scoped name.
- "Brownout" is also GitHub's and npm's word for scheduled deprecation failures, and an academic
  cloud-resilience term (Klein et al., ICSE 2014). That helps the story, but it makes the bare word
  ambiguous in search.
- So the identity always pairs the name with a descriptor: **"Brownout CI"** as the wordmark or
  lockup, and the line **"Test your CI against the next runner image"**. Don't use GitHub's, SonarQube's,
  Tirion's or Omega's logos as part of our mark; name them in text.

Lane C proposes **three directions** (a mark, colours, type and a sample
screen), as a published artifact or an image. The user picks one.

A starting direction, which the user can change:
- colours: a dark night background, an amber sag colour for "brownout", a warm lamp colour for
  "ready", and pass and fail colours;
- type: IBM Plex Sans and IBM Plex Mono (open licence);
- tone: plain, factual, numbers first. No emoji labels, no gradient text, no "AI-powered".

Deliverables in `brand/`:
1. `BRAND.md`: name, one-line pitch, voice rules, do/don't examples, and how to show drills.
2. Logo: `logo.svg`, `logo-mono.svg`, `mark.svg`, `favicon.svg`, and a 1280×640 GitHub social preview.
3. `tokens.css` and `tokens.json`: colour, type scale, spacing, radius, and the colour for each state. Test
   contrast with the `dataviz` validator, in light and dark.
4. **State language**, with an icon, colour and word for each: environment regression, code bug,
   healthy, quarantined, needs-human, Guard pending, Guard blocked, armed, merged into `ready/`, and drill.
5. **Agent colours** for the Omega crew: scout, canary, diagnoser, migrator (Tirion), verifier, Guard. The
   same colour is used in the timeline, the report and the video.
6. Components, as static HTML/CSS in `brand/components.html`:
   - the 24.04 ↔ 26.04 job row;
   - the **two-keys** card (SonarQube + Guard → GitHub merges);
   - the Omega handoff timeline lane;
   - the guard-matrix cell;
   - the provenance row;
   - the cost meter;
   - the kill/resume diff.

Applied in this order:
1. **Evidence site** (`site/index.html`, static, no build step). It reads `evidence/*.json` only, with
   one section per file in section 6 and a link from every number to its source run file.
   **Hosting: Google Cloud, not GitHub Pages** (decided by the user: the account's existing Pages site
   for another project must stay). Lane C keeps the site a plain folder of static files, and writes
   `site/DEPLOY.md` covering the two simplest options: a public Cloud Storage bucket with website
   settings, or Firebase Hosting. The user owns the Google Cloud project, so the user creates it, signs
   in and approves billing. Deploying publishes the site, so ask the user before every deploy. No project
   ids, bucket names or account details go into the repo.
2. **Video kit** (`video/`): title card, lower thirds, the agent legend, and number call-outs, all in
   the brand.
3. **Video** (≤ 3:00, HyperFrames, real footage and real data only):
   - 0:00–0:25: the hook: GitHub's changelog line, then a real red 26.04 log;
   - 0:25–0:55: Tirion building Brownout: a real spec, the diff, SonarQube red → green from this repo's
     history;
   - 0:55–1:40: the Omega crew on two regression classes: the timeline from `timeline.json`;
   - 1:40–2:15: the Guard: the drill matrix (labelled), then pending → armed → GitHub merges into
     `ready/`, with provenance;
   - 2:15–2:45: an uncut `kill -9` and resume, with the diff;
   - 2:45–3:00: the morning report, total spend, and the replay command.
4. **README draft:** the one-glance lines, the evidence tables (generated by lane A), the replay
   command, honest limits, and Lightning's quarantine mentioned once.
5. **Report theme spec** (`prompts/40-report-theme.md`) for Tirion: tokens only, no change to escaping
   in `src/report/render.ts`.

Until real evidence exists, build against `site/fixtures/sample-*.json`. Every sample screen shows a
visible SAMPLE watermark. The sample files are deleted before the site is used in the video.

## 6. Evidence contract (lane A writes it out in `docs/evidence-schema.md`)

`brownout evidence` writes `evidence/`. Every record has `kind: "real" | "drill"` and `source`, which
points to the `runs/` file, and the ledger line where there is one.

| File | Content |
|---|---|
| `summary.json` | the run window (start, end, hours); repo counts by state; fixes opened, green on both images, gate passed, guard passed, armed, merged into `ready/`; guard blocks (real and drill); kills and duplicate PRs; double spend; total spend |
| `matrix.json` | one row per repo and job: 24.04 result, 26.04 result, cause, regression class |
| `timeline.json` | Omega events: time, workflow, stage, `checkpointId`, repo, handoff from → to |
| `provenance.json` | per fix: PR, fix sha, `expectedHeadOid`, merge commit, merged at, checks at merge with the app id |
| `guard-matrix.json` | attack → the checks that blocked it → the verdict (lane B, `kind: "drill"`) |
| `sonar.json` | red → green cases: where (this repo or a target), PR, rules, issues and gate before and after |
| `kill-test.json` | kill time, stage, resume time, ledger lines before and after, duplicate PRs, double spend |
| `tirion-audit.json` | spec → Tirion commit → gate result → failing rules → fix commit |
| `cost.json` | spend per run and model, against the cap |

## 7. Decisions (the user, 2026-12-22)

1. **Machines:** all three sessions run on the same Windows PC. claude3 drives the Linux laptop by Remote
   Control. All Tirion builds run on the Windows PC with the same setup, one at a time.
2. **Budget:** spend what is left of the prepaid key (about $4.97) first; the user adds more if needed.
   Ask before each paid run.
3. **Forks:** lane B may fork new targets. It asks Gemini which ones make the best evidence, and tells
   the user what it forked. SonarQube imports and app access still need the user.
4. **Drills:** labelled drills are allowed, and a **real** drill is preferred: real PRs, real CI, the
   real gate and the real ruleset (spec 31).
5. **Night:** Dec 22 evening to Dec 23 morning, after specs 15–17 are merged.
6. **Name:** keep "Brownout", checked for conflicts (section 5): use the descriptor "Brownout CI", and
   never publish to npm under the bare name.
7. **Evidence site:** hosted on Google Cloud, not GitHub Pages.

Still open: the upstream PR. Both Gemini reviews advise dropping it; it stays dropped unless the user
says otherwise.
