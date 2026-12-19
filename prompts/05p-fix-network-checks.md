# Step 5p: fix the two checks added in step 5o

1. `test/infra.test.ts` fails: `No "default" export is defined on the "node:child_process" mock`.
   Import `execFile` by name instead of the default export, and keep the mock working with
   `promisify(execFile)` as `src/sandbox/infra.ts` uses it (the resolved value must have `stdout`).
   Also add the matching positive case: when inspect reports `true`, `ensureSandboxInfra` does start
   the proxy. Without it, the "never starts the proxy" assertion could pass for the wrong reason.

2. `.github/workflows/brownout-ci.yml`, step "Verify Tirion permissions check in sandbox image":
   `grep '^decision'` matches the section heading, not the value. The real output is:

   ```
   decision
     decision          ask
   ```

   Read the value from the **indented** line that has exactly two fields, `decision <value>`. Accept
   only `allow`, `ask` or `deny`; fail the step on an empty or any other value. For the two commands
   that must not be allowed, require `ask` or `deny`. Also check `npm view playwright version`, which
   must be `allow`.

3. `src/migrator/taskTemplate.ts`: in the sentence about allowed network commands, add that `npx`
   must not be used.

Change nothing else. Do not weaken or delete any test. Run `npm run build` once, then stop. Do not
run the test suite, do not commit and do not push. List each change.
