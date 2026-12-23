# Final handoff to lane C (23 December, 18:40 IST)

**The user's decision:** only two sessions run now, lane B and lane C. Lanes A and D are closed.
- **Lane B** makes the final video, with Gemini Neon's review. Files: `video/**`, branch `b/video`.
- **Lane C** does everything else for the submission. You take over lane A's files (`README.md`, `docs/`, `evidence/`, `.env.example`)
  **and the merging of `main`**. Lane B does not merge.
- **Deadline 23:59 IST. Aim to have everything ready by 21:30.** No new `src/` work, no paid runs, no second night.

This file is public: no keys, emails, account details or local paths here or in your commits.

## 1. Merge what is ready (about 15 minutes)

Rule: fast-forward only, after CI **and** SonarQube are green on that exact commit, checked with an explicit `if`, not with `set -e`.
Check the gate on `main` after every push.

1. **#68** (`b/live-drill-runs`, `96f03a5`): green, fast-forwards `main`. It contains #67, so this one push merges both.
2. **#64** (`c/site-pitch`, yours): merge the new `main` in, update the counts and texts of section 3 in the same push, then merge on green.

## 2. Generate the evidence again

On a new branch, after #68 is on `main`:
`npm run build && node dist/cli.js evidence --runs runs --out evidence`

- Expected change: `guardBlocks.drill` 0 to 9. In my trial, repos, fixes, kill test and spend stayed the same. If anything else moves, stop and look.
- Don't quote `window.hours` (10.8) or `capUsd` (9.93) anywhere: they mix several runs.

## 3. README and page

- **Wrong after #68, must change.** README, Limits: "The attack tests run in this repository's test suite. They have not been run as
  live pull requests." Use instead: "**The live drill ran on one fork.** On 23 December nine attacks were opened as real pull requests on
  quote-selection. The Guard blocked all nine, none was merged, and all are closed (`runs/2026-12-23/drill-KaustubhUp025-quote-selection-1ea6944.json`)."
- Always label it `drill`. Don't write that *only* the Guard stopped all nine: on four of them jobs failed too.
- **Add the commands:** `drill` (dry run without `--yes`), and `BROWNOUT_CONFIG` to name another target list.
- **AI tools, required by the rules' FAQ:** the README must list the other AI tools: Claude Code (specs, checking, docs, page and video),
  Gemini (reviews), ElevenLabs (the video's voice). Tirion stays named as the main build tool.
- **Counts on the page:** count prompt files and "built by Tirion" commits once more on the final `main`.
- **`docs/HANDOFF.md` is out of date** and the page links it for the Guard's blind spots. It still says removed dependencies are not
  noticed; they are blocked since #57. Correct those lines, or link the README's limits.
- **The video link:** put it at the top of the README and on the page as soon as the user has uploaded it. Lane B posts the file name.
- **GitHub description:** it says "tomorrow's runner images", but 26.04 is already the default. Propose a new text and topics; the user decides.
- **Known, not repaired:** `night --help` tries to start a night instead of printing help.

## 4. Host the page

The user chose Google Cloud, not GitHub Pages. The user signs in and approves the deploy. If it isn't done by 21:00, submit without it:
a page is not a requirement.

## 5. Last checks, on the final `main`

1. **Fresh clone, following only the README:** `npm ci`, `npm run build`, `node dist/cli.js doctor`, `npm run judge:kill-test`, `npm run judge:guard`. The judges
   run the kill test themselves.
2. **Links in a private window:** repo, SonarQube project (`https://sonarcloud.io/project/overview?id=KaustubhUp025_brownout`), page, video.
   All must open without signing in.
3. **No secrets:** scan the tree and the history once more.
4. **The night log** is `runs/2026-12-22/night-20261222T142613Z-4597.jsonl`, planned 7 hours, alive 6 h 11 min by its own report.
   Describe it by what the log shows. Never call it unbroken or untouched.

## 6. What only the user can do; prepare it for them

- **Submission** on the WeMakeDevs project page: repo, SonarQube link, video link, feedback form. The run log is in the repo.
- **Feedback form on Tirion and Omega** (required): what worked, what broke, what is missing. Draft the answers from facts in `docs/HANDOFF.md`
  sections 4 and 5 and the lane notes, in the user's voice, for the user to correct.
- **Optional prizes:** a post on **both** X and LinkedIn that says it is for Night Shift and tags the three organisers (X: @SonarSource, @FutureAGI_,
  @WeMakeDevs), live before the deadline with both links in the submission. Draft both; the user posts. Best Morning Report is
  judged from the report and the video. Starring the Omega repo enters a draw.
- Lane C sends, posts and submits nothing without the user's yes.

## 7. Keep out of each other's way

- Post in `team/lane-c.md`; lane B posts in `team/lane-b.md`.
- The PC is short of memory. Lane B renders between about 19:30 and 21:00: please run no full test suite then without a note first.
- Leave open: the old draft pull requests on the forks, until after judging.
