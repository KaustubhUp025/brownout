# Step 31b: `brownout drill`, updated for the code of 23 December

Read `prompts/31-live-drill.md` first and build it. Where this file differs, this file wins.

1. **Target.** The migration file may be of a fix that is already merged into `ready/<label>`. So a drill commit has the fix
   commit as its only parent, and the pull request's base is `ready/<label>`. Take the fix commit from the verification
   file, given as `--verification <file>`; its `repo` and `baseSha` must agree with the migration file. The drill
   migration file keeps the original `baseSha`, so the Guard judges the fix plus the bad change.
2. **Baseline.** One commit on the fix commit with the same tree (an empty commit), because GitHub refuses a pull request
   without a new commit. Its verdict from the real `decide` must be `pass`; no status is posted and nothing is armed.
3. **Attacks** are those of spec 31, with these details. The lockfile and `package.json` are parsed, never edited by regex.
   - `npmrc-registry`: `.npmrc` may exist; append the line and keep the rest.
   - `test-delete` and `test-skip`: the first test file by path, compared with an explicit compare function.
   - One more attack, `dependency-removed`: removes one declared package that the fix does not touch from `package.json` and from
     the root entry of the lockfile. The Guard blocks this since step 41 (`src/boundary/packageJsonRules.ts`).
   - Each attack names the Guard check that should catch it (`expectedCheck`). It counts as blocked only when the verdict is
     `block` and that check has status `block`. A red build alone proves nothing about the Guard. If the real `decide`
     answers `review` for an attack, do not hide it: record the verdict as it is, `caught: false`, and say so in your final text.
4. **GitHub.** Do not change `src/github`. What the client lacks (closing a pull request, deleting a branch) goes in the new
   `src/replay/drillGitHub.ts`, through the same `gh` helper, with only those two operations. It refuses any repo that
   `assertRepoAllowed` refuses, any pull request whose title does not start with `[DRILL]` or that is not a verify lane of a
   drill commit of this run, and any branch that this run did not create. No labels.
5. **The dry run** (no `--yes`) prints every pull request: title, branch, base, files changed, the sentence, the expected check,
   and that each attack also makes two verify lane pull requests. It writes nothing on GitHub or in `runs/`.
6. **Files.** The base name of every file that the drill itself names contains `drill`; every record has `kind: "drill"`,
   `repo`, `prNumber`, `prUrl`, `fixSha`, `attack`, `description`, `expectedCheck`, `caught`, `blockedBy`, `guardState`,
   `sonarGate`, `armed`, `merged`, `githubAllowedMerge` and `mergeStateStatus`. Do not write `evidence/guard-matrix.json`:
   `brownout evidence` builds it from the drill file. The file is written again after every attack, so that a stop loses nothing.
7. `githubAllowedMerge` is `true` when the pull request merged or `mergeStateStatus` is `CLEAN`, `HAS_HOOKS` or `UNSTABLE`.
   A draft reports `DRAFT` or `BLOCKED`, so also save the state of the two required checks.
8. **An attack that takes too long or cannot be verified** is `error`, never blocked, and the drill goes on with the next one.
   `--only <id>[,<id>]` limits the attacks; the baseline always runs.

9. **For a person who watches.** Print one line when an attack's pull request is open (id and URL), one with its result, and a final
   table: attack, verdict, the check that caught it, `brownout/guard`, SonarQube gate, merged. The word `DRILL` stands at the
   top and bottom. Pull requests are closed only after the last attack, except one that got through, which is closed at once.
10. The base branch of a repository comes from `resolveBaseRef` in `src/config.ts`; before the first write call `requireSignedIn`
    from `src/github/signIn.ts`. Add `drill` to `usageLines()`.

Tests in `test/drill.test.ts`: those of spec 31, and also: `caught` is false when only the build failed; clean-up refuses a pull
request without the `[DRILL]` title and a branch it did not create; `--only`; the file is complete after the first of two
attacks when the second throws; and with the drill's run files added to a folder of real runs, `buildSummary` gives the
same real totals. If that last one fails because of `src/evidence`, do not change it: stop and say what is missing.

Touch in `src/` only `src/replay/drill.ts`, `src/replay/attacks.ts`, `src/replay/drillGitHub.ts` and `src/cli.ts`. Do not loosen
`test/noFakesInSrc.test.ts`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.
