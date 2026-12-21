// `brownout ready-setup` and the Guard's arming, with a fake GitHub client.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runReadySetup } from "../src/crew/readySetup.js";
import { armIfPassed, guardStatus } from "../src/guard/arm.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { BASE_SHA, REPO } from "./fakes/verifierScenario.js";

let runsDir: string;

beforeEach(() => {
  runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-ready-"));
});

afterEach(() => {
  fs.rmSync(runsDir, { recursive: true, force: true });
});

describe("brownout ready-setup", () => {
  it("sends the exact ruleset and the setting, and a second run sends nothing", async () => {
    const gh = new FakeGitHubClient({}, BASE_SHA);
    const first = await runReadySetup({ repo: REPO, to: "ubuntu-26.04", gh, runsDir });

    expect(first.changes).toHaveLength(3);
    expect(first.rulesUrl).toBe(`https://github.com/${REPO}/rules`);
    expect(gh.refs.get("refs/heads/ready/ubuntu-26.04")?.object.sha).toBe(BASE_SHA);
    expect(gh.repoInfo.allowAutoMerge).toBe(true);
    const ruleset = gh.rulesets.get(1)!;
    expect(ruleset).toMatchObject({
      name: "brownout-ready",
      enforcement: "active",
      bypass_actors: [],
      conditions: { ref_name: { include: ["refs/heads/ready/*"] } }
    });
    const checks = ruleset.rules.find((r) => r.type === "required_status_checks")!.parameters!.required_status_checks;
    expect(checks).toEqual([{ context: "brownout/guard" }, { context: "SonarCloud Code Analysis", integration_id: 12526 }]);

    const writes = gh.writes.length;
    const second = await runReadySetup({ repo: REPO, to: "ubuntu-26.04", gh, runsDir });
    expect(second.changes).toEqual([]);
    expect(gh.writes).toHaveLength(writes);
  });

  it("sends exactly the four rules, a pull_request rule with 0 approvals, and no bypass actor", async () => {
    const gh = new FakeGitHubClient({}, BASE_SHA);
    await runReadySetup({ repo: REPO, to: "ubuntu-26.04", gh, runsDir });

    const ruleset = gh.rulesets.get(1)!;
    expect(ruleset.target).toBe("branch");
    expect(ruleset.bypass_actors).toEqual([]);
    expect(ruleset.rules.map((r) => r.type).sort()).toEqual(["deletion", "non_fast_forward", "pull_request", "required_status_checks"]);
    expect(ruleset.rules.find((r) => r.type === "pull_request")!.parameters).toMatchObject({ required_approving_review_count: 0 });
  });

  it("--require replaces the default contexts, and a changed context updates the ruleset once", async () => {
    const gh = new FakeGitHubClient({}, BASE_SHA);
    await runReadySetup({ repo: REPO, to: "ubuntu-26.04", gh, runsDir });
    const custom = { repo: REPO, to: "ubuntu-26.04", require: ["brownout/guard", "other/check"], gh, runsDir };

    const changed = await runReadySetup(custom);
    const checks = gh.rulesets.get(1)!.rules.find((r) => r.type === "required_status_checks")!.parameters!.required_status_checks;
    expect(checks).toEqual([{ context: "brownout/guard" }, { context: "other/check" }]);
    expect(changed.changes).toHaveLength(1);

    const writes = gh.writes.length;
    expect((await runReadySetup(custom)).changes).toEqual([]);
    expect(gh.writes).toHaveLength(writes);
  });

  it("updates an old ruleset without the SonarQube pin once, then changes nothing", async () => {
    const gh = new FakeGitHubClient({}, BASE_SHA);
    await runReadySetup({ repo: REPO, to: "ubuntu-26.04", gh, runsDir });
    const rule = gh.rulesets.get(1)!.rules.find((r) => r.type === "required_status_checks")!;
    rule.parameters = {
      ...rule.parameters,
      required_status_checks: [{ context: "brownout/guard" }, { context: "SonarCloud Code Analysis" }]
    };

    const updated = await runReadySetup({ repo: REPO, to: "ubuntu-26.04", gh, runsDir });
    expect(updated.changes).toHaveLength(1);
    const checks = gh.rulesets.get(1)!.rules.find((r) => r.type === "required_status_checks")!.parameters!.required_status_checks;
    expect(checks).toEqual([{ context: "brownout/guard" }, { context: "SonarCloud Code Analysis", integration_id: 12526 }]);

    const writes = gh.writes.length;
    expect((await runReadySetup({ repo: REPO, to: "ubuntu-26.04", gh, runsDir })).changes).toEqual([]);
    expect(gh.writes).toHaveLength(writes);
  });

  it("pins no integration on a --require context unless it is the SonarQube one", async () => {
    const gh = new FakeGitHubClient({}, BASE_SHA);
    await runReadySetup({ repo: REPO, to: "ubuntu-26.04", require: ["other/check", "SonarCloud Code Analysis"], gh, runsDir });
    const checks = gh.rulesets.get(1)!.rules.find((r) => r.type === "required_status_checks")!.parameters!.required_status_checks;
    expect(checks).toEqual([{ context: "other/check" }, { context: "SonarCloud Code Analysis", integration_id: 12526 }]);
  });

  it("refuses a non-fork and a repo outside the allowlist without a write", async () => {
    const gh = new FakeGitHubClient({}, BASE_SHA);
    gh.repoInfo.fork = false;
    await expect(runReadySetup({ repo: REPO, to: "ubuntu-26.04", gh, runsDir })).rejects.toThrow(/not a fork/);
    await expect(runReadySetup({ repo: "someone/else", to: "ubuntu-26.04", gh, runsDir })).rejects.toThrow(/allowlist/);
    expect(gh.writes).toEqual([]);
    expect(gh.rulesets.size).toBe(0);
  });

  it("refuses a repo outside the allowlist before any request to GitHub", async () => {
    const gh = new FakeGitHubClient({}, BASE_SHA);
    const requests = [vi.spyOn(gh, "getRepoInfo"), vi.spyOn(gh, "getRef"), vi.spyOn(gh, "listRulesets")];

    await expect(runReadySetup({ repo: "someone/else", to: "ubuntu-26.04", gh, runsDir })).rejects.toThrow(/allowlist/);

    for (const request of requests) expect(request).not.toHaveBeenCalled();
  });
});

describe("the Guard's status and arming", () => {
  const record = (verdict: "pass" | "review" | "block") =>
    ({ repo: REPO, prNumber: 101, fixSha: "b".repeat(40), verdict, checks: [] }) as never;

  it("posts success only for a pass", () => {
    expect(guardStatus({ verdict: "pass", checks: [] }).state).toBe("success");
    expect(guardStatus({ verdict: "block", checks: [{ id: "x", status: "block", detail: "" }] })).toMatchObject({
      state: "failure",
      description: "Merge Guard BLOCK: x"
    });
  });

  it("arms a pass on a ready/ base, never on the default branch or for review", async () => {
    const gh = new FakeGitHubClient({}, BASE_SHA);
    await gh.createRef(REPO, "ready/ubuntu-26.04", BASE_SHA);
    const ready = await gh.createDraftPr(REPO, "t", "b", "fix", "ready/ubuntu-26.04");
    const plain = await gh.createDraftPr(REPO, "t", "b", "fix2", "main");
    gh.prs.get(ready.number)!.head.sha = "b".repeat(40);
    gh.prs.get(plain.number)!.head.sha = "b".repeat(40);

    expect((await armIfPassed(gh, { ...record("review"), prNumber: ready.number })).armed).toBe(false);
    expect((await armIfPassed(gh, { ...record("pass"), prNumber: plain.number })).armed).toBe(false);
    expect((await armIfPassed(gh, { ...record("pass"), prNumber: ready.number })).armed).toBe(true);
    expect(gh.readied).toEqual([ready.number]);
    expect(gh.armed).toEqual([ready.number]);
    expect(gh.armedHeads).toEqual(["b".repeat(40)]);
  });
});
