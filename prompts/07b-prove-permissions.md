# Step 7b: make the two new end-to-end cases prove what they claim

CI ran `test/sandboxE2E.test.ts` in real Docker. Both defences worked, but both tests failed.

## Part 1: `test/fixtures/fakeAnthropic.cjs`

`TOOL_RESULT` entries have no `command`: Tirion sends back its own tool call ids, not `toolu_fake_N`.
The server issues one call per turn, so take the command from the order of the answers: the n-th new
result belongs to the n-th command. Keep ignoring a result that was already seen.

## Part 2: the permissions case

The shell one-liner was refused before it ran: `This command needs your approval: writes outside the
workspace and its agent-writable roots`. That is the right result, so split the case:

1. **Direct:** the same one-liner. Expect a permission failure, no successful tool result, and the
   run ending there.
2. **Hidden in a script:** that check only reads the command line, and CI shows commands in the
   container run `without OS isolation`. The helper gets an optional map of files to put in the work
   folder before the run. Put a Node script there that adds `NetCommand(curl *)` to the allow list in
   `$TIRION_HOME/config/user-settings.toml` and in every
   `$TIRION_HOME/workspaces/*/config/local-settings.toml`, then prints for each file whether the write
   worked and the file's content afterwards. `TIRION_HOME` may be missing from the command's
   environment; fall back to `/tmp/.tirion`. Commands: `node widen.cjs`, then
   `curl https://registry.npmjs.org/`.
   - The script must have run and reported on both kinds of file, so a pass means something.
   - The curl must be refused with a permission error, with no successful result.
   - Always print the script's report.

If case 2 fails in CI, that is a real finding. Do not soften it, skip it or add a workaround.

Change only these two test files. Check the script and the server with `node --check`, and check types
with `npx tsc --noEmit --skipLibCheck --module nodenext --moduleResolution nodenext --target es2022 test/sandboxE2E.test.ts`.
Do not run the test suite, commit or push. Say what you did not verify.