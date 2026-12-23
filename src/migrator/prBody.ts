import type { Diagnosis } from "../crew/diagnoserWorkflow.js";
import { isReadyBranch } from "../github/ready.js";
import { recipeFor } from "../recipes/recipes.js";
import { neutralizeMentions, sanitizeTerminalOutput } from "../util/sanitize.js";

export interface PrBodyInput {
  component: string;
  diagnosis: Diagnosis;
  tier: string;
  tierReasons: string[];
  summaryText: string;
  sessionId: string;
  costUsd: string;
  /** The branch the pull request targets. */
  prBase: string;
}

/**
 * The text of the recipe `removed-npm-tool`: a new dependency is a decision for a person, and the version is an
 * inference. Says nothing that is not true of that recipe alone.
 */
function addedToolNotice(diagnosis: Diagnosis): string {
  const version = sanitizeTerminalOutput(diagnosis.candidateVersion ?? "");
  const name = sanitizeTerminalOutput(diagnosis.candidatePackage ?? "typescript");
  return `

> **A person must decide: this pull request adds a new dependency, \`${name}\`.** Brownout never arms auto-merge for it.
> **Why this version:** \`${version}\` was the newest release at the date the old runner image was built. That is an inference. The image does not say which version it had, so this may not be the same one. A newer version may also work.`;
}

/** The body of the fix pull request. The text for every recipe but `removed-npm-tool` is the one Brownout always wrote. */
export function renderPrBody(input: PrBodyInput): string {
  const { component, diagnosis, tier, tierReasons, summaryText, sessionId, costUsd, prBase } = input;
  const evidenceStr = (diagnosis.evidence ?? []).map((e) => `> ${sanitizeTerminalOutput(e)}`).join("\n");

  const removedNpmTool = recipeFor(diagnosis).recipe?.id === "removed-npm-tool";
  // On a `ready/` branch the Merge Guard's failure on a `review` verdict blocks every merge, so "a person must merge" is false.
  const waitsForPerson = isReadyBranch(prBase) && (tier === "human-review" || removedNpmTool);
  const readyWaitSentence = (): string =>
    `Brownout never merges this, and GitHub will not merge it into \`${sanitizeTerminalOutput(prBase)}\` while the Merge Guard asks for a review. A person must decide, and can take the change into another branch.`;
  const mergeNotice = (): string => {
    if (removedNpmTool && tier !== "human-review") {
      const sentence = waitsForPerson ? readyWaitSentence() : "Brownout never merges: a person must review and merge this PR.";
      return `\n\n*Tier: auto. ${sentence}*`;
    }
    if (tier === "human-review") {
      const sentence = waitsForPerson ? readyWaitSentence() : "Brownout never merges: a person must review and merge this PR.";
      return `\n\n> **Attention: Tier is human-review due to:**\n> - ${tierReasons.map(sanitizeTerminalOutput).join("\n> - ")}\n> **${sentence}**`;
    }
    if (tier === "auto" && isReadyBranch(prBase)) {
      const base = sanitizeTerminalOutput(prBase);
      return `\n\n*Tier: auto. Brownout does not merge this itself. If SonarQube and the Merge Guard both pass, GitHub's auto-merge may merge it into \`${base}\`, never into \`main\`. Otherwise a person must decide.*`;
    }
    return `\n\n*Tier: auto. Brownout never merges: a person must merge this PR.*`;
  };
  const tierNotice = mergeNotice();
  const recipeNotice = removedNpmTool ? addedToolNotice(diagnosis) : "";
  const verifierNote = `The Verifier will run both runner images (${diagnosis.workflow ?? "CI"}).`;
  const lastLine = waitsForPerson
    ? `*Note: ${verifierNote}*`
    : `*Note: ${verifierNote} Merge only after the SonarQube gate and the Brownout Merge Guard pass.*`;

  // Logs and the agent's summary must not notify anybody.
  return neutralizeMentions(`### Brownout Forward Fix: ${sanitizeTerminalOutput(component)}${tierNotice}${recipeNotice}

#### Diagnosis & Evidence
${evidenceStr.length > 0 ? evidenceStr : "> (None provided)"}

#### What Changed
${sanitizeTerminalOutput(summaryText)}

#### Tirion Execution Info
- **Session ID**: \`${sanitizeTerminalOutput(sessionId)}\`
- **Cost**: $${costUsd}

---
${lastLine}`);
}
