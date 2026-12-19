import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { safeUrl } from "../src/report/render.js";
import { createReport, slackSummary } from "../src/report/report.js";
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
    expect(top.split("\n")[0]).toContain("incomplete");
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
  const firstLine = (markdown: string) => markdown.split("\n")[0];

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
