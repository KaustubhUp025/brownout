# Build step 1: scaffold, crash-safe store, Scout

Read `prompts/00-brief.md` first and follow it. Read the Omega cookbook recipe
`.reference/omega-cookbook/39-crash-safe-workflow/` (README.md and index.mjs) before writing the
store or workflow code.

## Deliver
1. **Scaffold.**
   - `package.json`: name `brownout`, `type: module`, engines node ≥ 22.18, bin `brownout`, and
     scripts `build`, `test`, `lint` (`tsc --noEmit` is fine for lint).
   - Also `tsconfig.json` (strict, NodeNext), `vitest`, `.gitignore` (node_modules, dist, `.env*`,
     `*.tmp`, `.reference/`, `.brownout-state/`) and a short `README.md`.
     The README says what Brownout is, says it is built with Tirion and runs on Omega, and gives
     usage for the commands below.
   - Install the dependencies: `@future-agi/omega-core@1.5.0`, `yaml`, `typescript`, `vitest`,
     `@types/node`.
2. **`src/store/`**
   - `checkpointStore.ts`:
     - `save(key, value)`: atomic JSON write (tmp file + rename) under a state directory
       (default `.brownout-state/`, overridable).
     - `load(key)` and `list()`.
     - `omegaCheckpointSaver(store, key)` returns an Omega `onEvent` handler that persists
       `workflow.checkpointed` events, as recipe 39 does.
   - `ledger.ts`: `Ledger` appends JSONL to `runs/<YYYY-MM-DD>/ledger.jsonl`, using the UTC date of
     the run's start. Each record is `{ ts, runId, step, event, data }`. Appends are synchronous so
     a crash never loses an acknowledged line.
3. **`src/github/gh.ts`.** A thin wrapper over the `gh` CLI (`execFile`, no shell) with
   `api(path)`, `readFile(repo, ref, path)` and `listWorkflowFiles(repo, ref)`. Tests use a fake
   implementing the same interface.
4. **`data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json`.**
   - A manifest built from `.reference/runner-images-14226.json`: the body of the official issue
     https://github.com/actions/runner-images/issues/14226.
   - It holds `from`, `to`, `sourceUrl`, and `changes[]`, each change being
     `{ component, kind: "upgraded"|"removed"|"default-changed"|"os", before?, after?, note? }`.
   - Include only changes that the issue text actually states.
   - Add one `os` entry for the OS itself (ubuntu 24.04 → 26.04). Tools that install OS packages or
     browsers for a specific distro are at risk from it.
5. **`src/scout/`**
   - `parseWorkflows.ts`: from workflow YAML text, extract per job:
     - `runsOn`, given as a string, an array, or a `${{ matrix.* }}` expression resolved against
       the matrix when that is possible; otherwise mark it unresolved.
     - `uses` actions with their refs.
     - `setup-*` inputs (node-version, python-version, ruby-version, java-version, go-version).
     - `run` commands.
   - `scoreRisk.ts`: deterministic rules that map a parsed job + a manifest to
     `{ job, label, risk: "high"|"medium"|"low"|"none", reasons[] }`. Each reason cites the manifest
     entry it matched. Rules (keep them in one table so they are easy to extend):
     - A job on `ubuntu-latest` or on the `from` label is in scope; others are `none`.
     - A `run` command that installs OS-coupled software (`playwright install --with-deps`,
       `apt-get`/`apt install`, `conda`, etc.) is `high`, citing the `os` entry, or a removed
       component when one matches.
     - A job relying on a removed tool (e.g. `conda`, `julia`, `fastlane`) without installing it is
       `high`.
     - A job using a runtime whose default changed, with no explicit `setup-*` version, is `medium`.
     - Explicitly pinned runtimes via `setup-*` are `low`.
   - `scout.ts`: `runScout({ repo, ref, gh, manifest })` returns the scored jobs, sorted by risk.
6. **Omega workflow `src/crew/scoutWorkflow.ts`**
   - `defineWorkflow` with `inputStep`, `toolStep`s (`fetch_workflows`, `load_manifest`,
     `score_jobs`), and `outputStep`, run by `AgentWorkflowRunner` with `omegaCheckpointSaver`.
   - Every step writes ledger lines. No LLM in this step.
7. **CLI `src/cli.ts`**
   - `brownout scout --repo <owner/name> [--ref main] [--manifest <file>]` runs the workflow, prints
     the ranked table and writes `runs/<date>/scout-<repo>.json`.
   - `brownout resume --run <runId>` resumes a checkpointed workflow.
8. **Tests (vitest)**
   - Parser and scorer against `test/fixtures/keep-a-changelog-ci.yml`. This is the real CI file of
     the MIT project olivierlacan/keep-a-changelog; add a fixture README crediting it.
     - **Expected:** job `axe` is `high` (Playwright `--with-deps` on an OS change). Job `test` is
       `low` (Ruby pinned through setup-ruby).
   - Store: an atomic write survives a simulated crash; the ledger appends in order.
   - A crash/resume test in the style of recipe 39: kill a child process mid-workflow, resume from
     the saved checkpoint, and assert that the completed steps did not run again.

## Done when
- `npm run build` and `npm test` pass.
- `npx tsx src/cli.ts scout --repo KaustubhUp025/keep-a-changelog` (or the built equivalent) works
  live through `gh`: it ranks `axe` high with reasons and writes a ledger and a scout JSON under
  `runs/`.
- End with a short summary: files created, test results, the live scout output, and anything you
  could not verify.

Do not commit or push; the operator reviews first.
