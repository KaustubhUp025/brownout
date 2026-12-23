# Step 42: the night report starts with a short "Good morning"

The report is complete but long and technical. It gets a short summary at the top that a person can read in 20 seconds or hear read
aloud. It is written as if the night crew is handing over: friendly, plain, honest. Every fact comes from `ReportFacts`.

1. **New file `src/report/morning.ts`**, pure: `export function morningLines(facts: ReportFacts): string[]`. One sentence per entry, in
   this order, and a sentence is left out when it has nothing to say. Use the singular for one. Repos are named without their owner.
   - Always: `Good morning. I looked after <n> repositories and was awake for <h> h <m> min.` The number is the count of different
     repos in `facts.results`; the time is `facts.aliveMs`. With no results: `Good morning. No repository has a result from this night.`
   - `facts.problems` not empty: `My log is incomplete, so check the warnings below before you trust this summary.`
   - Per fix with `fix.outcome === "merged"`: `The fix for <repo> passed SonarQube and the Merge Guard, and GitHub merged it into <base>.`
     Say it only when `headMatches` and `forkMainUnchanged` are both true and the Guard verdict is `pass`; otherwise
     `The fix for <repo> was merged into <base>, but that merge needs a look.`
   - Per Guard verdict `block`: `I kept the fix for <repo> out: the Merge Guard said no.`
   - Per Guard verdict `review`: `The fix for <repo> waits for your decision.`
   - Per Guard verdict `pass` that is not merged: `The fix for <repo> passed the Merge Guard but is not merged.`, or
     `... but I could not read whether it is merged.` when `fix` is absent or its outcome is `unknown`.
   - If a fix named above has `stages.migrate.reused`, that sentence ends with ` That fix came from an earlier run.`
   - Repos in the "For a person" section without a Guard verdict: `I could not fix <repo>, <repo> and <repo>; what broke is written
     down below.`
   - `facts.recheckRegressions` not empty: `<n> job(s) that passed before stopped passing.` with the right singular or plural.
   - `facts.resumes` above 0: `I was stopped once and carried on from my last saved step.`, or `I was stopped <n> times and ...`.
   - `facts.failedCycles` above 0: `<n> round(s) failed.` with the right singular or plural.
   - `facts.gaps` not empty: `My log is silent <n> time(s) for more than 10 minutes; the times are below.`
   - `facts.unchangedCycles` above 0: `<n> rounds found nothing new, so I did nothing twice.`
   - Always: `Recorded model cost: $<4 decimals>.`, and with unknown runs ` <n> run(s) have no recorded cost.`
   - Last, always: if `attentionLine(facts)` is `Nothing needs your attention.`: `Nothing needs you. Enjoy your coffee.` Otherwise:
     `Coffee first, then the list below.`
   Keep the functions small (SonarQube cognitive complexity), with one helper per group. Avoid a circular import: if `morning.ts`
   needs `attentionLine`, pass the text in as a second parameter instead of importing `document.ts`.
2. **`src/report/document.ts`:** `buildDocument` starts with a heading `Good morning` and one `text` block per sentence. After it, the
   document is exactly what it is today, starting with the lead line. The facts below stay complete: nothing moves up or is cut.
3. **A file to read aloud.** `writeReport` also writes `morning-<nightId>.txt` next to the report: the sentences, one per line, with a
   final newline. Clean each one with the same functions that `render.ts` uses for plain values (`hideLocalPaths`, `safeText`);
   export one small helper from `render.ts` for this instead of copying it. `Report` gets `morningFile`, and the command prints its path
   where it prints the other two.
4. **Slack:** `slackSummary` starts with these sentences, then its lines of today. They go through `slackLine` like the rest.
5. **Tests** in `test/report.test.ts` or a new `test/morning.test.ts`, with facts built the way the existing tests build them: a night with
   one merged, one blocked (reused) and three unfixed repos; a quiet night that ends with the coffee sentence; an incomplete ledger; a
   merge with a head that does not match; a review verdict; a merge state that could not be read; singular and plural; a repo name with
   Markdown and HTML characters is escaped in both files; the text file has the same sentences as the report. Update existing exact
   expectations only where the new heading or Slack lines come first; do not weaken any of them.

Do not loosen `test/noFakesInSrc.test.ts`. Give every `.sort()` a compare function (SonarQube S2871). Do not run vitest; you may run
`npx tsc --noEmit`. No commit or push.
