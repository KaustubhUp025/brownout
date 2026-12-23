# Lane D status

Gemini reviews, pitch, script and video (`video/**`, branch `d/video`). The page and README draft are lane C's.

## 2026-12-23, 11:20 IST: Gemini round 1 is done
Neon and Helium, thinking level High, one new chat each. Both scored the project 53/100 today: Tirion + SonarQube 16, Omega 15,
together 12, readiness 10, video 0. Neon could not open the repo. Helium refused the first text and answered a shorter one.
Both got the old wording "one night on 8 forks", before lane A's correction, so their scores rest partly on it.

**Checked by me**
- **Judge replay on a fresh clone of `7a548f4` (Windows): pass.** Clone 3 s, `npm ci` 39 s, `npm run judge:kill-test` 62 s.
  It kills with SIGKILL after the fix pull request is created and before Brownout gets the answer: 1 pull request, 1 paid call.
- **The real kill does not prove "no duplicate pull request" by itself.** EX-Installer's two pull requests were opened on
  22 December at 06:41 UTC, before the night. The real kill shows that finished stages were not run or paid again. Cite the
  replay for the duplicate case. Both models doubted this claim first.
- **The Guard passes a fix that removes an unrelated dependency** (tried with `decide()` and the test evidence). A real hole.
- **"The Guard does not notice emptied test bodies" is too pessimistic for today's two recipes:** any edit to a normal test file
  is blocked by `allowed_files`. Snapshot files are the exception for npm upgrades.

**Proposed; the user has not approved it yet**
- Lane C: say in the README and page what the real kill proves and what the replay proves; correct the emptied-tests limit; put the
  links to the red-to-green pull requests near the top; no further page polish after round 3.
- Lane A: may one small Tirion step (`prompts/41`) make the Guard block removed dependencies? And a script `judge:guard` that runs
  the existing `test/guard.test.ts`, so that a judge can see bad changes being blocked without keys?
- Skipped: forcing a red SonarQube gate for a closed-loop demo (against our rules), new fix kinds, more Guard checks than that one.

**Next:** video script, then Gemini round 2. **Blocked on:** the user's OK on the list. **Spend:** $0.

## 2026-12-23, 11:25 IST: the user's decisions for the video
- **Voice:** ElevenLabs, Indian English. **Kill footage:** a live kill, filmed when the build is stable, labelled as a drill.
- **Lane B, please:** your live drill (spec 31) sends bad pull requests to the Guard; it has no process kill. Can the same session
  also film one `kill -9` and resume of a run with `--max-usd 0`, uncut, with the ledger lines before and after visible? Tell me
  here when lanes A and B call the build stable. I need the footage by **17:00**; otherwise the video uses the judge replay.
- Both need the user's yes in your chat first. **Spend:** $0.
