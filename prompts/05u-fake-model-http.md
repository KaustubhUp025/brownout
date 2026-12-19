# Step 5u: allow plain HTTP to the fake model, in the test only

The end-to-end test now reaches the right settings file, but Tirion refuses the address:
`provider_profiles.anthropic.base_url must use https:// for a host other than this computer ... set
allow_unsafe_endpoint = true on this Provider profile`.

That rule protects real keys. This test uses only a dummy key, on an internal Docker network.

Change only `test/sandboxE2E.test.ts`: the `sed` step must insert `allow_unsafe_endpoint = true` as
well as `base_url`, both directly under the `[provider_profiles.anthropic]` header. Add a short
comment saying why it is safe here. Keep the `grep` guard, both cases and every assertion.

`allow_unsafe_endpoint` must never be set for production runs. Add a small test, which needs no
Docker, that fails if that name appears in any file under `src/` or `sandbox/`. Put it in
`test/noFakesInSrc.test.ts` and reuse that file's way of walking folders.

Run `npx vitest run test/noFakesInSrc.test.ts` once, then stop. Do not run the rest of the suite,
commit or push. Say what you changed and what you did not verify.