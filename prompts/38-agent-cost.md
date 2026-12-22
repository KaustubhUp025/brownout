# Step 38: two small cost repairs

Independent of steps 33 to 37.

**You have about 9 minutes: write the first change within your first 8 requests.** Read `src/util/modelCall.ts`,
`src/night/cost.ts`, `src/migrator/taskTemplate.ts`, `src/evidence/nights.ts`, `src/evidence/summary.ts`, the cost parts
of `src/evidence/types.ts` and `src/report/facts.ts`, and the tests that you extend; little else is needed.

1. **One command at a time.** In the night of 2026-12-22 both paid fixes lost their first attempt as `permission_fail`,
   because the agent chained commands (`npm view "playwright" version && npm view ... && cat package.json && git status
   --short`). Each cost $0.002 to $0.003 and one attempt. In `src/migrator/taskTemplate.ts`, before the copy-ready
   commands, add: "Run one command at a time: a command with `&&`, `||`, `;` or `|` is refused and ends the run." The
   sandbox rules stay as they are. (This replaces the same sentence in point 3 of step 36.)
2. **A price for Brownout's own model calls.** `askModel` in `src/util/modelCall.ts` records tokens but no cost, so a
   report can only say "unknown". Add `src/config/modelPrices.ts` with the list price of the one model Brownout calls,
   `claude-haiku-5-5`, read on 2026-12-22 from https://platform.claude.com/docs/en/models/haiku-5-5/overview: for a
   prompt of up to 100,000 tokens $0.10 per million input tokens and $0.50 per million output tokens; above that $0.50
   and $2.50. When the provider reports a cost above 0, record it as today. Otherwise, when both token counts are whole
   numbers of 0 or more and the model has a price, record `listPriceUsd` and `priceSource` (the URL and the date). No
   price or no tokens: record neither. If the provider reports any cache read or cache write tokens above 0 (see Omega's
   usage type), record neither as well: this formula does not price them.
   `listPriceUsd` is calculated, not billed: `nightCost` keeps it out of `recordedUsd`, still counts the run as without a
   reported cost, and uses the assumed amount for the budget as today, so the budget stays on the safe side. The
   report and `brownout evidence` show it as "calculated from tokens at list price", next to the reported sum, never
   added to it without saying so. Old ledgers have no such field and give the same output as before.

3. **Evidence files** (lane A agreed). Each record of `cost.json` gets `listPriceUsd` and `priceSource` (a value or
   `null`), and `summary.json`'s `spend` gets `calculatedUsd`: the sum of `listPriceUsd` over the runs without a reported
   cost, `null` when there is none. It is never added to `totalUsd`. The Markdown tables label it "calculated from tokens
   at list price". Describe the three fields in `docs/evidence-schema.md`.

Tests: the task text has the sentence once; 4,829 input and 1,350 output tokens give $0.0011579; exactly 100,000 and
100,001 input tokens use the two price steps; a reported cost wins; an unknown model, missing or negative tokens give no
price; `nightCost` gives the same numbers with and without `listPriceUsd`; the report names it as calculated;
cache tokens give no price; `totalUsd` is the same with and without `listPriceUsd`, and `calculatedUsd` is separate.
No existing assertion may be loosened. An assertion on the exact task text may only get the new sentence.

Do not change the Guard, the sandbox or the budget rules. Give every `.sort()` a compare function (SonarQube S2871). Do
not loosen `test/noFakesInSrc.test.ts`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
