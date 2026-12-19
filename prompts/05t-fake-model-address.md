# Step 5t: the end-to-end test must reach the fake model

Both cases in `test/sandboxE2E.test.ts` failed in CI: Tirion called the real API with the dummy key.
The spec for 5s was wrong. `tirion auth set anthropic --local` writes its own
`[provider_profiles.anthropic]` table to
`$TIRION_HOME/workspaces/<workspace>/config/local-settings.toml`, and that replaces the whole profile
from the user settings.

Verified by experiment: adding `base_url` directly under the existing
`[provider_profiles.anthropic]` header in that local file works. Appending a second table with the
same name is a TOML error.

Change only `test/sandboxE2E.test.ts`:

1. In the wrapper script, stop writing to `user-settings.toml`. Use `sed -i` to insert the `base_url`
   line right after the exact header line `[provider_profiles.anthropic]` in
   `"$TIRION_HOME"/workspaces/*/config/local-settings.toml`.
2. Before `exec "$@"`, check with `grep -q` that the fake server's address is in that file. If not,
   print a clear message to stderr and exit non-zero, so the test can never quietly call the real API.
3. Keep every existing assertion and both cases. Change nothing in `src/` or `sandbox/`.

Mind the quoting: the script goes through a JavaScript template string and `sh -c`.

Run `npx tsc --noEmit --skipLibCheck --module nodenext --moduleResolution nodenext --target es2022 test/sandboxE2E.test.ts`
once to check types, then stop. Do not run the test suite, commit or push. Say what you changed and
what you did not verify.