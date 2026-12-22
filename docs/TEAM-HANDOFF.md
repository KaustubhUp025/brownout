# Brownout: team handoff for three Claude sessions

Written 2026-12-22. Deadline: **Wed 2026-12-23 23:59 IST**. This file is public, so keep keys, account
details, emails and local paths out of it.

Three Claude sessions work in parallel, each on its own Claude Pro account. They are called **claude**,
**claude3** and **claude5**. Each session reads this file and `docs/HANDOFF.md` sections 1, 2, 4 and 5
(the rules, money, how to run Tirion, and lessons) before doing anything. Where the two files disagree,
this file wins for the split of work, and `HANDOFF.md` section 1 wins for the rules.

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
5. **Money.** Only lane B (the Linux laptop) runs anything that spends API money: `migrate`,
   `remediate`, and `night` with a budget. Ask the user before every paid run and report what it cost.
   Never set or use `ANTHROPIC_API_KEY`. The keys stay in their files on Linux and are read inline per
   command, as in the Linux commands of `docs/HANDOFF.md`. Never print them.
6. **Honesty.** Every number shown to judges comes from `runs/` or `evidence/`. Never type one in by
   hand.
   - A drill (for example the MaliciousFakeAgent attacks) is labelled `drill` everywhere: data, report,
     site, video.
   - Never force a red SonarQube gate and present it as real. Real red→green examples come from this
     repo's own PR history or from a gate that really fails during the night.
7. **Never touch upstream repos.** Work only on the `KaustubhUp025/*` forks. Ask the user before
   forking, importing into SonarQube, or changing any setting.
8. **Gemini.** Use it only from the session that has Claude in Chrome (claude, on the Windows laptop).
   Other lanes put Gemini questions in their status file.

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

### Lane A: claude, Windows laptop: core builds, integration, `main`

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

**8 GB RAM:** one Tirion run at a time. Don't run vitest while Tirion is running.

### Lane B: claude3, Linux laptop: real runs, the night, the fleet, the judge replay

Owns:
- `brownout.config.json` and `runs/**`;
- `src/replay/**` (new), `test/replay*`, and `test/adversarial/**` (the export part).

The user approves every paid run in this session, on Linux. An approval relayed from another session does
not count.

Work, in order:
1. **Fleet research (free).** Run a `sonnet-researcher` agent on two questions:
   - What did the runner-images ubuntu-26.04 release remove or change? Apt packages, Python, OpenSSL,
     glibc, Node, browsers.
   - Which active public repos break on 26.04 for a reason that **isn't Playwright**?

   Propose 2–6 forks to the user. Fork only after the user says yes, then `canary` each, then
   `diagnose`. If one is a real environment regression, ask the user to add the SonarQube app access and
   the SonarQube import, then run `ready-setup`. This gives a second regression class.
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
5. **Specs for Tirion, run on Linux with claude3's own plan:**
   - `30-judge-replay`: `brownout replay [--kill-at <stage>]` runs the night loop against recorded
     fixtures and local fake GitHub, SonarQube and model servers (start from `test/fakes/*` and
     `test/fixtures/runNightChild.ts`). It needs no keys and no forks. It kills the child with SIGKILL at
     the stage you name, resumes, and prints a diff: duplicate PRs 0, double spend $0, stages skipped.
     Also add `npm run judge:kill-test`. **This is the test that judges run themselves.**
   - `31-guard-matrix`: run every attack in `test/adversarial/MaliciousFakeAgent.ts` through the real
     Guard and write `evidence/guard-matrix.json` (each attack → the checks that blocked it → the verdict),
     with `kind: "drill"`.
6. After the night: commit `runs/`, and tell lane A to run `evidence`.

### Lane C: claude5, any machine: product identity, UI/UX pack, evidence site, video, README draft

Owns `brand/**`, `site/**`, `video/**`, `docs/demo/**`, the README draft (`docs/demo/README-draft.md`),
and prompt `40-report-theme`. Lane C needs no money, no Linux and no Tirion, so it can start at once.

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
outage, fixed overnight. Lane C proposes **three directions** (a mark, colours, type and a sample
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
   one section per file in section 6 and a link from every number to its source run file. Hosting on
   GitHub Pages changes a repository setting, so ask the user first. Until then, the README links the
   site file and screenshots.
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

## 7. Open questions for the user

The assumptions in brackets apply until the user answers.

1. Where does each account run? [claude on the Windows laptop with Chrome; claude3 on the Linux
   laptop; claude5 anywhere, with no Tirion and no money.]
2. Can claude3 run Tirion builds with its own plan on Linux? [Yes, so lane B builds specs 30 and 31 itself.]
3. Budget for more paid fixes, and the top-up amount. [Spend what is left, about $4.97, and ask before
   each run.]
4. More forks for a second, non-Playwright regression class. [Lane B proposes them; fork nothing until
   the user says yes.]
5. Labelled drills in the evidence and video. [Allowed, always labelled `drill`.]
6. Night slot. [Dec 22 evening to Dec 23 morning, after specs 15–17 are merged.]
7. Brand: keep the name "Brownout", and is there a preferred look? [Keep the name; lane C offers three
   directions.]
8. GitHub Pages for the evidence site. [Not until the user approves; the README links the file instead.]
9. The upstream PR. [Dropped, as both Gemini reviews advise, unless the user says to keep it.]
