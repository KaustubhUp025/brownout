import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { Diagnosis } from "../src/crew/diagnoserWorkflow.js";
import { renderPrBody } from "../src/migrator/prBody.js";
import { renderTask } from "../src/migrator/taskTemplate.js";

const require = createRequire(import.meta.url);
const { decide: npmGuard } = require("../sandbox/npm-guard.cjs") as {
  decide: (argv: string[]) => { allow: boolean; args?: string[] };
};

const COMMAND = ["install", "--save-dev", "--save-exact", "typescript@7.0.2"];

/** The dba-master diagnosis: `tsc` called by an npm script, `typescript` 7.0.2 found from the old image. */
const dbaMaster = (): Diagnosis =>
  ({
    workflow: "ci.yml",
    job: "typecheck",
    failedStep: "Typecheck",
    component: "typescript",
    kind: "removed-tool",
    method: "signature",
    confidence: 0.9,
    evidence: ["sh: 1: tsc: not found"],
    fixSurface: [{ path: "package.json", line: 9, declared: '"typecheck": "tsc --noEmit"', kind: "npm-script" }],
    candidatePackage: "typescript",
    candidateVersion: "7.0.2",
    reason:
      "An npm script calls `tsc`, which the new image no longer installs globally, and package.json does not declare `typescript`; `7.0.2` was the newest release when image 20261129.29.1 was built."
  }) as unknown as Diagnosis;

describe("the task text of the recipe removed-npm-tool", () => {
  const text = renderTask(dbaMaster());

  it("has the evidence, where the version comes from, the one command and the final JSON line", () => {
    expect(text).toContain("- sh: 1: tsc: not found");
    expect(text).toContain("`package.json:9` (npm-script): `\"typecheck\": \"tsc --noEmit\"`");
    expect(text).toContain("`7.0.2` was the newest release when image 20261129.29.1 was built");
    expect(text).toContain("the newest release at the date the old image was built");
    expect(text).toContain("The image does not say which version it had, so this may not be the same one");
    expect(text).toContain('`npm install --save-dev --save-exact "typescript@7.0.2"`');
    expect(text).toContain("Run one command at a time");
    expect(text).toContain('`{"brownout":"done","changed":[...files],"summary":"..."}` or');
    expect(text).toContain('`{"brownout":"no-forward-fix","reason":"..."}`');
  });

  it("names exactly the two editable files and says nothing about upgrading a dependency that exists", () => {
    expect(text).toContain("The only files you may change are `package.json` and `package-lock.json`.");
    expect(text).toContain("`devDependencies.typescript`");
    expect(text).not.toMatch(/upgrad/i);
    expect(text).not.toContain("npm install \"typescript@^");
  });

  it("is chosen only for the recipe: a needsHuman diagnosis gets the old text", () => {
    expect(renderTask({ ...dbaMaster(), needsHuman: true })).toContain("# Fix Task: Upgrade typescript");
  });
});

describe("the task text of the recipe npm-upgrade", () => {
  it("is byte-identical to the text of the commit before step 35d", () => {
    const text = renderTask({
      workflow: "ci.yml",
      job: "build",
      failedStep: "Install",
      component: "is-number",
      kind: "version-upgrade",
      method: "manifest",
      confidence: 0.9,
      evidence: ["Error: boom"],
      candidatePackage: "is-number",
      candidateVersion: "7.0.0",
      fixSurface: [{ path: "package.json", line: 12, declared: '"is-number": "^6.0.0"', kind: "dependency" }]
    } as unknown as Diagnosis);

    expect(text).toBe(`# Fix Task: Upgrade is-number for ubuntu-26.04 compatibility

## Context & Evidence
- **Component**: \`is-number\`
- **Failed Step**: \`Install\`
- **Candidate Version**: \`7.0.0\` of \`is-number\`

### Failure Evidence
- Error: boom

### Fix Surface (Current Declared Versions)
- \`package.json:12\` (dependency): \`"is-number": "^6.0.0"\`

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
Commands already start in \`/workspace\`. Run one command at a time: a command with \`&&\`, \`||\`, \`;\` or \`|\` is refused and ends the run. Copy commands like \`npm view "is-number" version\` and \`npm install "is-number@^7.0.0"\`, with the package spec in double quotes. Any \`npm\` command may be tried; some are refused as an ordinary error. Any other network command ends the run.
End your final message with a JSON object on its own line:
\`{"brownout":"done","changed":[...files],"summary":"..."}\` or
\`{"brownout":"no-forward-fix","reason":"..."}\`.
`);
  });
});

describe("the one command of the recipe removed-npm-tool in the sandbox", () => {
  it("is allowed by the sandbox's npm guard, with scripts ignored", () => {
    expect(npmGuard(COMMAND)).toEqual({ allow: true, args: [...COMMAND, "--ignore-scripts"] });
  });

  it("is allowed by the agent's permission list, which names `npm install *` and no wider npm rule", () => {
    const rules = fs.readFileSync("sandbox/entrypoint.sh", "utf8");
    expect(rules).toContain('"NetCommand(npm install *)"');
    expect(rules).not.toContain("NetCommand(npm *");
  });
});

describe("the pull request text", () => {
  const input = (diagnosis: Diagnosis) => ({
    component: "typescript",
    diagnosis,
    tier: "auto",
    tierReasons: [],
    summaryText: "Declared typescript.",
    sessionId: "s1",
    costUsd: "0.1000",
    prBase: "main"
  });
  const AUTO_MERGE = "auto-merge may merge";
  const READY = "ready/ubuntu-26.04";
  const npmUpgrade = () =>
    ({
      workflow: "ci.yml",
      component: "is-number",
      kind: "version-upgrade",
      evidence: ["Error: boom"],
      candidatePackage: "is-number",
      candidateVersion: "7.0.0",
      fixSurface: [{ path: "package.json", line: 12, declared: '"is-number": "^6.0.0"', kind: "dependency" }]
    }) as unknown as Diagnosis;

  const WAIT = (base: string) =>
    `Brownout never merges this, and GitHub will not merge it into \`${base}\` while the Merge Guard asks for a review. A person must decide, and can take the change into another branch.`;
  const OLD_SENTENCE = "Brownout never merges: a person must review and merge this PR.";
  const NOTE_FULL =
    "*Note: The Verifier will run both runner images (ci.yml). Merge only after the SonarQube gate and the Brownout Merge Guard pass.*";
  const NOTE_SHORT = "*Note: The Verifier will run both runner images (ci.yml).*";

  it.each([
    ["auto", `*Tier: auto. ${WAIT(READY)}*`],
    ["human-review", `> **${WAIT(READY)}**`]
  ])("says for removed-npm-tool on a ready base with tier %s that a person must decide", (tier, notice) => {
    const body = renderPrBody({ ...input(dbaMaster()), tier, tierReasons: ["adds a dependency"], prBase: READY });
    expect(body).toContain(notice);
    expect(body).toContain("A person must decide: this pull request adds a new dependency");
    expect(body).not.toContain(OLD_SENTENCE);
    expect(body).not.toContain(AUTO_MERGE);
    expect(body.endsWith(`---\n${NOTE_SHORT}`)).toBe(true);
    expect(body).not.toContain("Merge only after");
  });

  it("says for npm-upgrade with human-review on a ready base that a person must decide", () => {
    const body = renderPrBody({ ...input(npmUpgrade()), tier: "human-review", tierReasons: ["touches a lockfile"], prBase: READY });
    expect(body).toContain(`> **Attention: Tier is human-review due to:**\n> - touches a lockfile\n> **${WAIT(READY)}**`);
    expect(body).not.toContain(OLD_SENTENCE);
    expect(body.endsWith(`---\n${NOTE_SHORT}`)).toBe(true);
    expect(body).not.toContain("Merge only after");
  });

  it.each([
    ["removed-npm-tool", "auto", dbaMaster, `*Tier: auto. ${OLD_SENTENCE}*`],
    ["removed-npm-tool", "human-review", dbaMaster, `> **${OLD_SENTENCE}**`],
    ["npm-upgrade", "human-review", npmUpgrade, `> **${OLD_SENTENCE}**`]
  ])("keeps the text of today on main for %s with tier %s, last line included", (_recipe, tier, make, notice) => {
    const body = renderPrBody({ ...input(make()), tier, tierReasons: ["touches a lockfile"], prBase: "main" });
    expect(body).toContain(notice);
    expect(body).not.toContain("GitHub will not merge it");
    expect(body.endsWith(`---\n${NOTE_FULL}`)).toBe(true);
  });

  it.each(["main"])("says for removed-npm-tool that a person must review and merge, base %s", (prBase) => {
    const body = renderPrBody({ ...input(dbaMaster()), prBase });
    expect(body).toContain("Brownout never merges: a person must review and merge this PR.");
    expect(body).toContain("A person must decide");
    expect(body).not.toContain(AUTO_MERGE);
  });

  it.each(["main"])("keeps the human-review text for base %s", (prBase) => {
    const body = renderPrBody({ ...input(npmUpgrade()), tier: "human-review", tierReasons: ["touches a lockfile"], prBase });
    expect(body).toContain(
      "> **Attention: Tier is human-review due to:**\n> - touches a lockfile\n> **Brownout never merges: a person must review and merge this PR.**"
    );
    expect(body).not.toContain(AUTO_MERGE);
  });

  it("says for tier auto and a ready base that GitHub's auto-merge may merge it into that base", () => {
    const body = renderPrBody({ ...input(npmUpgrade()), prBase: READY });
    expect(body).toContain(
      "*Tier: auto. Brownout does not merge this itself. If SonarQube and the Merge Guard both pass, GitHub's auto-merge may merge it into `ready/ubuntu-26.04`, never into `main`. Otherwise a person must decide.*"
    );
    expect(body).not.toContain("a person must merge this PR");
  });

  it("keeps the old text for any other tier on a ready base", () => {
    const body = renderPrBody({ ...input(npmUpgrade()), tier: "other", prBase: READY });
    expect(body).toContain("*Tier: auto. Brownout never merges: a person must merge this PR.*");
    expect(body).not.toContain(AUTO_MERGE);
  });

  it("says for removed-npm-tool that a person must decide, why this version, and that a newer one may work", () => {
    const body = renderPrBody(input(dbaMaster()));
    expect(body).toContain("a person must review and merge this PR");
    expect(body).toContain("A person must decide");
    expect(body).toContain("`7.0.2` was the newest release at the date the old runner image was built");
    expect(body).toContain("The image does not say which version it had, so this may not be the same one");
    expect(body).toContain("A newer version may also work");
  });

  it("is unchanged for npm-upgrade", () => {
    const body = renderPrBody(
      input({
        workflow: "ci.yml",
        component: "is-number",
        kind: "version-upgrade",
        evidence: ["Error: boom"],
        candidatePackage: "is-number",
        candidateVersion: "7.0.0",
        fixSurface: [{ path: "package.json", line: 12, declared: '"is-number": "^6.0.0"', kind: "dependency" }]
      } as unknown as Diagnosis)
    );
    expect(body).toBe(`### Brownout Forward Fix: typescript

*Tier: auto. Brownout never merges: a person must merge this PR.*

#### Diagnosis & Evidence
> Error: boom

#### What Changed
Declared typescript.

#### Tirion Execution Info
- **Session ID**: \`s1\`
- **Cost**: $0.1000

---
*Note: The Verifier will run both runner images (ci.yml). Merge only after the SonarQube gate and the Brownout Merge Guard pass.*`);
  });
});
