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

#### Scout a Repository
Scout parses GitHub Actions workflows for a target repository, compares detected steps against a runner image shift manifest, and ranks workflow jobs by risk.

```bash
npx tsx src/cli.ts scout --repo KaustubhUp025/keep-a-changelog [--ref main] [--manifest data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json]
```

Or using the built CLI:

```bash
node dist/cli.js scout --repo KaustubhUp025/keep-a-changelog
```

#### Resume a Workflow
Resume a checkpointed workflow run following a process crash or interruption:

```bash
npx tsx src/cli.ts resume --run <runId>
```
