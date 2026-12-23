import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Provenance } from "../src/guard/provenance.js";
import { attentionLine, buildDocument, type Block } from "../src/report/document.js";
import type { TargetResult } from "../src/report/facts.js";
import { firstPage, type FirstPage } from "../src/report/firstPage.js";
import { forAPerson } from "../src/report/forAPerson.js";
import { renderHtml, renderMarkdown, safeUrl } from "../src/report/render.js";
import { createReport, slackSummary } from "../src/report/report.js";
import { leadLine } from "./fakes/leadLine.js";
import { newWorld, startNight } from "./fakes/nightScenario.js";

const NIGHT = "20261220T200000Z-abcd";
const HOSTILE = "[click](https://evil.example) @everyone <!channel> **bold** <img src=x> www.evil.example #1";
const WEBHOOK = "https://hooks.slack.com/services/T000/B000/secretvalue";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-report-"));
});

afterEach(() => {
  delete process.env.BROWNOUT_WEBHOOK_URL;
  fs.rmSync(dir, { recursive: true, force: true });
});

const entry = (event: string, data: object = {}, step = "night") =>
  JSON.stringify({ ts: "2026-12-20T20:00:00.000Z", runId: "r", step, event, data });

async function report(lines: string[]) {
  const runs = path.join(dir, "runs", "2026-12-20");
  fs.mkdirSync(runs, { recursive: true });
  fs.writeFileSync(path.join(runs, `night-${NIGHT}.jsonl`), lines.join("\n") + "\n", "utf8");
  const made = await createReport({ nightId: NIGHT, runsDir: path.join(dir, "runs") });
  return {
    facts: made.facts,
    markdown: fs.readFileSync(made.markdownFile, "utf8"),
    html: fs.readFileSync(made.htmlFile, "utf8")
  };
}

function everyFile(root: string): string {
  return fs
    .readdirSync(root, { recursive: true })
    .map((f) => path.join(root, String(f)))
    .filter((f) => fs.statSync(f).isFile())
    .map((f) => fs.readFileSync(f, "utf8"))
    .join("\n");
}

describe("report", () => {
  it("says at the top that a ledger has invalid lines and no night.finished", async () => {
    const { markdown, html } = await report([entry("night.started"), '{"ts": "2026-12']);

    const top = markdown.split("## Run facts")[0];
    expect(leadLine(markdown)).toContain("incomplete");
    expect(top).toContain("invalid lines: 2");
    expect(top).toContain("no night.finished");
    expect(markdown).toContain("End: not recorded");
    expect(markdown).not.toContain("Nothing was recorded");
    expect(html).toContain('class="warning"');
  });

  it("shows a failure buried inside a stage, a missing log and a missing result file", async () => {
    const { markdown } = await report([
      entry("night.started"),
      entry("failed", { error: "push rejected by the remote" }, "push_branch"),
      entry("detected", { workflow: "CI", job: "axe" }, "log.missing"),
      entry("boundary_failed", { violations: ["a test was deleted"] }, "migrator.rejected"),
      entry("warning", { reason: "workflow could not be parsed" }, "parser"),
      entry("stage.completed", { repo: "o/r", baseSha: "a".repeat(40), stage: "guard", file: path.join(dir, "gone.json") }),
      entry("night.finished")
    ]);

    expect(markdown).toContain("push rejected by the remote");
    expect(markdown).toContain("Missing log: CI / axe");
    expect(markdown).toContain("a test was deleted");
    expect(markdown.split("## Not covered")[1]).toContain("workflow could not be parsed");
    expect(markdown).toContain("Result file is missing or unreadable");
    expect(markdown).toContain("Merge Guard: no verdict recorded");
  });

  /** A finished night of one target, with the given result file for each stage. */
  function reportOf(results: Record<string, object>) {
    const runs = path.join(dir, "runs", "2026-12-20");
    fs.mkdirSync(runs, { recursive: true });
    const stages = Object.entries(results).map(([stage, data]) => {
      fs.writeFileSync(path.join(runs, `${stage}.json`), JSON.stringify(data), "utf8");
      return entry("stage.completed", { repo: "o/r", baseSha: "a".repeat(40), stage, resultFile: `${stage}.json` });
    });
    return report([entry("night.started"), ...stages, entry("night.finished")]);
  }

  const canaryOf = (verdict: string) => ({ jobs: [{ workflowName: "CI", name: "axe", verdict }] });
  const firstLine = leadLine;

  it("says on the first line that a regression has no forward fix", async () => {
    const { facts, markdown } = await reportOf({
      canary: canaryOf("environment-regression"),
      migrate: { outcome: "no-change", reason: "no released version supports the image" }
    });

    const line = "Needs your attention: 1 job(s) regressed in o/r and there is no fix.";
    expect(firstLine(markdown)).toBe(line);
    expect(slackSummary(facts)).toContain("job(s) regressed in o/r and there is no fix");
  });

  it("says on the first line that a fix without a verdict was not checked to the end", async () => {
    const { markdown } = await reportOf({
      canary: canaryOf("environment-regression"),
      migrate: { outcome: "done", prUrl: "https://github.com/o/r/pull/7", prNumber: 7 }
    });

    expect(firstLine(markdown)).toBe(
      "Needs your attention: 1 job(s) regressed in o/r and its fix pull request was not checked to the end."
    );
  });

  it("says that nothing needs attention after a night with no regression", async () => {
    const { markdown } = await reportOf({ canary: canaryOf("pass") });

    expect(firstLine(markdown)).toBe("Nothing needs your attention.");
  });

  describe("the note of a Guard pass", () => {
    const merged = (extra: object = {}): Provenance => ({
      outcome: "merged",
      base: "ready/ubuntu-26.04",
      headAtMerge: "b".repeat(40),
      headMatches: true,
      checksAtMerge: [],
      statusesAtMerge: [],
      sonarPinned: true,
      guardGreen: true,
      forkMainUnchanged: true,
      mergeIntoReady: true,
      ...extra
    });

    async function lineFor(guard: object, fix?: Provenance) {
      const { facts, markdown } = await reportOf({ guard: { verdict: "pass", checks: [], ...guard } });
      facts.results[0].fix = fix;
      return { line: attentionLine(facts), slack: slackSummary(facts), markdown };
    }

    it("has no note for a merged fix", async () => {
      const { line, slack } = await lineFor({ armed: true }, merged());
      expect(line).toBe("Nothing needs your attention.");
      expect(slack).toContain("Nothing needs your attention.");
    });

    it("still notes a merge whose head does not match or whose fork main moved", async () => {
      for (const extra of [{ headMatches: false }, { forkMainUnchanged: false }]) {
        const { line } = await lineFor({ armed: true }, merged(extra));
        expect(line).toBe("Needs your attention: the merge of the fix for o/r needs a look.");
      }
    });

    it.each(["headMatches", "sonarPinned", "guardGreen", "forkMainUnchanged", "mergeIntoReady"])(
      "notes a merge whose %s alone is false",
      async (field) => {
        const { line } = await lineFor({ armed: true }, merged({ [field]: false }));
        expect(line).toContain("the merge of the fix for");
        expect(line).toContain("needs a look");
      }
    );

    it("says an armed and open fix is not merged by GitHub yet", async () => {
      const { line, slack } = await lineFor({ armed: true }, { outcome: "waiting", autoMerge: true });
      const note = "the fix pull request for o/r is armed and GitHub has not merged it yet";
      expect(line).toBe(`Needs your attention: ${note}.`);
      expect(slack).toContain(note);
    });

    it("says when the merge state of an armed fix was not read", async () => {
      const note = "Needs your attention: the fix pull request for o/r is armed; its merge state was not read from GitHub.";
      expect((await lineFor({ armed: true }, { outcome: "unknown", reason: "offline" })).line).toBe(note);
      expect((await lineFor({ armed: true })).line).toBe(note);
    });

    it("keeps the text of today for a fix that is not armed", async () => {
      const note = "Needs your attention: the fix pull request for o/r is waiting for your review.";
      expect((await lineFor({ armed: false, notArmedReason: "x" }, { outcome: "waiting", autoMerge: false })).line).toBe(note);
      expect((await lineFor({})).line).toBe(note);
    });

    it("says a fix pull request was closed without a merge, armed or not", async () => {
      const note = "the fix pull request for o/r was closed without a merge";
      for (const guard of [{ armed: true }, { armed: false, notArmedReason: "x" }]) {
        const { line, slack } = await lineFor(guard, { outcome: "closed", closedAt: "2026-12-21T10:00:00Z" });
        expect(line).toBe(`Needs your attention: ${note}.`);
        expect(slack).toContain(note);
      }
    });

    it("says closed without a merge in the Two keys line, with the time when it is recorded", async () => {
      const twoKeys = async (guard: object, fix: Provenance) => {
        const { facts } = await reportOf({ guard: { verdict: "pass", checks: [], ...guard } });
        facts.results[0].fix = fix;
        return renderMarkdown(buildDocument(facts)).split("\n").find((l) => l.includes("Two keys:")) ?? "";
      };
      for (const guard of [{ armed: true }, { armed: false, notArmedReason: "x" }]) {
        const withTime = await twoKeys(guard, { outcome: "closed", closedAt: "2026-12-21T10:00:00Z" });
        expect(withTime).toMatch(/, closed without a merge at 2026-12-21T10:00:00Z$/);
        const without = await twoKeys(guard, { outcome: "closed" });
        expect(without).toMatch(/, closed without a merge$/);
        expect(without).not.toContain("not armed");
        expect(without).not.toContain("not merged yet");
      }
    });
  });

  describe("jobs that were not judged", () => {
    const run = (url: string, failedStep?: string) => ({ workflowName: "CI", name: "axe", conclusion: "failure", url, failedStep });
    const bothFail = (control?: string, canary?: string) => ({
      workflowName: "CI",
      name: "axe",
      verdict: "both-fail",
      control: run("https://github.com/o/r/actions/runs/1", control),
      canary: run("https://github.com/o/r/actions/runs/2", canary)
    });
    const regressedJob = { workflowName: "CI", name: "build", verdict: "environment-regression" };
    const canaryRun = (jobs: object[]) => reportOf({ canary: { from: "ubuntu-24.04", to: "ubuntu-26.04", jobs } });
    const differ = "The failed steps differ, so a problem of the new image may be hidden here.";

    it("names both failed steps and warns when they differ", async () => {
      const { markdown } = await canaryRun([bothFail("Run tsc", "Run lint")]);
      expect(markdown).toContain("Regressed jobs: none among the judged jobs.");
      expect(markdown).not.toContain("Regressed jobs: none.");
      expect(markdown).toContain("Not judged: CI / axe: both-fail:");
      expect(markdown).toContain("runs/1");
      expect(markdown).toContain("runs/2");
      expect(markdown).toContain("Failed steps: ubuntu-24.04: Run tsc; ubuntu-26.04: Run lint");
      expect(markdown).toContain(differ);
    });

    it("does not warn when the failed step is the same", async () => {
      const { markdown } = await canaryRun([bothFail("Run tsc", "Run tsc")]);
      expect(markdown).toContain("Failed steps: ubuntu-24.04: Run tsc; ubuntu-26.04: Run tsc");
      expect(markdown).not.toContain(differ);
    });

    it("says not recorded for a missing step and does not warn", async () => {
      const { markdown } = await canaryRun([bothFail(undefined, "Run lint"), bothFail()]);
      expect(markdown).toContain("Failed steps: ubuntu-24.04: not recorded; ubuntu-26.04: Run lint");
      expect(markdown).toContain("Failed steps: ubuntu-24.04: not recorded; ubuntu-26.04: not recorded");
      expect(markdown).not.toContain(differ);
    });

    it("lists an incomplete job after a regressed one without failed steps", async () => {
      const { markdown } = await canaryRun([
        { workflowName: "CI", name: "axe", verdict: "incomplete", control: run("https://github.com/o/r/actions/runs/1"), canary: null },
        regressedJob
      ]);
      expect(markdown).toContain("Regressed job: CI / build:");
      expect(markdown).not.toContain("Regressed jobs: none");
      expect(markdown).toContain("Not judged: CI / axe: incomplete:");
      expect(markdown).not.toContain("Failed steps:");
      expect(markdown.indexOf("Regressed job: CI / build")).toBeLessThan(markdown.indexOf("Not judged: CI / axe"));
    });

    it("leaves a target with only passing jobs as it was", async () => {
      const { markdown } = await canaryRun([{ workflowName: "CI", name: "axe", verdict: "pass" }]);
      expect(markdown).toContain("Regressed jobs: none. ");
      expect(markdown).not.toContain("Not judged");
      expect(markdown).not.toContain("among the judged jobs");
    });
  });

  it("reads the result files of a night although its ledger hides their folder", async () => {
    const night = await startNight(dir, newWorld());
    const made = await createReport({ nightId: night.nightId, runsDir: path.join(dir, "runs") });

    const ledger = fs.readFileSync(night.ledgerFile, "utf8");
    expect(ledger).toContain("<tmp>");
    expect(ledger).not.toContain(JSON.stringify(dir).slice(1, -1));
    expect(made.facts.problems).toEqual([]);
    expect(made.facts.results[0].stages.guard?.data?.verdict).toBe("pass");
  });

  it("keeps hostile job names from adding links, mentions or formatting", async () => {
    const night = await startNight(dir, { ...newWorld(), regressedJob: HOSTILE });
    const made = await createReport({ nightId: night.nightId, runsDir: path.join(dir, "runs") });
    const markdown = fs.readFileSync(made.markdownFile, "utf8");
    const html = fs.readFileSync(made.htmlFile, "utf8");

    expect(markdown).toContain("click");
    expect(markdown).not.toMatch(/(?<!\\)\[click|\]\(https:\/\/evil|https:\/\/evil|www\.evil|@everyone|<!channel>|<img|(?<!\\)\*\*bold| #1/);
    expect(html).not.toMatch(/<img|<!channel|<script|href="https:\/\/evil/);
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).toContain('href="https://github.com/o/r/pull/7"');

    made.facts.results[0].repo = HOSTILE;
    const slack = slackSummary(made.facts);
    expect(slack).not.toMatch(/https:\/\/evil|www\.evil|@everyone|<!channel>|\*\*bold|<img/);
    expect(slack).toContain("<https://github.com/o/r/pull/7|open>");
  });

  it("hides local folders that result files and entries carry into the reports and the Slack text", async () => {
    const inHome = path.join(os.homedir(), "keys", "id");
    const inTmp = path.join(os.tmpdir(), "npm-debug.log");
    const inCwd = path.join(process.cwd(), "src", "cli.ts");
    const runs = path.join(dir, "runs", "2026-12-20");
    fs.mkdirSync(runs, { recursive: true });
    const evidence = [`cannot read ${inHome}`, inTmp, inCwd];
    const diagnosis = { workflow: "CI", job: "axe", component: inHome, evidence };
    fs.writeFileSync(path.join(runs, "diagnosis.json"), JSON.stringify({ diagnoses: [diagnosis] }), "utf8");
    const stage = { repo: inHome, baseSha: "a".repeat(40), stage: "diagnose", resultFile: "diagnosis.json" };

    const { facts, markdown, html } = await report([
      entry("night.started"),
      entry("stage.completed", stage),
      entry("stage.failed", { repo: "o/r", stage: "verify", reason: `ENOENT ${inCwd}` }),
      entry("night.finished")
    ]);

    // Escaping doubles backslashes and puts zero-width spaces into names; both are undone to compare.
    const plain = (text: string) => text.replace(/\u200b/g, "").replace(/\\\\/g, "\\");
    for (const text of [markdown, html, slackSummary(facts)].map(plain)) {
      for (const folder of [os.homedir(), os.tmpdir(), process.cwd()]) expect(text).not.toContain(folder);
      expect(text).toContain("keys");
    }
    expect(html).toContain("&lt;tmp&gt;");
  });

  it("links only to GitHub and SonarQube Cloud", () => {
    expect(safeUrl("https://github.com/o/r")).toBe("https://github.com/o/r");
    expect(safeUrl("https://sonarcloud.io/x")).toBe("https://sonarcloud.io/x");
    for (const bad of ["http://github.com/o", "https://github.com.evil.example/", "https://a@github.com/", "javascript:alert(1)"]) {
      expect(safeUrl(bad)).toBeNull();
    }
  });

  it("never writes the webhook address, also when a post fails", async () => {
    process.env.BROWNOUT_WEBHOOK_URL = WEBHOOK;
    const world = newWorld();
    world.failing.verify = `could not reach ${WEBHOOK}`;
    const night = await startNight(dir, world, { hours: 0.5 });
    const posted: string[] = [];
    const failing: typeof fetch = async (url, init) => {
      posted.push(String(init?.body));
      throw new Error(`connect failed for ${String(url)}`);
    };

    const made = await createReport({ nightId: night.nightId, runsDir: path.join(dir, "runs"), slack: true, fetchFn: failing });

    expect(made.posted).toBe(false);
    expect(posted).toHaveLength(1);
    expect(posted[0]).not.toContain("secretvalue");
    const written = everyFile(dir);
    expect(written).toContain("slack.failed");
    expect(written).toContain("The Slack post failed");
    expect(written).not.toContain("secretvalue");
  });

  it("posts only to hooks.slack.com", async () => {
    process.env.BROWNOUT_WEBHOOK_URL = "https://evil.example/secretvalue";
    const night = await startNight(dir, newWorld(), { hours: 0.1 });
    let calls = 0;
    const counting: typeof fetch = async () => {
      calls++;
      return new Response("ok");
    };
    const options = { nightId: night.nightId, runsDir: path.join(dir, "runs"), slack: true, fetchFn: counting };

    expect((await createReport(options)).posted).toBe(false);
    expect(calls).toBe(0);
    process.env.BROWNOUT_WEBHOOK_URL = WEBHOOK;
    expect((await createReport(options)).posted).toBe(true);
    expect(calls).toBe(1);
    expect(everyFile(dir)).not.toContain("secretvalue");
  });
});

describe("report section For a person", () => {
  const PR = "https://github.com/o/dba-master/pull/3";
  const regressed = (name = "build") => ({ workflowName: "CI", name, verdict: "environment-regression" });
  const check = (id: string, status: string, detail = `${id} detail`) => ({ id, status, detail });

  function target(repo: string, data: Record<string, object>): TargetResult {
    const stages = Object.fromEntries(
      Object.entries(data).map(([stage, d]) => [stage, { detail: "", reused: false, data: d as Record<string, any> }])
    );
    return { repo, baseSha: "a".repeat(40), stages };
  }

  const diagnosis = (extra: object = {}) => ({
    workflow: "CI",
    job: "build",
    failedStep: "Run tsc",
    component: "typescript",
    kind: "removed-tool",
    evidence: ["2026-12-20T20:00:01.1234567Z tsc: command not found"],
    fixSurface: [],
    ...extra
  });
  const runStep = (declared: string) => ({ path: ".github/workflows/ci.yml", line: 12, declared, kind: "run-step" });
  const kiwi = (declared: string) =>
    target("o/kiwi-js", {
      canary: { jobs: [regressed()] },
      diagnose: {
        diagnoses: [
          diagnosis({ signatureId: "removed-tool-tsc", needsHuman: true, reason: "only a workflow change fixes it", fixSurface: [runStep(declared)] })
        ]
      },
      migrate: { outcome: "no-change", reason: "refused" }
    });

  it("asks for a review of a fix pull request that the Guard wants reviewed", () => {
    const [entry] = forAPerson(
      target("o/dba-master", {
        canary: { jobs: [regressed()] },
        diagnose: { diagnoses: [diagnosis({ component: "pg", fixSurface: [{ path: "package.json", line: 1, declared: "pg", kind: "dependency" }] })] },
        migrate: { outcome: "done", prUrl: PR, prNumber: 3 },
        guard: { verdict: "review", checks: [check("review_rules", "review", "a lockfile changed"), check("runs", "pass")] }
      })
    );

    expect(entry.broke).toEqual(["CI / build: failed step Run tsc; tsc: command not found"]);
    expect(entry.why).toBe("review_rules: a lockfile changed");
    expect(entry.next).toEqual(["Review and decide on ", { label: "#3", url: PR }, "."]);
  });

  it("takes the older needsHuman form without a pull request", () => {
    const [entry] = forAPerson(
      target("o/dba-master", {
        canary: { jobs: [regressed()] },
        diagnose: { diagnoses: [diagnosis({ needsHuman: true, reason: "no log excerpt" })] }
      })
    );

    expect(entry.why).toBe("no log excerpt");
    expect(entry.next).toEqual(["A person must decide; Brownout has no tested suggestion."]);
  });

  it("suggests the project's own copy for a run-step, with an example only for `run: <tool>`", () => {
    for (const declared of ["run: tsc", "- run: tsc"]) {
      const [entry] = forAPerson(kiwi(declared));
      expect(entry.next).toEqual([
        "Suggested change, not tested: in `.github/workflows/ci.yml:12`, call the project's own copy, for example `run: npx --no-install tsc`. The project must declare `typescript`. A later step may still fail."
      ]);
      expect(entry.why).toBe("only a workflow change fixes it");
    }
    const [chained] = forAPerson(kiwi("run: tsc && npm test"));
    expect(chained.next).toEqual([
      "Suggested change, not tested: in `.github/workflows/ci.yml:12`, call the project's own copy. The project must declare `typescript`. A later step may still fail."
    ]);
  });

  it("says no log line was recorded for an empty surface without evidence", () => {
    const [entry] = forAPerson(
      target("o/EX-Installer", {
        canary: { jobs: [regressed()] },
        diagnose: { diagnoses: [diagnosis({ evidence: [], failedStep: undefined, fixSurface: [] })] },
        migrate: { outcome: "no-change", reason: "nothing to change" }
      })
    );

    expect(entry.broke).toEqual(["CI / build: failed step not recorded; no log line recorded"]);
    expect(entry.next).toEqual(["A person must decide; Brownout has no tested suggestion."]);
  });

  it("lists at most 5 failing checks of a blocked fix and links the pull request", () => {
    const checks = ["runs", "jobs_success", "regression_fixed", "a", "b", "c", "d"].map((id) => check(id, "block"));
    const [entry] = forAPerson(
      target("o/motion-render", {
        canary: { jobs: [regressed()] },
        migrate: { outcome: "done", prUrl: PR, prNumber: 3 },
        guard: { verdict: "block", checks: [...checks, check("ok", "pass")] }
      })
    );

    expect(entry.why).toBe(
      "runs: runs detail; jobs_success: jobs_success detail; regression_fixed: regression_fixed detail; a: a detail; b: b detail; and 2 more"
    );
    expect(entry.next).toEqual(["Do not merge ", { label: "#3", url: PR }, " as it is; the failing checks are listed above."]);
  });

  it("gives no entry for a Guard pass, no regression or a fix still without a verdict", () => {
    const jobs = [regressed()];
    expect(forAPerson(target("o/quote-selection", { canary: { jobs }, migrate: { prUrl: PR }, guard: { verdict: "pass", checks: [] } }))).toEqual([]);
    expect(forAPerson(target("o/unchanged", { canary: { jobs: [{ ...regressed(), verdict: "pass" }] }, migrate: { outcome: "no-change" } }))).toEqual([]);
    expect(forAPerson(target("o/unchanged", {}))).toEqual([]);
    expect(forAPerson(target("o/waiting", { canary: { jobs }, migrate: { prUrl: PR, prNumber: 3 } }))).toEqual([]);
  });

  it("does not link a pull request outside github.com", () => {
    const [entry] = forAPerson(
      target("o/r", {
        canary: { jobs: [regressed()] },
        migrate: { prUrl: "https://evil.example/pull/1", prNumber: 1 },
        guard: { verdict: "review", checks: [check("x", "review")] }
      })
    );
    expect(entry.next).toEqual(["Review and decide on ", "the fix pull request (no link recorded)", "."]);
  });

  /** One night with the given targets, each with result files per stage. */
  async function night(targets: Record<string, Record<string, object>>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-person-"));
    try {
      const runs = path.join(dir, "runs", "2026-12-20");
      fs.mkdirSync(runs, { recursive: true });
      const lines = [entry("night.started")];
      for (const [repo, stages] of Object.entries(targets)) {
        for (const [stage, data] of Object.entries(stages)) {
          const file = `${repo.replace("/", "_")}-${stage}.json`;
          fs.writeFileSync(path.join(runs, file), JSON.stringify(data), "utf8");
          lines.push(entry("stage.completed", { repo, baseSha: "a".repeat(40), stage, resultFile: file }));
        }
      }
      lines.push(entry("night.finished"));
      fs.writeFileSync(path.join(runs, `night-${NIGHT}.jsonl`), lines.join("\n") + "\n", "utf8");
      const made = await createReport({ nightId: NIGHT, runsDir: path.join(dir, "runs") });
      return { markdown: fs.readFileSync(made.markdownFile, "utf8"), html: fs.readFileSync(made.htmlFile, "utf8") };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it("puts the section directly after Result per target, and only when a person is needed", async () => {
    const { markdown } = await night({
      "o/dba-master": {
        canary: { jobs: [regressed()] },
        migrate: { outcome: "done", prUrl: PR, prNumber: 3 },
        guard: { verdict: "review", checks: [check("review_rules", "review")] }
      }
    });
    const afterResults = markdown.split("## Result per target")[1];
    expect(afterResults).toContain("## For a person");
    expect(afterResults.indexOf("## For a person")).toBeLessThan(afterResults.indexOf("## Re-checks"));
    expect(markdown).toContain("Next step: Review and decide on [#\u200b3](" + PR + ").");

    const quiet = await night({ "o/quote-selection": { canary: { jobs: [regressed()] }, guard: { verdict: "pass", checks: [] } } });
    expect(quiet.markdown).not.toContain("For a person");
  });

  it("treats a diagnosis as untrusted text", async () => {
    const hostile = "<script>alert(1)</script> [click](https://evil.example) @everyone";
    const { markdown, html } = await night({
      "o/r": {
        canary: { jobs: [regressed()] },
        diagnose: { diagnoses: [diagnosis({ evidence: [`2026-12-20T20:00:01Z ${hostile}`], needsHuman: true, reason: hostile })] }
      }
    });

    expect(markdown).toContain("## For a person");
    expect(markdown).not.toMatch(/<script|(?<!\\)\[click|\]\(https:\/\/evil|@everyone/);
    expect(html).not.toMatch(/<script|href="https:\/\/evil/);
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("report first page files", () => {
  const PR = "https://github.com/o/r/pull/3";
  const regressed = { workflowName: "CI", name: "build", verdict: "environment-regression" };
  const canary = (to = "ubuntu-26.04") => ({ from: "ubuntu-24.04", to, jobs: [regressed] });
  const migrated = (prUrl = PR) => ({ outcome: "done", prUrl, prNumber: 3 });
  const diagnose = (extra: object) => ({
    diagnoses: [{ workflow: "CI", job: "build", component: "typescript", kind: "os-support", method: "signature", fixSurface: [], ...extra }]
  });

  interface Target {
    repo: string;
    baseSha?: string;
    stages: Record<string, object>;
  }

  /** One night with the given targets, each with a result file per stage, made into the two report files. */
  async function nightOf(targets: Target[], options: { finished?: boolean } = {}) {
    const runs = path.join(dir, "runs", "2026-12-20");
    fs.mkdirSync(runs, { recursive: true });
    const lines = [entry("night.started")];
    targets.forEach((t, i) => {
      for (const [stage, data] of Object.entries(t.stages)) {
        const file = `${i}-${stage}.json`;
        fs.writeFileSync(path.join(runs, file), JSON.stringify(data), "utf8");
        lines.push(entry("stage.completed", { repo: t.repo, baseSha: t.baseSha ?? "a".repeat(40), stage, resultFile: file }));
      }
    });
    if (options.finished !== false) lines.push(entry("night.finished"));
    fs.writeFileSync(path.join(runs, `night-${NIGHT}.jsonl`), lines.join("\n") + "\n", "utf8");
    const made = await createReport({ nightId: NIGHT, runsDir: path.join(dir, "runs") });
    const markdown = fs.readFileSync(made.markdownFile, "utf8");
    const html = fs.readFileSync(made.htmlFile, "utf8");
    return {
      facts: made.facts,
      markdown,
      html,
      /** Everything before `<details>`, and before `## Full evidence`. */
      htmlPage: html.split("<details>")[0],
      markdownPage: markdown.split("## Full evidence")[0]
    };
  }

  const anchors = (page: string): string[] => [...page.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);

  /** The value, and its exact text in HTML and in Markdown. */
  const HOSTILE_VALUES = [
    { value: "<script>alert(1)</script>", html: "&lt;script&gt;alert(1)&lt;/script&gt;", markdown: "&lt;script&gt;alert(1)&lt;/script&gt;" },
    { value: '"><img src=x>', html: "&quot;&gt;&lt;img src=x&gt;", markdown: '"&gt;&lt;img src=x&gt;' },
    { value: "[x](http://evil.example)", html: "[x](http://evil.example)", markdown: "\\[x\\](http:\u200b//evil.example)" },
    { value: "*b*", html: "*b*", markdown: "\\*b\\*" }
  ];

  interface Field {
    name: string;
    targets(value: string): Target[];
    html(escaped: string): string;
    markdown(escaped: string): string;
  }

  const FIELDS: Field[] = [
    {
      // Two results of one repo, so that the row shows the whole name and not only its last part.
      name: "repo name",
      targets: (v) => ["1", "2"].map((n) => ({ repo: `o/${v}`, baseSha: n.repeat(40), stages: { canary: canary() } })),
      html: (h) => `<strong>o/${h} at 1111111</strong>`,
      markdown: (m) => `- o/${m} at 1111111: No fix.`
    },
    {
      name: "component",
      targets: (v) => [{ repo: "o/r", stages: { canary: canary(), diagnose: diagnose({ component: v }) } }],
      html: (h) => `<p>${h} does not support ubuntu-26.04.</p>`,
      markdown: (m) => `- r: No fix. ${m} does not support ubuntu-26.04.`
    },
    {
      name: "to label",
      targets: (v) => [{ repo: "o/r", stages: { canary: canary(v), diagnose: diagnose({ component: "pg" }) } }],
      html: (h) => `<p>pg does not support ${h}.</p>`,
      markdown: (m) => `- r: No fix. pg does not support ${m}.`
    },
    {
      name: "failing check id",
      targets: (v) => [
        { repo: "o/r", stages: { canary: canary(), migrate: migrated(), guard: { verdict: "block", checks: [{ id: v, status: "block", detail: "d" }] } } }
      ],
      html: (h) => `: the Merge Guard blocked it (${h}).</p>`,
      markdown: (m) => `: the Merge Guard blocked it (${m}).`
    },
    {
      name: "fix surface path",
      targets: (v) => {
        const surface = [{ kind: "run-step", path: v, line: 12, declared: "run: tsc" }];
        const removed = diagnose({ kind: "removed-tool", signatureId: "removed-tool-tsc", fixSurface: surface });
        return [{ repo: "o/r", stages: { canary: canary(), diagnose: removed } }];
      },
      html: (h) => `<p class="next">Change ${h}:12 to npx --no-install tsc (not tested).</p>`,
      markdown: (m) => `Change ${m}:12 to npx --no-install tsc (not tested).`
    }
  ];

  for (const field of FIELDS) {
    for (const hostile of HOSTILE_VALUES) {
      it(`keeps ${JSON.stringify(hostile.value)} as the ${field.name} text on the first page`, async () => {
        const { htmlPage, markdownPage } = await nightOf(field.targets(hostile.value));

        expect(htmlPage).toContain(field.html(hostile.html));
        expect(markdownPage).toContain(field.markdown(hostile.markdown));
        expect(htmlPage).not.toMatch(/<script|<img/);
        expect(markdownPage).not.toMatch(/<script|<img|(?<!\\)\]\(http:/);
        expect(anchors(htmlPage).filter((href) => !href.startsWith("https://github.com/"))).toEqual([]);
      });
    }
  }

  describe("a pull request address", () => {
    const review = (prUrl: string): Target[] => [{ repo: "o/r", stages: { canary: canary(), migrate: migrated(prUrl), guard: { verdict: "review", checks: [] } } }];

    it.each(["javascript:alert(1)", "https://evil.example/"])("gives no link on the first page for %s", async (address) => {
      const { htmlPage, markdownPage } = await nightOf(review(address));

      expect(htmlPage).toContain('<p class="next">Review #3 and decide.</p>');
      expect(htmlPage).not.toContain("<a ");
      expect(htmlPage).not.toContain("href");
      expect(htmlPage).not.toContain("evil.example");
      expect(htmlPage).not.toContain("javascript");
      expect(markdownPage).toContain("Review #\u200b3 and decide.");
      expect(markdownPage).not.toMatch(/(?<!\\)\]\(/);
      expect(markdownPage).not.toContain("evil.example");
      expect(markdownPage).not.toContain("javascript");
    });

    it("gives a link on the first page for a github.com address", async () => {
      const { htmlPage, markdownPage } = await nightOf(review(PR));

      expect(htmlPage).toContain(`<p class="next">Review <a href="${PR}">#3</a> and decide.</p>`);
      expect(markdownPage).toContain(`Review [#\u200b3](${PR}) and decide.`);
    });
  });

  it("puts the warning of an incomplete ledger before the evidence in both files", async () => {
    const { html, markdown } = await nightOf([{ repo: "o/r", stages: { canary: canary() } }], { finished: false });

    const htmlWarning = html.indexOf('<p class="warning">The ledger has no night.finished entry.</p>');
    expect(htmlWarning).toBeGreaterThanOrEqual(0);
    expect(htmlWarning).toBeLessThan(html.indexOf("<details>"));
    const markdownWarning = markdown.indexOf("> The ledger has no night.finished entry.");
    expect(markdownWarning).toBeGreaterThanOrEqual(0);
    expect(markdownWarning).toBeLessThan(markdown.indexOf("## Full evidence"));
  });

  it("has every text of the evidence after `<details>` and after `## Full evidence`, and none before", async () => {
    const { facts, html, markdown, htmlPage, markdownPage } = await nightOf([
      {
        repo: "o/r",
        stages: {
          canary: canary(),
          diagnose: diagnose({ evidence: ["2026-12-20T20:00:01Z tsc: command not found"] }),
          migrate: migrated(),
          guard: { verdict: "review", checks: [{ id: "review_rules", status: "review", detail: "a lockfile changed" }] }
        }
      }
    ]);
    const page: FirstPage = firstPage(facts);
    const blocks = buildDocument(facts);
    const evidenceHtml = (block: Block): string =>
      renderHtml("t", page, [block]).split('<div class="evidence">\n')[1].split("\n</div>")[0];
    const htmlEvidence = html.slice(html.indexOf("<details>"));
    const markdownEvidence = markdown.slice(markdown.indexOf("## Full evidence"));

    expect(blocks.length).toBeGreaterThan(10);
    expect(markdownEvidence.length).toBeLessThan(markdown.length);
    expect(htmlEvidence.length).toBeLessThan(html.length);
    for (const block of blocks) {
      const inMarkdown = renderMarkdown([block]).trim();
      expect(markdownEvidence).toContain(inMarkdown);
      expect(markdownPage).not.toContain(inMarkdown);
      const inHtml = evidenceHtml(block);
      expect(htmlEvidence).toContain(inHtml);
      expect(htmlPage).not.toContain(inHtml);
    }
  });

  it("has an HTML file without script, style attribute, event handler or http: address, with its Content-Security-Policy", async () => {
    const { html } = await nightOf([
      {
        repo: "o/r",
        stages: { canary: canary(), diagnose: diagnose({ component: "<script>alert(1)</script>" }), migrate: migrated(), guard: { verdict: "review", checks: [] } }
      },
      { repo: "o/quiet", stages: { canary: { from: "ubuntu-24.04", to: "ubuntu-26.04", jobs: [{ workflowName: "CI", name: "build", verdict: "pass" }] } } }
    ]);

    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; does not support ubuntu-26.04.");
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toContain("http:");
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`);
  });
});
