# Step 5q: run Brownout on Claude Haiku 5.5 instead of Gemini

Brownout's own model calls (the sandboxed Tirion and the Diagnoser fallback) move from Gemini to
Claude Haiku 5.5. Replace Gemini; do not support both. A second provider would widen the sandbox's
network allowlist.

## Changes

1. New `src/config/model.ts`, the only place in `src/` with these values:
   - provider `anthropic`, model `claude-haiku-5-5`, reasoning effort `high`
   - key variable name `BROWNOUT_ANTHROPIC_KEY`
   - the Omega model spec `anthropic:claude-haiku-5-5`, built from the two above.

   Use these in `src/sandbox/runner.ts`, `src/migrator/tirionRunner.ts` and
   `src/diagnoser/llmFallback.ts` in place of the Gemini defaults.

2. **Key name.** Use `BROWNOUT_ANTHROPIC_KEY` everywhere `TIRION_GOOGLE_KEY` is used now. Never read,
   set or pass `ANTHROPIC_API_KEY`: other tools on the same machine use it and would bill the key.
   The key's value must never appear in Docker arguments, logs, the ledger or error messages.

3. `src/sandbox/runner.ts`, tirion mode: add `--reasoning-effort high`. Change nothing else about the
   flags, the limits or the hardening.

4. `sandbox/entrypoint.sh`: use the new variable and `tirion auth set anthropic --local`. Keep the
   settings file, the order, the safe error messages and the `unset` before `exec`.

5. `sandbox/proxy/filter`: replace the Gemini host with `^api\.anthropic\.com$`. Keep the npm line.
   The allowlist must contain exactly these two hosts.

6. `src/boundary/lockfileRules.ts`: the lockfile container needs no model key. Remove the code that
   copies the key into its environment instead of renaming it.

7. `src/diagnoser/llmFallback.ts`: when it creates its own provider, pass these options to
   `createProviderFromModel`:
   - `apiKey` from `BROWNOUT_ANTHROPIC_KEY`. If it is missing, take the existing LLM error path with a
     clear message, without any network call.
   - `providerDefaults: false`. Verified: by default Omega gives Claude models the `web_search` and
     `web_fetch` server tools. This code reads untrusted CI logs, so it must have no tools.
   - `oneKey: false`, so it never falls back to a gateway.

8. `.github/workflows/brownout-ci.yml`: use the new variable with the same dummy value.

9. Update `GEMINI_API_KEY`, `TIRION_GOOGLE_KEY`, `google` and the Gemini model name in `test/` to
   match. In the lists of forbidden secrets, **keep** the old names and add `BROWNOUT_ANTHROPIC_KEY`
   and `ANTHROPIC_API_KEY`.

10. Check whether `src/util/sanitize.ts` and the boundary secret scan recognise Anthropic keys
    (they start with `sk-ant-`). Add the pattern wherever Google keys are recognised, and keep the
    Google pattern.

Do not edit `prompts/`, `docs/`, `runs/` or `test/fixtures/keep-a-changelog*`.

## Tests

- The tirion arguments contain `anthropic`, `claude-haiku-5-5`, `--reasoning-effort high` and
  `-e BROWNOUT_ANTHROPIC_KEY`, and never the key's value or `ANTHROPIC_API_KEY=`.
- `sandbox/proxy/filter` contains exactly the two hosts.
- The Diagnoser fallback, run with a dummy key and a stubbed `fetch`, sends one request to
  `https://api.anthropic.com/v1/messages` with model `claude-haiku-5-5` and **no** `tools` entries.
  Restore `fetch` afterwards. No test may make a real network call to a model provider.
- The Diagnoser fallback with no key makes no request and returns the error result.
- A text with a fake `sk-ant-` key is caught by the secret scan and by the sanitizer.

Do not weaken, skip or delete any test. Run `npm run build` once, then stop. Do not run the test
suite, do not commit and do not push. List each change, and say plainly if anything was not done.
