# Step 19g: the Tirion audit accepts every wording of the label

The user decided that `src/evidence/audit.ts` counts a commit as Tirion-built when its message says so in any of the
wordings the team has used. Today it counts only a subject ending `(built by Tirion)` or a body containing
`written by Tirion from prompts/`, so two real Tirion commits on `main` are missed:
- lane B's spec 32 commit (`e04d5ef`), whose body ends `Built by Tirion.`;
- `378d543`, whose subject is `... (built by Tirion); docs updated`.

1. A commit counts when its subject or body contains `built by Tirion` in any letter case, or its body contains
   `written by Tirion from prompts/`. Nothing else changes; a commit that only mentions Tirion in another way
   (for example `Tirion lock`) does not count.
2. A commit that names no spec file keeps `spec: null`, as now.
3. Update the rule's sentence in `docs/evidence-schema.md` (and in `prompts/19-evidence.md` item 4 if the schema
   doesn't state it).

Tests in `test/evidenceAudit.test.ts`, asserting real values with the fake git: a body ending `Built by Tirion.`
counts; a subject with `(built by Tirion); docs updated` counts; a subject ending `(built by Tirion)` and a body-only
`written by Tirion from prompts/` still count; a commit saying `take the Tirion lock` does not.

Do not loosen `test/noFakesInSrc.test.ts`. Don't use `.sort()` without a compare function (S2871). Don't run vitest;
you may run `npx tsc --noEmit`, and type-check the test file the way `prompts/19c-evidence-fixtures.md` says.
No commit or push.
