# Step 19e: the Tirion audit reads GitHub's main, not the local branch

`src/evidence/audit.ts` runs `git log --first-parent main`. On the machine that merges, local `main` is never
updated: main is moved by pushing a SHA to `origin`. Local `main` here is `1f6a001`, days behind GitHub's `359d519`,
so the first online run left specs 15 to 20 out of `tirion-audit.json` without any sign that something was missing.

1. Read the head SHA of the repo's default branch from GitHub (`repos/{repo}` gives `default_branch`, then
   `repos/{repo}/branches/{branch}` gives `commit.sha`) and run `git log --first-parent <that sha>` instead of `main`.
2. If that SHA is not in the local repository (`git cat-file -e <sha>^{commit}` fails), don't fetch and don't fall back
   to a local branch: set `summary.tirionAudit` to `failed: main <sha7> is not in the local repository; run git fetch`
   and write `records: []`.
3. Record the audited SHA as `auditedMain` in `tirion-audit.json`'s envelope (`generatedFrom.auditedMain`), and add it
   to `docs/evidence-schema.md`.

Tests in `test/evidenceAudit.test.ts`, asserting real values:
- the fake GitHub client returns a default-branch head SHA, and the fake git receives
  `["log", "--first-parent", ..., <that sha>]`, never the word `main`;
- a stale local `main` does not matter: with a fake git whose `main` would give other commits, the audit lists the
  commits under GitHub's SHA;
- a SHA missing from the local repository gives the `failed: ...` summary, `records: []`, and no `log` call;
- update the existing tests that assert `log` ends in `main`.

Do not loosen `test/noFakesInSrc.test.ts`. Don't use `.sort()` without a compare function (S2871). Don't run vitest;
you may run `npx tsc --noEmit`, and type-check the test file the way `prompts/19c-evidence-fixtures.md` says.
No commit or push.
