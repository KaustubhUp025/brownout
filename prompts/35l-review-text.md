# Step 35l: the pull request text for a fix that waits for a person on a `ready/` branch

A Guard verdict of `review` posts `brownout/guard` = failure, and the ruleset on `ready/*` requires that status without any
bypass. So "a person must review and merge this PR" asks for something GitHub refuses. Repair the text in
`src/migrator/prBody.ts` only. No change to the Guard, the status, the ruleset or the tiers.

1. When `isReadyBranch(prBase)` and the tier is `human-review`, or the recipe is `removed-npm-tool` with any tier, the sentence
   "Brownout never merges: a person must review and merge this PR." becomes, with the sanitized base in place of `<base>`:
   "Brownout never merges this, and GitHub will not merge it into `<base>` while the Merge Guard asks for a review. A person
   must decide, and can take the change into another branch."
   The base is in backticks; the text is one line. What stands around it (the bold "Attention" block with the tier reasons,
   or the italic "Tier: auto.") stays.
2. In the same case, the last line of the body ends after its first sentence ("The Verifier will run both runner images
   (...)."), because "Merge only after the SonarQube gate and the Brownout Merge Guard pass" contradicts 1.
3. Every other case keeps its text byte for byte: any base that is not `ready/`, tier `auto` on a `ready/` base for
   `npm-upgrade`, and any other tier.

Tests in `test/taskTexts.test.ts`, one per case: `removed-npm-tool` on `ready/ubuntu-26.04` with tier `auto` and with
`human-review`; `npm-upgrade` with `human-review` on `ready/ubuntu-26.04`; and the same three on `main` with the text of
today, the last line included. The two existing `it.each(["main", READY])` tests state the old text for READY, which this
step changes on purpose: move only their READY row to the new tests and keep the `main` row and its assertions.
Every other assertion stays as it is.

Touch no other file in `src/`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
