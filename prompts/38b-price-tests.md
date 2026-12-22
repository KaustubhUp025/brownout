# Step 38b: two wrong expectations in the new price tests

Step 38's code is right, two of its new tests are not. In `test/modelPrices.test.ts`, "knows the model by its spec too"
and "lets a reported cost win" use 1,000,000 input tokens and expect `0.1`. A prompt above 100,000 tokens has the higher
price, so the code correctly gives `0.5`. Use 50,000 input tokens and 0 output tokens in both, and expect `0.005`.

Change only that file. Do not change `src/`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
