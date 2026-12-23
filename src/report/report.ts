// `brownout report`: writes the Markdown and HTML report of a night and can post a summary to Slack.
import fs from "node:fs";
import path from "node:path";
import type { GitHubClient } from "../github/gh.js";
import { NightJournal, findNightLedger, readLedgerFile } from "../night/journal.js";
import { WEBHOOK_ENV } from "../util/redact.js";
import { attentionLine, buildDocument, pageBlocks, verdictOf, type Part } from "./document.js";
import { ReportFacts, collectFacts } from "./facts.js";
import { firstPage } from "./firstPage.js";
import { readFixStates } from "./fixState.js";
import { morningLines } from "./morning.js";
import { plainText, renderHtml, renderMarkdown, slackLine } from "./render.js";

const POST_TIMEOUT_MS = 10_000;

export interface ReportOptions {
  nightId: string;
  runsDir: string;
  slack?: boolean;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Reads from GitHub whether a fix was merged; without it the report says the merge state was not read. */
  gh?: GitHubClient;
}

export interface Report {
  facts: ReportFacts;
  markdownFile: string;
  htmlFile: string;
  /** The "Good morning" sentences, one per line, to be read aloud. */
  morningFile: string;
  /** Set when `slack` was asked for. */
  posted?: boolean;
}

async function writeReport(ledgerFile: string, nightId: string, gh?: GitHubClient): Promise<Report> {
  const facts = collectFacts(nightId, readLedgerFile(ledgerFile), path.dirname(ledgerFile));
  if (gh) await readFixStates(facts.results, gh);
  const page = firstPage(facts);
  const evidence = buildDocument(facts);
  const base = path.join(path.dirname(ledgerFile), `report-${nightId}`);
  fs.writeFileSync(`${base}.md`, renderMarkdown([...pageBlocks(page), ...evidence]), "utf8");
  fs.writeFileSync(`${base}.html`, renderHtml(`Brownout night ${nightId}`, page, evidence), "utf8");
  const morningFile = path.join(path.dirname(ledgerFile), `morning-${nightId}.txt`);
  const sentences = morningLines(facts, attentionLine(facts)).map(plainText);
  fs.writeFileSync(morningFile, `${sentences.join("\n")}\n`, "utf8");
  return { facts, markdownFile: `${base}.md`, htmlFile: `${base}.html`, morningFile };
}

export function slackSummary(facts: ReportFacts): string {
  const attention = attentionLine(facts);
  const lines: Part[][] = [...morningLines(facts, attention).map((sentence) => [sentence]), [attention]];
  for (const result of facts.results) {
    lines.push([`${result.repo}: ${verdictOf(result)?.toUpperCase() ?? "no verdict"}`]);
    const prUrl = result.stages.migrate?.data?.prUrl;
    if (prUrl) lines.push(["Fix pull request: ", { url: prUrl, label: "open" }]);
  }
  const gaps = facts.gaps.map((g) => `${g.from} to ${g.to}`).join(", ");
  lines.push([`Gaps over 10 minutes: ${gaps || "none"}`]);
  lines.push([`Recorded cost: $${facts.cost.recordedUsd.toFixed(4)}; runs with unknown cost: ${facts.cost.unknownRuns}`]);
  if (facts.cost.calculatedUsd !== undefined) {
    lines.push([`Calculated from tokens at list price (not billed, not in the recorded cost): $${facts.cost.calculatedUsd.toFixed(4)}`]);
  }
  return lines.map(slackLine).join("\n");
}

function isSlackAddress(address: string): boolean {
  try {
    const url = new URL(address);
    return url.protocol === "https:" && url.hostname === "hooks.slack.com" && !url.port && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Returns why the post failed, never with the address or an error message that could contain it. */
async function postSummary(summary: string, fetchFn: typeof fetch): Promise<string | undefined> {
  const address = process.env[WEBHOOK_ENV]?.trim();
  if (!address) return `${WEBHOOK_ENV} is not set`;
  if (!isSlackAddress(address)) return "the address is not on https://hooks.slack.com/";
  try {
    const response = await fetchFn(address, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: summary }),
      redirect: "error",
      signal: AbortSignal.timeout(POST_TIMEOUT_MS)
    });
    return response.ok ? undefined : `Slack answered HTTP ${response.status}`;
  } catch {
    return "the request did not complete";
  }
}

export async function createReport(options: ReportOptions): Promise<Report> {
  const { nightId, runsDir, gh, fetchFn = fetch, now = () => Date.now() } = options;
  const ledgerFile = findNightLedger(runsDir, nightId);
  const report = await writeReport(ledgerFile, nightId, gh);
  if (!options.slack) return report;

  const failure = await postSummary(slackSummary(report.facts), fetchFn);
  const journal = new NightJournal(ledgerFile, nightId, now);
  journal.endPartialLine();
  journal.append(failure ? "slack.failed" : "slack.posted", failure ? { reason: failure } : {});
  // A failed post is part of what went wrong, so the files are written again.
  return { ...(failure ? await writeReport(ledgerFile, nightId, gh) : report), posted: !failure };
}
