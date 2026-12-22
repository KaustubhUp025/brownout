import { Diagnosis } from "../crew/diagnoserWorkflow.js";
import { candidateLabel } from "../diagnoser/fixSurface.js";
import { recipeFor } from "../recipes/recipes.js";
import { validateComponent } from "../util/sanitize.js";

const PLAIN_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const FIXED_EXAMPLES =
  'Copy commands like `npm view "@playwright/test" version` and `npm install --save-dev "@playwright/test@^1.66.1"`';

function declaresInPackageJson(fixSurface: Diagnosis["fixSurface"], name: string): boolean {
  return (fixSurface ?? []).some(
    (i) => i.kind === "dependency" && i.path === "package.json" && /^\s*"([^"]+)"\s*:/.exec(i.declared)?.[1] === name
  );
}

/** Commands for the candidate package, when its name and version are plain enough to copy. */
function commandExamples({ fixSurface, candidatePackage: name, candidateVersion = "" }: Diagnosis): string {
  if (!name || !declaresInPackageJson(fixSurface, name)) return FIXED_EXAMPLES;
  if (validateComponent(name) !== name || !PLAIN_VERSION.test(candidateVersion)) return FIXED_EXAMPLES;
  // Without a `--save` flag, npm keeps the package in the section it is in.
  return `Copy commands like \`npm view "${name}" version\` and \`npm install "${name}@^${candidateVersion}"\``;
}

/**
 * The task of the recipe `removed-npm-tool`: declare the one tool that the old image provided, with the one command.
 * The version is the candidate's, which `recipeFor` only accepts as three plain numbers.
 */
function renderRemovedToolTask(diagnosis: Diagnosis): string {
  const name = diagnosis.candidatePackage ?? "typescript";
  const version = diagnosis.candidateVersion ?? "";
  const evidenceStr = (diagnosis.evidence ?? []).map((e) => `- ${e}`).join("\n");
  const declaredStr = (diagnosis.fixSurface ?? [])
    .map((item) => `- \`${item.path}:${item.line}\` (${item.kind}): \`${item.declared}\``)
    .join("\n");
  const origin = diagnosis.reason ? `\n> ${diagnosis.reason}\n` : "";

  return `# Fix Task: Declare ${name} for ubuntu-26.04 compatibility

## Context & Evidence
- **Component**: \`${diagnosis.component}\`
- **Failed Step**: \`${diagnosis.failedStep ?? "N/A"}\`
- **Version to declare**: \`${version}\` of \`${name}\`

### Failure Evidence
${evidenceStr.length > 0 ? evidenceStr : "- None provided"}

### Npm Scripts That Call \`${diagnosis.component}\`
${declaredStr.length > 0 ? declaredStr : "- None found"}

### Where the Version Comes From
The ubuntu-24.04 image installed \`${name}\` globally; the ubuntu-26.04 image no longer does, and \`package.json\` does not declare it.
\`${version}\` is an inference: the newest release at the date the old image was built. The image does not say which version it had, so this may not be the same one. A newer version may also work; do not look for one.
${origin}
## Policy
- **Nothing under \`.github/\` may be edited, added or deleted.** Any change there discards the fix.
- The only files you may change are \`package.json\` and \`package-lock.json\`.
- \`package.json\` gains exactly one entry: \`devDependencies.${name}\`, with the exact version \`${version}\` and no \`^\` or \`~\`. Change nothing else in it: no script, no other dependency, no \`overrides\`.
- Do not delete, skip or weaken tests.
- If the project already declares \`${name}\`, change nothing and answer \`no-forward-fix\`.

## Instructions
CI on both runner images is the real verification. You cannot run those images locally.
Commands already start in \`/workspace\`. Run one command at a time: a command with \`&&\`, \`||\`, \`;\` or \`|\` is refused and ends the run. Run exactly this one command, with the package spec in double quotes:
\`npm install --save-dev --save-exact "${name}@${version}"\`
Any other network command ends the run.
End your final message with a JSON object on its own line:
\`{"brownout":"done","changed":[...files],"summary":"..."}\` or
\`{"brownout":"no-forward-fix","reason":"..."}\`.
`;
}

export function renderTask(diagnosis: Diagnosis): string {
  if (recipeFor(diagnosis).recipe?.id === "removed-npm-tool") return renderRemovedToolTask(diagnosis);
  const evidenceStr = (diagnosis.evidence ?? [])
    .map((e) => `- ${e}`)
    .join("\n");

  const isWorkflowItem = (itemPath: string) => itemPath.startsWith(".github/");
  const formatItems = (items: Diagnosis["fixSurface"]) =>
    (items ?? [])
      .map((item) => `- \`${item.path}:${item.line}\` (${item.kind}): \`${item.declared}\``)
      .join("\n");

  const declaredStr = formatItems((diagnosis.fixSurface ?? []).filter((item) => !isWorkflowItem(item.path)));
  const workflowStr = formatItems((diagnosis.fixSurface ?? []).filter((item) => isWorkflowItem(item.path)));
  const workflowBlock = workflowStr
    ? `
### Workflow Context (read-only, do not edit)
These lines under \`.github/\` show how CI uses the component. They are not things to change.
${workflowStr}
`
    : "";

  return `# Fix Task: Upgrade ${diagnosis.component} for ubuntu-26.04 compatibility

## Context & Evidence
- **Component**: \`${diagnosis.component}\`
- **Failed Step**: \`${diagnosis.failedStep ?? "N/A"}\`
- **Candidate Version**: ${candidateLabel(diagnosis) ?? "\`N/A\`"}

### Failure Evidence
${evidenceStr.length > 0 ? evidenceStr : "- None provided"}

### Fix Surface (Current Declared Versions)
${declaredStr.length > 0 ? declaredStr : "- None found"}
${workflowBlock}
## Policy
- **Nothing under \`.github/\` may be edited, added or deleted.** Any change there discards the fix.
- Do not change any \`runs-on\` label, \`setup-*\` version, workflow trigger (\`on:\`), \`permissions\`, secret, or \`pull_request_target\`, or anything else in a workflow.
- Do not add \`continue-on-error\` or \`if: false\`.
- Do not delete, skip or weaken tests.
- Do not pin anything to an older version.
- Make the smallest change that lets the job pass on **both** ubuntu-24.04 and ubuntu-26.04: upgrade the dependency forward, and regenerate the lockfile with \`npm install\` (not by hand) so it stays consistent.
- If a forward fix is impossible, change nothing and explain why in the final message.

## Instructions
CI on both runner images is the real verification. You cannot run those images locally. You may run \`npm install\` and fast local checks in the workspace.
Commands already start in \`/workspace\`. Run one command at a time: a command with \`&&\`, \`||\`, \`;\` or \`|\` is refused and ends the run. ${commandExamples(diagnosis)}, with the package spec in double quotes. Any \`npm\` command may be tried; some are refused as an ordinary error. Any other network command ends the run.
End your final message with a JSON object on its own line:
\`{"brownout":"done","changed":[...files],"summary":"..."}\` or
\`{"brownout":"no-forward-fix","reason":"..."}\`.
`;
}
