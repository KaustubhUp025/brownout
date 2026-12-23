# Step 44: the report starts with one screen a busy engineer reads

Today the reader meets the same outcome up to five times before the useful part. The user approved a new design: one short first page, then
all of today's evidence below it. In the HTML file the evidence is closed until the reader opens it. Nothing is lost from the evidence.

## 1. New file `src/report/firstPage.ts`: pure, data only, no HTML, no escaping
`firstPage(facts: ReportFacts): FirstPage`. Every value comes from the facts. One small function per rule (SonarQube cognitive complexity).

```ts
export interface PageRow { repo: string; status: string; tone: "pass" | "block" | "review" | "quiet"; what: string; next?: Part[] }
export interface FirstPage {
  date: string; scope: string[]; sentence: string; warnings: string[];
  needsYou: PageRow[]; others: PageRow[]; run: string;
}
```
- `date`: `startedAt` as `22 December 2026` (UTC, month names from a fixed list, no locale); without it the night id.
- `scope`: `<n> repositories` (different repos in the results), and `<from> to <to>` of the first readable canary result; left out when absent.
- `repo` is the name without its owner. When one repo has several results, or two owners have the same name, use `owner/name at <sha7>`.
- `warnings`: `facts.problems`.
- `sentence`: `Good morning. 1 fix is merged. 4 repositories need you.` Singular and plural; `No fix is merged.`; `No repository needs you.`
  "Merged" counts only the rows with the status `Merged`. "Need you" counts the different repos in `needsYou`.
- `run`, one paragraph; a part with nothing to say is left out, except the time and the cost: `14:26 to 21:26 UTC, alive 6 h 11 min.` (no end:
  `Started 14:26 UTC, no recorded end, alive ...`) `Stopped once and resumed.` / `Stopped 2 times and resumed.` `1 round failed.`
  `7 stage failures.` `1 gap in the log of more than 10 minutes.` `1 job that passed before stopped passing.` `The budget was reached.`
  `Recorded cost $0.0078.` `1 run has no recorded cost.`

**One row per result.** The first rule that fits decides:

| Case | Where | status, tone | next |
|---|---|---|---|
| `fix.outcome` merged, Guard `pass`, `mergeHolds(fix)` | others | Merged, pass | none; `what` is `#<n> into <base>` with the link |
| merged otherwise | needsYou | Check the merge, block | `#<n> was merged, but not every proof holds.` |
| Guard `block` | needsYou | Blocked, block | `Do not merge #<n>: ` and the reason below |
| Guard `review` | needsYou | Your decision, review | `Review #<n> and decide.` |
| Guard `pass`, closed | needsYou | Closed, review | `#<n> was closed without a merge.` |
| Guard `pass`, not merged | needsYou | Not merged, review | `#<n> passed, but GitHub has not merged it yet.` or, not read: `#<n> passed; its merge state was not read.` |
| no verdict, regressed jobs, a fix pull request | needsYou | Not finished, review | `#<n> was not checked to the end.` |
| no verdict, regressed jobs, no pull request | needsYou | No fix, review | the suggestion below |
| canary result missing or unreadable | needsYou | No result, review | `The comparison has no readable result.` |
| no regressed job, every job `pass` | others | No regression, quiet | none; `what` is `every compared job passes on both images` |
| anything else | others | Not judged, quiet | none; `what` is `fails on both images` when every job that is not `pass` is `both-fail`, else `no clear result` |

- **Reason of a block:** when a failing check is `runs`, `jobs_success` or `regression_fixed`: `its tests still fail.` Otherwise
  `the Merge Guard blocked it (<ids of the failing checks>).` When `stages.migrate.reused` is true, write
  `Do not merge #<n>, a fix from an earlier run: ...`.
- **`what` in `needsYou`** comes from the diagnoses of the regressed jobs, each different sentence once, joined with a space:
  `os-support`: `<component> does not support <to>.`; `removed-tool`: `<tool> is no longer installed on <to>.` with the tool from the signature id
  `removed-tool-<tool>`, else the component; anything else: `Likely cause: <component> (<kind>).` and, when `method` is `llm`,
  ` Read from the log by a model.` No diagnosis or component `unknown`: `The cause is not known.` With more than one regressed job add ` <n> jobs.`
- **Suggestion for "No fix"**, always from data. Removed tool with a `run-step`: `Change <path>:<line> to npx --no-install <tool> (not tested).`, only
  when the existing rule of `exampleFor` in `forAPerson.ts` allows an example; export and reuse it. Removed tool whose `fixSurface` has only
  `npm-script` items and whose `reason` contains `does not declare`: `Add <component> to package.json (not tested).` Everything else:
  `Decide; there is no tested suggestion.`
- `#<n>` is a `Link` to `migrate.data.prUrl`, only when it starts with `https://github.com/`; otherwise plain text. Without a number: `the fix`.
- `needsYou` order: tone `block` first, then the order of the results. `others`: Merged, No regression, Not judged.

## 2. `document.ts`
`buildDocument(facts)` is the evidence only: exactly what it was before step 42, starting with the lead line. The `Good morning` heading and its
sentences leave the report; `morning.ts`, `morning-<night>.txt` and Slack stay as they are. New `pageBlocks(page: FirstPage): Block[]` for Markdown:
heading `Good morning`, the sentence, each warning as `warning`, heading `Needs you` with one item per row (`<repo>: <status>. <what> <next>`),
heading `The other repositories` in the same form, heading `About the run`, then heading `Full evidence`. An empty list has no heading.

## 3. `render.ts`: still the only place that escapes
`renderHtml(title, page, blocks)`. Every string goes through `escapeHtml`, every link through `safeUrl`. No JavaScript, no `style` attribute, no
network; keep the Content-Security-Policy line as it is. Structure:
`header.mast` (eyebrow `Brownout CI / Morning report`, `h1` date, `p.stamp` with the scope), `p.sum` with the sentence, `p.warning` per warning,
`h2` Needs you + `ul.act` (per row `div.who` with `strong` and `span.tag.<tone>`, then `p` what and `p.next`), `h2` The other repositories +
`dl.ok` (`dt` tag, `dd` repo and what), `h2` About the run + `p.run`, then `<details><summary>Full evidence: every job, log line, check and
time</summary><div class="evidence">` with today's blocks. The tone picks a class from a fixed map, never from data.
CSS in the one `STYLE` constant, for light, dark, phone (max 680px, one column) and print:
paper #f5f1ea, plate #fbf9f5, ink #0f0d0b, muted #5c5753, rule #cfc8bd, rust #b14420, pass #21763c, review #875800, block #be2323; dark: paper
#141210, plate #1c1917, ink #ebe6de, muted #a9a49e, rule #3a3530, rust #df784e, pass #75d78d, review #e9b452, block #ff7f6c. Body 15px/1.55
system-ui, main max-width 940px with 48px 40px padding; `h1` 28px and `.sum` 21px in Georgia, serif; `h2`, eyebrow and tags in uppercase monospace,
11 to 13px, letter-spaced; tags have a 1px border in their own colour. 2px ink line under the header and above `details`, 1px lines elsewhere; `.act li`
is a grid of 210px and 1fr. Square corners, no shadows, no gradients. `next` is bold. `summary` has a visible focus. Long words wrap.

## 4. `report.ts`
The Markdown is `pageBlocks` followed by `buildDocument`; the HTML gets the page and the document. File names stay.

## 5. Tests
New `test/firstPage.test.ts`: every row of the table; both block reasons; reused; each `what` rule; each suggestion, with a `run` line that is not
exactly `run: <tool>` giving no example; singular, plural and none in the sentence; `run` with and without an end; same name from two owners; order.
In the report tests: hostile repo names, components, reasons and paths (`<script>`, quotes, Markdown) stay text in both files; a `javascript:` or
foreign pull request address is no link; warnings are outside `<details>`; every block of `buildDocument` is in both files; the HTML has no
`<script`, ` style=` or `http:`. Change existing expectations only where the start of the report moved, and do not weaken any.

Do not loosen `test/noFakesInSrc.test.ts`. Give every `.sort()` a compare function (SonarQube S2871). Do not run vitest; you may run
`npx tsc --noEmit`. No commit or push.
