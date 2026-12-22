# Step 30e: two SonarQube findings in `src/replay`

Change only `src/replay/remote.ts`, `src/replay/world.ts` and `test/replay.test.ts`. A small step: read those parts and edit.

1. **S4036, `gitRaw` in `remote.ts`** starts `git` by its bare name, so what runs depends on `PATH` order, on relative
   `PATH` entries and, on Windows, on the current folder. Add an exported `findGit(env = process.env): string` that goes
   through the `PATH` entries in order (on Windows the variable may be called `Path`), skips every entry that is empty or
   not absolute, and returns the first absolute path of an existing regular file: `git.exe` on Windows, `git` elsewhere,
   where it must also be executable. Throw "git was not found in PATH" when there is none. `gitRaw` starts that absolute
   path; look it up once and keep it. No fixed install folders, no shell, no `where` or `which`.
2. **S8786, the `/compare/` route in `world.ts`**: `(.+?)\.\.\.(.+)` backtracks. Brownout only sends full commit SHAs
   there, so use `([0-9a-f]{40})\.\.\.([0-9a-f]{40})`. Anything else is an unknown endpoint, as the others are.

Tests: `findGit` skips an empty entry, `.` and a relative folder that holds a file named like git, and takes the first
absolute one; it throws when nothing is found; `GET /compare/<sha>...<sha>` answers with the changed file, and with a
branch name instead of a SHA it answers 501. Do not add a suppression comment for SonarQube. Do not loosen a test. Do
not run vitest; you may run `npx tsc --noEmit`. No commit or push.
