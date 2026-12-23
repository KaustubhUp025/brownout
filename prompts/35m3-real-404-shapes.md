# Step 35m3: `explainFailure` must know the real error texts

Tried against GitHub: `explainFailure` in `src/cli.ts` matches only a text that starts with `HTTP 404: <url>`. The real ones differ:

- `scout --ref nope`: `workflow failed: step fetch_workflows: HTTP 404: https://api.github.com/repos/o/r/contents/.github/workflows?ref=nope`
- a repository without workflows: the same shape, with an existing ref.
- `canary --ref nope`: `Command failed: gh.exe api https://api.github.com/repos/o/r/commits/nope -i` + newline +
  `gh: No commit found for SHA: nope (HTTP 422)` + newline. On Linux the program is `gh`.

Find the `HTTP 404: <url>` anywhere in the text, and treat `No commit found for SHA` with `HTTP 422` as a failure that needs
the same two reads. Everything else of the helper stays: other errors keep their text without extra reads, a fake
`HTTP 404: no such repository` without a URL keeps its text, and the exit code is 1.

In `test/firstUse.test.ts` add one test for each of the three real texts above (the scout ones must pass through the real scout
workflow, thrown by the fake `listWorkflowFiles`), and for the 422 both `gh.exe` and `gh`. No existing assertion changes.
Touch only `src/cli.ts` and that test. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
