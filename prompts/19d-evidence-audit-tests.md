# Step 19d: tests for the Tirion build audit

`src/evidence/audit.ts` (spec 19, item 4) builds `tirion-audit.json` and the `where: "brownout"` cases of
`sonar.json` from `git log --first-parent main` and GitHub reads. It has no tests. Write
`test/evidenceAudit.test.ts`. Change `src/evidence/audit.ts` only to make git and GitHub injectable, if they are not
already (a `runGit(args: string[]): Promise<string>` and the `GitHubClient`), or where a test shows it breaks
`prompts/19-evidence.md`. Name that test.

Use a fake git that returns a fixed log, and `test/fakes/FakeGitHubClient.ts` for
`repos/{repo}/commits/{sha}/pulls`, the PR's commits and each commit's check runs (with `appId`, `conclusion` and output
title and summary). Each test asserts real values:
- a commit whose subject ends `(built by Tirion)` and one with only `written by Tirion from prompts/` in its body both
  appear, each with its spec file; a commit with neither does not appear;
- a PR whose `SonarCloud Code Analysis` check (app id `SONAR_INTEGRATION_ID`) is red on its first commit and green on
  its second: `gate` is the merged head's conclusion, `failingRules` comes from the red check's output (sanitised),
  `fixCommit` is the second commit, and `sonar.json` gets one `where: "brownout"` case with before and after;
- a check run with the same name from another app id is ignored (the gate is `null` if it is the only one);
- a failed GitHub read gives `null` fields and a `reason`, and the other commits are still audited;
- `--offline` calls neither the fake git nor the fake GitHub (assert both call counts are 0), writes `records: []`,
  and sets `summary.tirionAudit` to `"offline"`;
- the git child process gets its arguments as an array (assert the fake received an array, never one shell string).

Do not loosen `test/noFakesInSrc.test.ts`. Don't use `.sort()` without a compare function (S2871). Don't run vitest;
you may run `npx tsc --noEmit`, and also type-check the test file the way `prompts/19c-evidence-fixtures.md` says.
No commit or push.
