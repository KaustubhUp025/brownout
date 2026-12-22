// The report's "two keys" line per fix: the SonarQube gate, brownout/guard, and armed, merged or not armed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReport } from "../src/report/report.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { BASE_SHA, REPO } from "./fakes/verifierScenario.js";

const NIGHT = "20261220T200000Z-abcd";
const MERGE_SHA = "c0ffee1" + "0".repeat(33);
const PR = 7;
const GATE = { status: "OK", projectKey: "o_r", pullRequest: PR };

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-keys-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const entry = (event: string, data: object = {}) =>
  JSON.stringify({ ts: "2026-12-20T20:00:00.000Z", runId: "r", step: "night", event, data });

async function reportOf(guard: object, gh?: FakeGitHubClient): Promise<string> {
  const runs = path.join(dir, "runs", "2026-12-20");
  fs.mkdirSync(runs, { recursive: true });
  const results: Record<string, object> = {
    migrate: { outcome: "done", prUrl: `https://github.com/o/r/pull/${PR}`, prNumber: PR },
    verify: { gate: GATE, jobs: { old: [], new: [] } },
    guard
  };
  const stages = Object.entries(results).map(([stage, data]) => {
    fs.writeFileSync(path.join(runs, `${stage}.json`), JSON.stringify(data), "utf8");
    return entry("stage.completed", { repo: "o/r", baseSha: "a".repeat(40), stage, resultFile: `${stage}.json` });
  });
  fs.writeFileSync(path.join(runs, `night-${NIGHT}.jsonl`), [entry("night.started"), ...stages, entry("night.finished")].join("\n") + "\n");
  const made = await createReport({ nightId: NIGHT, runsDir: path.join(dir, "runs"), gh });
  // Without the zero-width spaces that keep names from turning into links.
  return fs.readFileSync(made.markdownFile, "utf8").replace(/\u200b/g, "");
}

const keysLine = (markdown: string) => markdown.split("\n").find((l) => l.includes("Two keys:")) ?? "";

function githubWith(pr: object): FakeGitHubClient {
  const gh = new FakeGitHubClient({}, BASE_SHA);
  gh.prs.set(PR, { number: PR, html_url: "u", draft: false, head: { sha: "b".repeat(40) }, state: "open", ...pr });
  return gh;
}

describe("report: two keys", () => {
  it("shows an armed fix with the gate link and the Guard verdict", async () => {
    const line = keysLine(await reportOf({ verdict: "pass", checks: [], armed: true }, githubWith({ autoMerge: true })));

    expect(line).toContain("[SonarQube gate OK](https://sonarcloud.io/dashboard?id=o_r&pullRequest=7)");
    expect(line).toContain("brownout/guard PASS");
    expect(line).toContain("armed, not merged yet");
    expect(line).not.toContain("not armed");
  });

  it("shows what GitHub merged and what held on the fix SHA", async () => {
    const fixSha = "b".repeat(40);
    const gh = githubWith({
      state: "closed",
      merged: true,
      mergeCommitSha: MERGE_SHA,
      mergedAt: "2026-12-20T21:00:00Z",
      base: { ref: "ready/ubuntu-26.04" }
    });
    gh.checkRuns.set(fixSha, [{ name: "SonarCloud Code Analysis", status: "completed", conclusion: "success", appId: 12526 }]);
    gh.commitStatuses.set(fixSha, [{ context: "brownout/guard", state: "success", description: "", updatedAt: "" }]);
    const receipt = { expectedHeadOid: fixSha, diffSha256: "0123456789abcdef".repeat(4) };
    const guard = { verdict: "pass", checks: [], armed: true, fixSha, baseSha: BASE_SHA, receipt };

    const line = keysLine(await reportOf(guard, gh));

    expect(line).toContain("brownout/guard PASS");
    expect(line).toContain(
      "merged into ready/ubuntu-26.04 by GitHub at 2026-12-20T21:00:00Z as c0ffee1; " +
        "at merge: SonarCloud (app 12526) success, brownout/guard success; head matches the armed SHA; " +
        "fork main unchanged; diff sha256 0123456789ab"
    );
  });

  it("shows a blocked fix as not armed, with the reason", async () => {
    const guard = { verdict: "block", checks: [{ id: "runs", status: "block", detail: "x" }], armed: false, notArmedReason: "the verdict is block" };
    const line = keysLine(await reportOf(guard, githubWith({})));

    expect(line).toContain("brownout/guard BLOCK");
    expect(line).toContain("not armed: the verdict is block");
  });

  it("does not claim a merge it could not read", async () => {
    const gh = githubWith({});
    gh.getPullRequest = async () => {
      throw new Error("HTTP 502");
    };
    const line = keysLine(await reportOf({ verdict: "pass", checks: [], armed: true }, gh));

    expect(line).toContain("armed (merge state not read from GitHub)");
    expect(line).not.toContain("merged (");
  });

  it("says only armed when GitHub was not asked", async () => {
    const line = keysLine(await reportOf({ verdict: "pass", checks: [], armed: true }));

    expect(line).toMatch(/, armed$/);
    expect(line).toContain(`brownout/guard PASS`);
    expect(REPO).toBeTruthy();
  });
});
