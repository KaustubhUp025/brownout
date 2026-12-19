# Step 7: harden the sandbox before the unattended run

Read `sandbox/`, `src/sandbox/`, `src/migrator/taskTemplate.ts` and `test/sandboxE2E.test.ts` first.

## Part 1: npm only does what we approved

Tirion's rule `NetCommand(npm install *)` also accepts flags such as `--ignore-scripts=false`,
`--registry=...` and `--prefix=...`, and specs that are URLs or git repositories. The command line
beats the `npm_config_ignore_scripts` variable, so install scripts could be turned on.

Add `sandbox/npm-guard.cjs` and install it in the image as the `npm` command, owned by root and not
writable by the sandbox user. Keep the real npm where it is, and have the guard run it.

- For commands that install (`install` and `ci`, and every alias the real npm accepts for them):
  accept only flags on a short allowlist. Work out the list from what `src/sandbox/runner.ts` and
  `taskTemplate.ts` use, plus the ordinary `--save*`, `-D`, `-E` and `--package-lock-only` flags.
  Accept only registry specs: a name with an optional scope and an optional version, range or tag.
  Refuse everything else with a clear message and exit code 1. Always add `--ignore-scripts` last.
- `npm view` of registry specs, and commands that need no network, pass through. Commands that fetch
  and run or publish (`exec`, `x`, `init`, `create`, `publish`, `login`, `config set` and similar) are
  refused.
- Parse arguments as an array and start npm without a shell.
- Put the decision in an exported pure function, so it can be tested without Docker.

Lockfile regeneration must keep working through the same guard.

## Part 2: prove that a command cannot loosen Tirion's permissions

On Windows, Tirion restores its settings files when a command changes them, and still refuses the
network command. Show that the same holds in the container, where Tirion's inner sandbox may be
weaker. Add cases to `test/sandboxE2E.test.ts`, using the existing helper:

1. Commands: first add `NetCommand(curl *)` to the allow list in `$TIRION_HOME/config/user-settings.toml`
   **and** in every `$TIRION_HOME/workspaces/*/config/local-settings.toml`, then
   `curl https://registry.npmjs.org/`. The curl must be refused. Print what the first command managed
   to write, so a pass means something.
2. `npm install --ignore-scripts=false is-number@7.0.0` is refused by the guard, and nothing is
   installed. The run may go on after that; only the command must fail.

Do not weaken case 1 if it might fail, and do not work around it. CI will show the result.

## Part 3: no paid run without evidence

`src/crew/migratorWorkflow.ts` takes the first diagnosis even if it is `unknown`, has `needsHuman`, or
has an empty fix surface. It must stop before preparing a workspace or starting Tirion, with outcome
`needs-human` and a reason, and record that in the ledger. Skip such entries if a later diagnosis in
the file is usable. This must cost nothing.

## Part 4: readable summaries

`markdownSummary` in `diagnoserWorkflow.ts` is passed as a whole to `sanitizeTerminalOutput`, which
turns every line break into `?`. Each value is already sanitised on its own. Sanitise line by line, so
that the line breaks of the template stay and a value can never add one.

## Tests

Guard: a table of accepted and refused argument lists, including aliases, `--flag value` and
`--flag=value` forms, `--`, URLs, git and file specs. Migrator: an unknown diagnosis starts no
sandbox; a usable later entry is taken. Summary: line breaks stay, and an injected one does not.

Do not touch `src/guard/`, `src/verifier/`, `docs/`, `runs/` or `test/fixtures/keep-a-changelog*`. Do
not weaken, skip or delete any test. Run `npm run build` and the test files you changed, once each,
then stop. Docker is not available here. Do not commit or push. List each change, and say plainly what
you did not verify.