# Handoff: critique, repair and pitch (lane D)

Written 2026-12-23, 10:55 IST, by lane B. **Deadline: today, 23:59 IST. Aim to submit by 21:00.**
This file is public: no keys, emails, account details or local paths in it or in anything you commit.

## 1. Your job

Raise Brownout's chance of winning Night Shift, in this order:
1. Get the product critiqued by Gemini **Neon** and Gemini **Helium**, both with thinking level **High** (section 5).
2. Repair the bugs that a judge would notice (section 6).
3. Write the pitch and make the demo video, 3 minutes or less (section 7).
4. Design and build the web page (section 8).

**Update 11:20 IST:** claude5 (lane C) is active and has the web page and the README draft: PR #50. **Do not build a second
page.** Your part is the Gemini reviews, the pitch and the video; send your findings about the page to lane C. `evidence/` is on
`main` since #51.

## 2. Read first (about 10 minutes)

1. `docs/TEAM-HANDOFF.md`, sections 0, 1, 5 and 6 (goal, rules, page and video plan, evidence files).
2. `docs/HANDOFF.md`, sections 1, 2, 4 and 5 (rules, money, how to run Tirion, lessons).
3. On this `team` branch: the last entries of `lane-a.md` and `lane-b.md`.
4. `brand/BRAND.md` and `docs/evidence-schema.md`.

Both handoff documents are older than the night. For results, trust section 4 below and the run files.

## 3. Rules that are easy to break

- **Tirion writes everything in `src/` and `test/`.** You write a spec (`prompts/41-*.md` to `49-*.md`; 40 is
  reserved for the report theme), run Tirion, check the result and run the tests. Page, video, README and brand
  files you may write yourself. Commits built by Tirion end with `(built by Tirion)`.
- **Own worktree:** `git worktree add ../brownout-lane-d -b d/<topic> origin/main`. Never work in another lane's folder.
- **Only lane A merges `main`.** Push a branch, open a PR, ask in `team/lane-d.md` (your own status file).
- **One PC with 8 GB:** one Tirion at a time through `tirion.lock` in the git common directory, no vitest or video
  render while it exists, and delete only your own lock.
- **Files owned by others:** ask lane A before changing `src/**` or `README.md`. Lane B owns `runs/**`,
  `brownout.config.json` and `src/replay/**`.
- **No paid runs.** Only lane B runs those, on the Linux laptop, each after the user's yes. Never set or use
  `ANTHROPIC_API_KEY`.
- **Ask the user before** deploying the page, uploading the video, submitting, changing any GitHub or SonarQube
  setting, closing PRs, or downloading files. The user enters passwords and codes and fills in the feedback form.
- **Honesty:** every number comes from `runs/` or `evidence/`. A drill is labelled drill, a replay is called a
  replay, sample data says SAMPLE. Never stage a failure and show it as real. Never touch the upstream repos.
- The user wants questions before large work, not silent assumptions. Ask them together, once, at the start.

## 4. The facts you may use

**Score weights:** Tirion + SonarQube 25, Omega 25, both together 20 (also the tie-break), real-world readiness 20,
video 10. Judges run the pull-the-plug test themselves for the finalists. The video must show Tirion building the
project, the agents at work, and the pull-the-plug test.

**Framing:** `ubuntu-latest` has already moved from 24.04 to 26.04 (October to November 2026). Never call 26.04
"upcoming". Repos on `ubuntu-latest` are breaking now, and the next image change will come too.

**The night `20261222T142613Z-4597`** (run files in PR #49):

| Fact | Value |
|---|---|
| Planned / alive | 7 hours / 6 h 11 min; the laptop slept 43.5 minutes and the run went on by itself |
| Cycles | 12: 1 with work, 10 unchanged, 1 failed by a lost connection |
| Recovery | one deliberate `kill -9`, one resume |
| Broke only on 26.04 | 8 jobs in 5 of 8 forks, in comparisons made **before** the night |
| Spend | $0.007803 recorded, plus one model call without a recorded cost |

| Fork | Result |
|---|---|
| quote-selection | fixed by Tirion on the second attempt, all checks passed, merged by GitHub into `ready/ubuntu-26.04` (PR #3) |
| motion-render | fix **reused from an earlier, paused night**; the Guard blocked it (PR #3): a second `package.json` still pins the old Playwright, and one test now fails on both images |
| EX-Installer, dba-master, kiwi-js | handed to a person |
| apitap, crx-gcal-url-opener | one job in each fails on both images, so it was not judged; do not call them healthy |
| playwright | passes on both images |

dba-master and kiwi-js start from the commit before their owners' own fixes. Say so wherever they appear.

**Corrected 11:20 IST (found by lane A): the night did not run the eight comparisons itself.** Their GitHub Actions runs are
from 21 December (quote-selection, motion-render, apitap, crx-gcal-url-opener, playwright) and from the morning of 22 December
(EX-Installer, dba-master, kiwi-js); the night reused them. Really new in the night: quote-selection's fix, its tests, the
Guard pass and the merge; the block of motion-render; the diagnosis of the reused results; and 12 recheck runs.

**A correct summary:** "Brownout compared 8 forks on both images on 21 and 22 December and found jobs that break only on
ubuntu-26.04 in 5 of them. In the night of 22 December it got one fix merged into a ready branch after all checks passed,
blocked a second fix that came from an earlier run, and left three repos to a person; it survived a kill, a lost connection
and a sleeping laptop."

**Do not write:** "in one night on 8 forks", "7 hours continuous", "zero-touch", "fixes many kinds of breakage" (the one merged fix is a
Playwright upgrade), "under one cent in total", or "live catch" for dba-master.

**Strong material that is hardly shown:** Brownout itself was built by Tirion, and SonarQube
failed it at least six times before the repairs passed: PRs #1, #9, #11, #16, #21 (repaired in #22) and #40. The quality gate on `main` is OK today.
`npm run judge:kill-test` replays a kill and a resume without keys or forks.

## 5. The Gemini reviews

**How:** Claude in Chrome, the user's second signed-in Google account, your **own new tab and a new chat** for each
model. In the model menu, "Deeper analysis" is Neon and "Everyday help" is Helium; set "Thinking level" to High for
each and check the label before you send. Wait until the page has loaded, click the box, type the message as **one
paragraph**, then check that it was really sent. Close your tabs at the end.

**What to send:** public facts only (section 4, the weights, the repo link). No keys, account details or local paths.

- **Round 1, now, the same text to both:** "You are a strict judge of this hackathon. Here are the weights, the
  verified facts and the known limits. Score each line, name the evidence that is missing for it, and list the five
  changes with the most points per hour that fit into the hours left. Say what to cut. Do not flatter."
- **Round 2, the pitch:** send the video script, second by second. Ask which 20 seconds are weakest, what a judge
  still does not understand, and which claim they would doubt.
- **Round 3, the page:** send screenshots, desktop and phone. Ask what looks generic, what is unclear in the first
  five seconds, and what does not help the score. The user has to agree before any file is attached.

Sort every answer into **do / skip / wrong**, with a reason, and show the user the short list before a large change.
Where the two models disagree, check the code or the rules yourself. Gemini has made factual mistakes about our
numbers before. Its advice never overrides the user or the rules.

**Already decided, don't ask again:** no other long night, no more forks, no nested `package.json` support, no Python
pin recipe, no upstream PR.

## 6. Bugs and gaps found so far

Check each one in the code first. Suggested limit: no new `src/` work after 17:00.

| # | Problem | Suggestion |
|---|---|---|
| 1 | The README has no results, no limits and no picture | Top priority; draft in `docs/demo/README-draft.md`, lane A merges |
| 2 | `evidence/` was never generated | After PR #49 is merged, ask lane A to run `brownout evidence`; the page and README read from it |
| 3 | The committed night report was made with old code and has two wrong lines (repaired in #48) | Render it again from the same ledger with `brownout report --night <id>`; free; lane B owns the file |
| 4 | Outside the night, the base branch is wrong for targets that do not use the default branch: `migrate` falls back to `main`, `ready-setup` and `verify` use the default branch, although `brownout.config.json` has `baseRef` | A real bug, best candidate for one Tirion spec: read `baseRef` from the config or accept `--ref`. Not needed for the dba-master run |
| 5 | Every recheck leaves two draft PRs open; about 40 are open on the forks | Let Brownout close its own drafts after recording the result. Closing the existing ones needs the user's yes |
| 6 | The Guard is documented as not noticing removed dependencies or emptied test bodies | Check whether that is still true. If yes, name it as a limit; a change here is risky today |
| 7 | The docs recommend `systemd-inhibit` alone, which did not stop the laptop from sleeping | Add `gnome-session-inhibit --inhibit idle:suspend` |
| 8 | Only the root `package.json` and lockfile are read | Name it as a limit, with motion-render as the example |
| 9 | The GitHub description says "tomorrow's runner images"; there are no topics and no link | Propose a new text; the user decides |
| 10 | Nobody has tried the judge replay on a fresh clone since #42 to #48 | Clone, `npm ci`, `npm run judge:kill-test`, and time it, as a judge would |

The live drill (attack PRs that the Guard has to block) is specified in `prompts/31-live-drill.md` and not run. It
belongs to lane B, and the user has to see the PR list first. It would be the best proof that the Guard works.

## 7. The pitch and the video (3:00 at most)

**Core message to test with Gemini:** "Your code did not change. The machine under it did. Brownout finds what broke
overnight, has Tirion fix it, and lets nothing in without two keys: SonarQube and the Guard."

**Starting storyboard; improve it:**

| Time | Show | Scores for |
|---|---|---|
| 0:00–0:20 | the same commit, green on 24.04 and red on 26.04, from a real log | readiness |
| 0:20–0:50 | Tirion building Brownout: a spec, the diff, SonarQube red, then green | Tirion + SonarQube |
| 0:50–1:25 | the Omega crew during the night: handoffs and checkpoints from the ledger | Omega |
| 1:25–2:05 | two fixes, two answers: quote-selection merged, motion-render blocked (from an earlier night) | both together |
| 2:05–2:35 | `kill -9`, resume, no duplicate PR, nothing paid twice | Omega, readiness |
| 2:35–3:00 | the morning report, what a person still has to do, the replay command | readiness |

- Everything on screen is real footage or real data. No recording of the night's kill is known; ask the user. Otherwise
  record the judge replay and label it "replay", next to the real ledger lines of the night.
- Settle the script with Gemini and the user before rendering. Ask the user whether they speak it themselves or want a
  generated voice; the second one may cost credits.
- Use the `hyperframes` skills. Render when no Tirion lock exists, and start the final render by 18:00.

## 8. The web page

- Plain static files in `site/`, no build step. It reads `evidence/*.json`, and every number links to its source file.
- **Start from what the user chose:** `brand/concept/index.html`, the plug mark, `brand/tokens.css`. The user rejected
  an earlier version because it looked like a generic AI-made site and did not show the sponsors or the product.
- Tirion, SonarQube and Omega are named in the story itself. Their logos never go into ours, and Sonar's logo rules
  are strict: use text names.
- First screen: the problem, the two keys, and the night's result. Then, in order: the two images side by side, the
  Omega timeline, the merged and the blocked fix, Tirion building Brownout, the kill test, the limits, and how to run
  the replay.
- Skills: `hallmark` or `frontend-design`, `dataviz` for every chart or tile, `unslop` at the end. Check it at phone
  width, with the keyboard, and with reduced motion.
- Hosting: Google Cloud, not GitHub Pages (the user's decision). The user signs in and approves the deploy. If that
  takes too long, the page still works in the video and from the repo.

## 9. dba-master: Gemini Neon's answer (asked today, thinking level High)

**Question:** make `pre-fix` the fork's default branch and let Brownout write its own fix, or leave `main` alone and
let Brownout judge the owner's fix?

- **Neon's decision: switch to `pre-fix` and run it now, with a hard limit of 45 minutes.** Judging the owner's fix
  would show that the canary and the diagnosis work, but nothing about Tirion, SonarQube or the Guard.
- **Honest only if we say it plainly.** Its sentence: "To test a second failure class end-to-end, we replayed a
  historical regression on our dba-master fork by setting its default branch to pre-fix (the commit immediately before
  the maintainer's fix), because Brownout currently targets only the default branch."
- **Stop rule:** drop it if the setup takes more than 15 minutes, if any code change is needed, or if there is no Guard
  verdict after 45 minutes.
- **Lane B agrees**, with two additions. Also say that the owner chose TypeScript `~5.9` and Brownout proposes 7.0.2. And
  the best possible verdict is `review`, never a merge; one more case does not prove a general migration tool.
- The Guard cannot judge the owner's fix today: it needs a Brownout migration file and a fix PR.
- **Status 11:20 IST:** switched and set up. The first paid run ($0.004389) made the right change, but a Brownout bug threw it
  away (repair: PR #52). One second run follows; lane B stops at 12:15. Do not plan the video around it.

## 10. Timetable (IST)

| Until | Done |
|---|---|
| 11:45 | questions to the user, Gemini round 1, short list agreed |
| 14:00 | page with real evidence, README draft, script agreed |
| 17:00 | last `src/` repair merged; page finished; footage recorded |
| 19:30 | final video; Gemini rounds 2 and 3 done before the last cut |
| 21:00 | everything merged, gate green on `main`, links opened in a private window, submitted by the user |

**Submission needs:** the public repo, the SonarQube link with a green gate on `main`, the `runs/` log of 6 hours or
more, the video, and the feedback form (only the user can fill it in). Read the official rules page again before
submitting, and tell the user early about the form.
