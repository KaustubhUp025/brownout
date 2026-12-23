import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Provenance } from "../src/guard/provenance.js";
import { attentionLine, buildDocument } from "../src/report/document.js";
import type { ReportFacts, TargetResult } from "../src/report/facts.js";
import { morningLines } from "../src/report/morning.js";
import { createReport, slackSummary } from "../src/report/report.js";

const NIGHT = "20261220T200000Z-abcd";
const PR = "https://github.com/o/r/pull/3";
const NOTHING = "Nothing needs your attention.";
const HOUR = 3_600_000;

const facts = (extra: Partial<ReportFacts> = {}): ReportFacts => ({
  nightId: NIGHT,
  problems: [],
  aliveMs: 30 * 60_000,
  heartbeats: 0,
  gaps: [],
  resumes: 0,
  workCycles: 0,
  unchangedCycles: 0,
  failedCycles: 0,
  results: [],
  rechecks: [],
  recheckRegressions: [],
  wrong: [],
  remediations: [],
  stageFailures: 0,
  handoffs: [],
  needsHuman: false,
  budgetReached: false,
  cost: { recordedUsd: 0, unknownRuns: 0, countedUsd: 0 },
  notCovered: [],
  ...extra
});

const regressed = { workflowName: "CI", name: "build", verdict: "environment-regression" };

function target(repo: string, data: Record<string, object>, options: { reused?: boolean; fix?: Provenance } = {}): TargetResult {
  const stages = Object.fromEntries(
    Object.entries(data).map(([stage, d]) => [stage, { detail: "", reused: options.reused === true && stage === "migrate", data: d as Record<string, any> }])
  );
  return { repo, baseSha: "a".repeat(40), stages, fix: options.fix };
}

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

const PROOFS = ["headMatches", "sonarPinned", "guardGreen", "forkMainUnchanged", "mergeIntoReady"] as const;

const withFix = (verdict: string, fix?: Provenance, reused = false) =>
  target("o/kiwi", { migrate: { prUrl: PR, prNumber: 3 }, guard: { verdict, checks: [] } }, { fix, reused });

/** The lines between the greeting and the cost sentence. */
const fixLines = (results: TargetResult[]) => morningLines(facts({ results }), NOTHING).slice(1, -2);

describe("morningLines", () => {
  it("tells a night with one merged, one blocked (reused) and three unfixed repos", () => {
    const results = [
      target("o/ubuntu-fix", { canary: { jobs: [regressed] }, migrate: { prUrl: PR, prNumber: 3 }, guard: { verdict: "pass", checks: [] } }, { fix: merged() }),
      target("o/blocked-one", { canary: { jobs: [regressed] }, migrate: { prUrl: PR, prNumber: 4 }, guard: { verdict: "block", checks: [] } }, { reused: true }),
      ...["a-one", "b-two", "c-three"].map((name) => target(`o/${name}`, { canary: { jobs: [regressed] }, migrate: { outcome: "no-change", reason: "x" } }))
    ];
    const night = facts({ results, aliveMs: 2 * HOUR + 5 * 60_000, cost: { recordedUsd: 1.5, unknownRuns: 2, countedUsd: 1.6 } });

    expect(morningLines(night, attentionLine(night))).toEqual([
      "Good morning. I looked after 5 repositories and was awake for 2 h 5 min.",
      "The fix for ubuntu-fix passed SonarQube and the Merge Guard, and GitHub merged it into ready/ubuntu-26.04.",
      "I kept the fix for blocked-one out: the Merge Guard said no. That fix came from an earlier run.",
      "I could not fix a-one, b-two and c-three; what broke is written down below.",
      "Recorded model cost: $1.5000. 2 runs have no recorded cost.",
      "Coffee first, then the list below."
    ]);
  });

  it("ends a quiet night with the coffee sentence", () => {
    const quiet = facts({ results: [target("o/kiwi", { canary: { jobs: [{ ...regressed, verdict: "pass" }] } })] });

    expect(attentionLine(quiet)).toBe(NOTHING);
    expect(morningLines(quiet, attentionLine(quiet))).toEqual([
      "Good morning. I looked after 1 repository and was awake for 0 h 30 min.",
      "Recorded model cost: $0.0000.",
      "Nothing needs you. Enjoy your coffee."
    ]);
  });

  it("says when no repository has a result", () => {
    expect(morningLines(facts(), NOTHING)[0]).toBe("Good morning. No repository has a result from this night.");
  });

  it("warns about an incomplete ledger right after the greeting", () => {
    const lines = morningLines(facts({ problems: ["The ledger has no night.finished entry."] }), "Needs your attention: x.");

    expect(lines[1]).toBe("My log is incomplete, so check the warnings below before you trust this summary.");
    expect(lines.at(-1)).toBe("Coffee first, then the list below.");
  });

  it("says a merge needs a look when the head or the fork main does not hold, or the verdict is not a pass", () => {
    const look = "The fix for kiwi was merged into ready/ubuntu-26.04, but that merge needs a look.";
    expect(fixLines([withFix("pass", merged({ headMatches: false }))])).toEqual([look]);
    expect(fixLines([withFix("pass", merged({ forkMainUnchanged: false }))])).toEqual([look]);
    expect(fixLines([withFix("review", merged())])).toEqual([look]);
  });

  it.each(PROOFS)("says a merge needs a look when only %s is false", (field) => {
    const look = "The fix for kiwi was merged into ready/ubuntu-26.04, but that merge needs a look.";
    expect(fixLines([withFix("pass", merged({ [field]: false }))])).toEqual([look]);
  });

  it("keeps the clean success sentence when every proof holds", () => {
    expect(fixLines([withFix("pass", merged())])).toEqual([
      "The fix for kiwi passed SonarQube and the Merge Guard, and GitHub merged it into ready/ubuntu-26.04."
    ]);
  });

  it("ends with the coffee sentence when only sonarPinned is false", () => {
    const night = facts({ results: [withFix("pass", merged({ sonarPinned: false }))] });
    expect(morningLines(night, attentionLine(night)).at(-1)).toBe("Coffee first, then the list below.");
  });

  it("says a review verdict waits for a decision", () => {
    expect(fixLines([withFix("review")])).toEqual(["The fix for kiwi waits for your decision."]);
  });

  it("says a passed fix is not merged, or that the merge state could not be read", () => {
    const notMerged = "The fix for kiwi passed the Merge Guard but is not merged.";
    const unread = "The fix for kiwi passed the Merge Guard but I could not read whether it is merged.";
    expect(fixLines([withFix("pass", { outcome: "waiting", autoMerge: true })])).toEqual([notMerged]);
    expect(fixLines([withFix("pass", { outcome: "closed" })])).toEqual([notMerged]);
    expect(fixLines([withFix("pass", { outcome: "unknown", reason: "offline" })])).toEqual([unread]);
    expect(fixLines([withFix("pass")])).toEqual([unread]);
  });

  it("adds that a fix came from an earlier run to every kind of fix sentence", () => {
    const earlier = " That fix came from an earlier run.";
    for (const [verdict, fix] of [["pass", merged()], ["review", undefined], ["pass", undefined]] as const) {
      const [line] = fixLines([withFix(verdict, fix, true)]);
      expect(line.endsWith(earlier)).toBe(true);
    }
    expect(fixLines([withFix("review")])[0]).not.toContain("earlier run");
  });

  it("names a single unfixed repo and two unfixed repos", () => {
    const unfixed = (name: string) => target(`o/${name}`, { canary: { jobs: [regressed] }, migrate: { outcome: "no-change" } });
    expect(fixLines([unfixed("one")])).toEqual(["I could not fix one; what broke is written down below."]);
    expect(fixLines([unfixed("one"), unfixed("two")])).toEqual(["I could not fix one and two; what broke is written down below."]);
  });

  it("uses the singular for one and the plural for more", () => {
    const lines = (extra: Partial<ReportFacts>) => morningLines(facts(extra), NOTHING).slice(1, -1);
    const gap = { from: "2026-12-20T20:00:00Z", to: "2026-12-20T21:00:00Z" };
    const cost = { recordedUsd: 0, unknownRuns: 1, countedUsd: 0.05 };

    expect(lines({ recheckRegressions: ["a"], resumes: 1, failedCycles: 1, gaps: [gap], unchangedCycles: 1, cost })).toEqual([
      "1 job that passed before stopped passing.",
      "I was stopped once and carried on from my last saved step.",
      "1 round failed.",
      "My log is silent 1 time for more than 10 minutes; the times are below.",
      "1 round found nothing new, so I did nothing.",
      "Recorded model cost: $0.0000. 1 run has no recorded cost."
    ]);
    expect(
      lines({ recheckRegressions: ["a", "b"], resumes: 3, failedCycles: 2, gaps: [gap, gap], unchangedCycles: 3, cost: { ...cost, unknownRuns: 2 } })
    ).toEqual([
      "2 jobs that passed before stopped passing.",
      "I was stopped 3 times and carried on from my last saved step.",
      "2 rounds failed.",
      "My log is silent 2 times for more than 10 minutes; the times are below.",
      "3 rounds found nothing new, so I did nothing.",
      "Recorded model cost: $0.0000. 2 runs have no recorded cost."
    ]);
  });

  it("starts the Slack summary with the sentences and the evidence with the lead", () => {
    const night = facts({ results: [withFix("review")] });
    const sentences = morningLines(night, attentionLine(night));
    const document = buildDocument(night);

    expect(document[0]).toEqual({ type: "lead", parts: [attentionLine(night)] });
    expect(JSON.stringify(document)).not.toContain("Good morning");
    expect(slackSummary(night).replace(/\u200b/g, "").split("\n").slice(0, sentences.length)).toEqual(sentences);
  });
});

describe("morning file", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-morning-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function report(repos: Record<string, object>) {
    const runs = path.join(dir, "runs", "2026-12-20");
    fs.mkdirSync(runs, { recursive: true });
    const entry = (event: string, data: object = {}) =>
      JSON.stringify({ ts: "2026-12-20T20:00:00.000Z", runId: "r", step: "night", event, data });
    const lines = [entry("night.started")];
    Object.entries(repos).forEach(([repo, guard], i) => {
      fs.writeFileSync(path.join(runs, `guard-${i}.json`), JSON.stringify(guard), "utf8");
      lines.push(entry("stage.completed", { repo, baseSha: "a".repeat(40), stage: "guard", resultFile: `guard-${i}.json` }));
    });
    lines.push(entry("night.finished"));
    fs.writeFileSync(path.join(runs, `night-${NIGHT}.jsonl`), lines.join("\n") + "\n", "utf8");
    const made = await createReport({ nightId: NIGHT, runsDir: path.join(dir, "runs") });
    return {
      made,
      markdown: fs.readFileSync(made.markdownFile, "utf8"),
      html: fs.readFileSync(made.htmlFile, "utf8"),
      spoken: fs.readFileSync(made.morningFile, "utf8")
    };
  }

  it("writes the sentences to the text file, one per line, next to the report, which has its own first page", async () => {
    const { made, markdown, html, spoken } = await report({ "o/kiwi-js": { verdict: "review", checks: [] } });

    expect(path.basename(made.morningFile)).toBe(`morning-${NIGHT}.txt`);
    expect(path.dirname(made.morningFile)).toBe(path.dirname(made.markdownFile));
    expect(spoken.endsWith("\n")).toBe(true);
    const sentences = spoken.slice(0, -1).split("\n");
    expect(sentences).toEqual(morningLines(made.facts, attentionLine(made.facts)));
    expect(sentences).toContain("The fix for kiwi-js waits for your decision.");
    expect(markdown.startsWith("## Good morning\n\nGood morning. No fix is merged. 1 repository needs you.\n")).toBe(true);
    expect(html).toContain('<p class="sum">Good morning. No fix is merged. 1 repository needs you.</p>');
    for (const sentence of sentences) {
      expect(markdown.replace(/\u200b/g, "")).not.toContain(sentence);
      expect(html).not.toContain(sentence);
    }
  });

  it("escapes a repo name with Markdown and HTML characters in the report and keeps the text file plain", async () => {
    const { markdown, html, spoken } = await report({ "o/a*b <i>x @all": { verdict: "review", checks: [] } });

    expect(markdown).toContain("- a\\*b &lt;i&gt;x @\u200ball: Your decision.");
    expect(markdown).not.toContain("<i>");
    expect(html).toContain("<strong>a*b &lt;i&gt;x @all</strong>");
    expect(html).not.toContain("<i>");
    expect(spoken).toContain("The fix for a*b <i>x @all waits for your decision.\n");
  });
});
