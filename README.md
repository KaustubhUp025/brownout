# Brownout

Brownout is a night-shift agent crew designed to test a repository's unchanged `main` branch against the next GitHub Actions runner image before that image becomes `ubuntu-latest`. It identifies whether workflow failures stem from the runner environment or application code and helps coordinate forward, dual-compatible fixes.

Brownout is built with Tirion and runs on top of the Omega framework (`@future-agi/omega-core`).

## Usage

### Build and Test

```bash
npm run build
npm test
npm run lint
```

### Commands

Build first, then run `node dist/cli.js <command>`. Run it without a command for all options.

| Command | What it does |
|---|---|
| `scout --repo <owner/name>` | Ranks workflow jobs by how likely the new image is to break them |
| `canary --repo <owner/name> --to ubuntu-26.04` | Runs the unchanged code on both images and compares the jobs |
| `diagnose --canary <file>` | Names the cause of each regression, with log lines as evidence |
| `migrate --diagnosis <file>` | Has Tirion write a fix in a Docker sandbox and opens a draft pull request |
| `pin --canary <file> [--image <label>]` | Opens a pin-only draft pull request and writes a migration file for it, so the Guard can judge a pin; no agent, no Docker |
| `ready-setup --repo <owner/name> --to <label> [--require <context>]...` | On a fork: creates `ready/<label>`, allows auto-merge and keeps the `brownout-ready` ruleset (needs `brownout/guard` and `SonarCloud Code Analysis`); safe to run again |
| `verify --migration <file>` | Runs the fix on both images and reads the SonarQube gate |
| `remediate --verification <file> --migration <file>` | After a red SonarQube gate, has Tirion fix the listed issues once, as one new commit on the fix branch; needs Docker and `BROWNOUT_ANTHROPIC_KEY`; run `verify` again afterwards |
| `guard --verification <file> --migration <file> --canary <file>` | Decides pass, review or block by fixed rules; it never merges |
| `night [--hours 7] [--max-usd 1.00] [--recheck-hours 3]` | Runs all stages until a deadline and continues after a crash; every `--recheck-hours` it runs the canary again on merged `ready/` branches and on healthy targets; a night with a budget may pay for the fix that declares the `typescript` an old image provided, which then always stops for a person's review |
| `report --night <id>` | Writes the Markdown and HTML report of a night |
| `resume --run <runId>` | Resumes one interrupted workflow |

GitHub merges a fix into `ready/<label>` only after both `brownout/guard` and SonarQube pass; Brownout can only arm, and `main` is merged by people.

Targets are listed in `brownout.config.json`. The commands need a signed-in `gh`. In addition:

- `migrate` needs Docker and `BROWNOUT_ANTHROPIC_KEY`.
- `verify` needs `SONAR_TOKEN`.
- `night` needs all three, unless it runs with `--max-usd 0`, which skips the paid stages.
