import { Diagnosis } from "../crew/diagnoserWorkflow.js";

export function renderTask(diagnosis: Diagnosis, violations?: string[]): string {
  const evidenceStr = (diagnosis.evidence ?? [])
    .map((e) => `- ${e}`)
    .join("\n");

  const declaredStr = (diagnosis.fixSurface ?? [])
    .map((item) => `- \`${item.path}:${item.line}\` (${item.kind}): \`${item.declared}\``)
    .join("\n");

  let violationsBlock = "";
  if (violations && violations.length > 0) {
    violationsBlock = `
## Previous Precheck Violations
Your previous attempt produced a diff that violated precheck policy:
${violations.map((v) => `- ${v}`).join("\n")}

Please fix these violations in your next attempt.
`;
  }

  return `# Fix Task: Upgrade ${diagnosis.component} for ubuntu-26.04 compatibility

## Context & Evidence
- **Component**: \`${diagnosis.component}\`
- **Failed Step**: \`${diagnosis.failedStep ?? "N/A"}\`
- **Candidate Version**: \`${diagnosis.candidateVersion ?? "N/A"}\`

### Failure Evidence
${evidenceStr.length > 0 ? evidenceStr : "- None provided"}

### Fix Surface (Current Declared Versions)
${declaredStr.length > 0 ? declaredStr : "- None found"}

## Policy
- Do not change any \`runs-on\` label, \`setup-*\` version, workflow trigger (\`on:\`), \`permissions\`, secret, or \`pull_request_target\`.
- Do not add \`continue-on-error\` or \`if: false\`.
- Do not delete, skip or weaken tests.
- Do not pin anything to an older version.
- Make the smallest change that lets the job pass on **both** ubuntu-24.04 and ubuntu-26.04: upgrade the dependency forward, and regenerate the lockfile with \`npm install\` (not by hand) so it stays consistent.
- If a forward fix is impossible, change nothing and explain why in the final message.

## Instructions
CI on both runner images is the real verification. You cannot run those images locally. You may run \`npm install\` and fast local checks in the workspace.
The only network commands allowed are \`npm install ...\` and \`npm view ...\`, each run on its own (not chained or piped, no \`--registry\`, and \`npx\` must not be used). Any other network command ends the run.
${violationsBlock}
End your final message with a JSON object on its own line:
\`{"brownout":"done","changed":[...files],"summary":"..."}\` or
\`{"brownout":"no-forward-fix","reason":"..."}\`.
`;
}
