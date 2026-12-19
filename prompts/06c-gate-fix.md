# Step 6c: SonarQube gate

The gate is red: rule S2871, sorting without a compare function, in `src/guard/decide.ts` lines 82, 91,
92, 280 and 281. Fix the code; do not suppress the rule.

1. Add one small helper that returns a sorted copy, comparing strings by code unit (`<` and `>`). Do
   not use `localeCompare`: the Guard must give the same answer on every machine. Use it in all five
   places. For lines 280 and 281, turn each dependency entry into one unambiguous string first, for
   example with `JSON.stringify`.
2. In the lines added for `verify` in `src/cli.ts` (449 to 451), use `Number.parseInt`.

Behaviour must not change. Add a Guard test showing that the same jobs in a different order on the two
images still pass.

Run `npm run build` and `npx vitest run test/guard.test.ts` once each, then stop. Do not commit or push.