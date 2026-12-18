# Backlog for build step 2
- **Idempotent effects.** Omega warns `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` (tool calls re-run on
  resume). Canary push and dispatch must check for an existing branch or run before acting
  (idempotency key = branch name), or use Omega's durable tool journal.
- Apply `sanitize` to everything that goes into Slack and the markdown/HTML reports.
