# Step 14c: fix one test regex

In `test/noFakesInSrc.test.ts`, the test "the only GraphQL mutations in src/github/gh.ts are ..." uses
`/\bmutation\b[^{]*\{\s*(\w+)/g`, which also matches the TypeScript variable `mutation` (for example
`mutation, { id`), so it finds four names instead of two. Match only the GraphQL keyword inside a string literal:
a `mutation` preceded by a quote character and followed by an optional operation name or variables before `{`.
Keep the expected list exactly as it is. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
