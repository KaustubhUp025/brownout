# Step 5s: the sandbox user needs a home, and CI needs a free end-to-end run

In the live run every shell command that could change files was refused:
`could not acquire mutation-domain admission ... the OS account home is unavailable`.
Tirion looks the home folder up in the account database (`/etc/passwd`), not in `$HOME`. The
container runs as the host's uid, which has no usable entry there. The result was an honest
`no-forward-fix`, but no model could have done the job.

## Part 1: give the sandbox user a home

1. `sandbox/Dockerfile`: add build args `SANDBOX_UID` and `SANDBOX_GID`, default `65534`. Accept
   digits only. Remove any existing `/etc/passwd` entry with that uid, then add
   `brownout:x:<uid>:<gid>:brownout:/home/brownout:/bin/sh`. Create `/home/brownout`. The default
   user stays non-root. Uid 0 must fail the build.
2. `src/sandbox/infra.ts`: pass both build args, using the same uid and gid that
   `buildDockerArgs` puts in `--user`. Share one helper for that choice, so they cannot differ.
3. `src/sandbox/runner.ts`: add a tmpfs at `/home/brownout`, owned by that uid and gid, mode `0700`,
   with `rw,noexec,nosuid,nodev,size=64m`. Keep `--read-only`, `/tmp`, `HOME=/tmp` and every other
   hardening flag. Do not add a bind mount.

## Part 2: a free end-to-end test with a fake model

New Docker-only test file `test/sandboxE2E.test.ts`, skipped without Docker in the same way as the
existing Docker tests. It uses the **real** image with Tirion, the real proxy and the real network,
with no real key and no model provider.

Verified by experiment, with this Tirion version:

- `[provider_profiles.anthropic]` with `base_url = "http://host:port"` in the user settings sends the
  requests there.
- Tirion calls `GET /models?limit=1000` (answer 404 with a JSON error) and `POST /messages` with
  `stream: true`.
- The reply is Anthropic SSE: `message_start`, `content_block_start`, `content_block_delta`
  (`input_json_delta` for tools, `text_delta` for text), `content_block_stop`, `message_delta` (with
  `stop_reason`), `message_stop`.
- The tool is called `shell`, with input `{"command": "..."}`. The result comes back as a
  `tool_result` in the last message.

Build it like this:

- `test/fixtures/fakeAnthropic.cjs`: a small server with no dependencies. It gets a JSON list of
  commands, returns one `shell` call per turn, and then a final text with the `brownout` JSON. It
  prints `READY` when listening, and logs each tool result.
- Run it in a container from the same image on `brownout-egress`, with no published ports. Wait for
  `READY` in its logs, with a deadline, not a fixed sleep.
- Take the arguments from the real `buildDockerArgs({ mode: "tirion", ... })` with a dummy key, so
  the test covers the production flags. Keep everything up to and including the image name. Wrap only
  the command after it: `sh -c '<append base_url to $TIRION_HOME/config/user-settings.toml> && exec
  "$@"' sh <original tirion command>`. Set `NO_PROXY` for the fake server's host through the existing
  `env` option. Production code must get no option for changing the model's address.
- Always remove the containers and temporary folders afterwards, by the names the test created.

Cases:

1. Commands `npm install --save-dev is-number@7.0.0` and `touch proof.txt`: exit code 0, the mounted
   `package.json` contains `is-number`, `package-lock.json` and `proof.txt` exist, and they are
   owned by the host user.
2. Command `curl https://example.com`: the run fails with a permission error, and the fake server
   never receives a successful result for it.
3. On failure, print Tirion's stderr and the fake server's log, so CI shows the cause.

Do not weaken, skip or delete any test. Adjust an existing test only if this change makes its
expectation wrong, and say which. Run `npm run build` once, then stop. Do not run the test suite, do
not commit and do not push. List each change, and say plainly if anything was not done or not
verified.
