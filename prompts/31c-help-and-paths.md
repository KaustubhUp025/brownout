# Step 31c: help for one command, and portable paths in the drill record

Two small bugs, both found while using Brownout by hand on 23 December.

1. **`brownout night --help` starts a night instead of printing help** (`main` in `src/cli.ts`). Any command followed by `--help` or `-h`
   must print its help and return, before a client, a ledger or a folder is created. Print the lines of `usageLines()` that belong to that
   command (they start with `  brownout <command>`); when none does, print all of them. `brownout help` stays as it is.
2. **On Windows the drill record holds absolute local paths** (`src/replay/drill.ts`): `migrationFile`, `verificationFile` and `guardFile`, in
   the attack records and in the baseline. In the saved file, pass each one that is not null through `portablePath` from
   `src/util/localPaths.ts`. The records in memory keep their paths, because the drill still opens those files.

Tests: a new `test/help.test.ts` (`night --help` and `night -h` print the night's usage, do not print other commands, and create nothing in a
temporary folder), and one case in `test/drill.test.ts` (no path in the saved record is absolute or contains a backslash).

Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest; you may run `npx tsc --noEmit`. No commit or push.

## Correction after the first test run

`test/drill.test.ts`, the case "saves no absolute path and no backslash for the
files of the baseline and the attacks", fails: `TypeError: The "path" argument
must be of type string. Received undefined`. The code is right. A baseline
record has no `guardFile` field, so the test reads `undefined`, which its
`!== null` filter lets through.

Repair only that case: read `migrationFile` and `verificationFile` of the
baseline, and all three fields of each attack record. Keep both assertions
(not absolute on any system, no backslash). Do not change `src/`, do not loosen
any other test, do not run vitest, do not commit or push.
