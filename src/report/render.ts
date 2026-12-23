// The only place where report text is escaped. Every string may come from a target repository.
import { hideLocalPaths } from "../util/localPaths.js";
import { safeText } from "../util/redact.js";
import type { Block, Part } from "./document.js";
import type { FirstPage, PageRow } from "./firstPage.js";

const LINK_HOSTS = new Set(["github.com", "sonarcloud.io"]);

/** The address when it may become a link, otherwise null. */
export function safeUrl(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    const plain = url.protocol === "https:" && !url.username && !url.password && !url.port;
    if (!plain || !LINK_HOSTS.has(url.hostname)) return null;
    return url.href.replace(/[()<>|]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  } catch {
    return null;
  }
}

/** Every value is cleaned here before it is escaped: result files can name folders of this machine. */
export const plainText = (value: unknown) => safeText(hideLocalPaths(String(value)));

export function escapeHtml(value: unknown): string {
  return plainText(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** No links, mentions, issue references or formatting: a zero-width space stops the automatic ones. */
export function escapeMarkdown(value: unknown): string {
  return plainText(value)
    .replace(/&/g, "&amp;")
    .replace(/[\\`*_[\]|~!]/g, "\\$&")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[@#]/g, "$&\u200b")
    .replace(/:\/\//g, ":\u200b//")
    .replace(/www\./gi, "$&\u200b");
}

const SLACK_LOOKALIKES: Record<string, string> = { "*": "\u2217", _: "\uff3f", "~": "\u223c", "`": "\u02cb" };

/** Slack has no escape for its formatting characters, so they are replaced by similar ones. */
export function escapeSlack(value: unknown): string {
  return plainText(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[*_~`]/g, (c) => SLACK_LOOKALIKES[c])
    .replace(/[@:]/g, "$&\u200b")
    .replace(/\.(?=[a-z]{2})/gi, ".\u200b");
}

interface Format {
  text(value: unknown): string;
  link(url: string, label: string): string;
}

function renderPart(format: Format, part: Part): string {
  if (typeof part === "string") return format.text(part);
  const url = safeUrl(part.url);
  const label = format.text(part.label);
  return url ? format.link(url, label) : `${label}: ${format.text(part.url)}`;
}

const renderParts = (format: Format, parts: Part[]) => parts.map((p) => renderPart(format, p)).join("");

const markdown: Format = { text: escapeMarkdown, link: (url, label) => `[${label}](${url})` };
const html: Format = { text: escapeHtml, link: (url, label) => `<a href="${url.replace(/&/g, "&amp;")}">${label}</a>` };
export const slack: Format = { text: escapeSlack, link: (url, label) => `<${url}|${label}>` };

export const slackLine = (parts: Part[]) => renderParts(slack, parts);

const MARKDOWN_PREFIX: Record<Block["type"], string> = {
  lead: "",
  warning: "> ",
  heading: "## ",
  subheading: "### ",
  item: "- ",
  text: ""
};

export function renderMarkdown(blocks: Block[]): string {
  const lines = blocks.map((b, i) => {
    const line = MARKDOWN_PREFIX[b.type] + renderParts(markdown, b.parts);
    const sameList = b.type === "item" && blocks[i + 1]?.type === "item";
    return sameList ? line : `${line}\n`;
  });
  return `${lines.join("\n")}`;
}

const HTML_TAGS: Record<Block["type"], [string, string]> = {
  lead: ['<p class="lead">', "</p>"],
  warning: ['<p class="warning">', "</p>"],
  heading: ["<h2>", "</h2>"],
  subheading: ["<h3>", "</h3>"],
  item: ['<p class="item">', "</p>"],
  text: ["<p>", "</p>"]
};

const STYLE = `
:root{color-scheme:light dark;--paper:#f5f1ea;--plate:#fbf9f5;--ink:#0f0d0b;--muted:#5c5753;--rule:#cfc8bd;--rust:#b14420;--pass:#21763c;--review:#875800;--block:#be2323}
@media (prefers-color-scheme:dark){:root{--paper:#141210;--plate:#1c1917;--ink:#ebe6de;--muted:#a9a49e;--rule:#3a3530;--rust:#df784e;--pass:#75d78d;--review:#e9b452;--block:#ff7f6c}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 system-ui,sans-serif;overflow-wrap:anywhere;word-break:break-word}
main{max-width:940px;margin:0 auto;padding:48px 40px}
a{color:var(--rust)}
.mast{border-bottom:2px solid var(--ink);padding-bottom:20px;margin-bottom:24px}
.eyebrow{margin:0 0 8px;color:var(--rust);font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.14em;text-transform:uppercase}
h1{margin:0;font:400 28px/1.2 Georgia,serif}
.stamp{margin:8px 0 0;color:var(--muted);font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.08em;text-transform:uppercase}
.sum{margin:0 0 24px;font:21px/1.4 Georgia,serif}
h2{margin:32px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--rule);color:var(--muted);font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.14em;text-transform:uppercase}
h3{margin:20px 0 6px;font-size:15px}
.warning{margin:8px 0;padding:8px 12px;border:1px solid var(--review);background:var(--plate)}
.act{list-style:none;margin:0;padding:0}
.act li{display:grid;grid-template-columns:210px 1fr;gap:16px;padding:16px 0;border-bottom:1px solid var(--rule)}
.who{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.what p{margin:0 0 6px}
.next{font-weight:700}
.tag{display:inline-block;padding:1px 6px;border:1px solid currentColor;font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.1em;text-transform:uppercase}
.tag.pass{color:var(--pass)}
.tag.review{color:var(--review)}
.tag.block{color:var(--block)}
.tag.quiet{color:var(--muted)}
.ok{display:grid;grid-template-columns:210px 1fr;gap:12px 16px;margin:0}
.ok dt,.ok dd{margin:0}
.run{margin:0}
details{margin-top:32px;padding-top:16px;border-top:2px solid var(--ink)}
summary{cursor:pointer;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.1em;text-transform:uppercase}
summary:focus-visible{outline:3px solid var(--rust);outline-offset:3px}
.lead{font-weight:700}
.item{margin:4px 0;padding-left:12px;border-left:2px solid var(--rule)}
@media (max-width:680px){main{padding:24px 16px}h1{font-size:24px}.sum{font-size:18px}.act li,.ok{grid-template-columns:1fr;gap:8px}}
@media print{body{background:#fff;color:#000}main{max-width:none;padding:0}a{color:inherit}.act li{break-inside:avoid}}
`;

/** The class of a tone comes from this fixed map, never from data. */
const TONE_CLASS: Record<PageRow["tone"], string> = { pass: "pass", block: "block", review: "review", quiet: "quiet" };

const toneTag = ({ tone, status }: PageRow): string =>
  `<span class="tag ${TONE_CLASS[tone] ?? "quiet"}">${escapeHtml(status)}</span>`;

function actionRow(row: PageRow): string {
  const next = row.next ? `<p class="next">${renderParts(html, row.next)}</p>` : "";
  return [
    "<li>",
    `<div class="who"><strong>${escapeHtml(row.repo)}</strong>${toneTag(row)}</div>`,
    `<div class="what"><p>${renderParts(html, row.what)}</p>${next}</div>`,
    "</li>"
  ].join("");
}

const otherRow = (row: PageRow): string =>
  `<dt>${toneTag(row)}</dt><dd><strong>${escapeHtml(row.repo)}</strong> ${renderParts(html, row.what)}</dd>`;

function pageHtml(page: FirstPage): string[] {
  const needs = page.needsYou.length > 0 ? ["<h2>Needs you</h2>", `<ul class="act">${page.needsYou.map(actionRow).join("")}</ul>`] : [];
  const others = page.others.length > 0 ? ["<h2>The other repositories</h2>", `<dl class="ok">${page.others.map(otherRow).join("")}</dl>`] : [];
  const scope = page.scope.length > 0 ? [`<p class="stamp">${escapeHtml(page.scope.join(" \u00b7 "))}</p>`] : [];
  return [
    '<header class="mast">',
    '<p class="eyebrow">Brownout CI / Morning report</p>',
    `<h1>${escapeHtml(page.date)}</h1>`,
    ...scope,
    "</header>",
    `<p class="sum">${escapeHtml(page.sentence)}</p>`,
    ...page.warnings.map((w) => `<p class="warning">${escapeHtml(w)}</p>`),
    ...needs,
    ...others,
    "<h2>About the run</h2>",
    `<p class="run">${escapeHtml(page.run)}</p>`
  ];
}

export function renderHtml(title: string, page: FirstPage, blocks: Block[]): string {
  const evidence = blocks.map((b) => `${HTML_TAGS[b.type][0]}${renderParts(html, b.parts)}${HTML_TAGS[b.type][1]}`);
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    `<title>${escapeHtml(title)}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    "<main>",
    ...pageHtml(page),
    "<details><summary>Full evidence: every job, log line, check and time</summary>",
    '<div class="evidence">',
    ...evidence,
    "</div>",
    "</details>",
    "</main>",
    "</body>",
    "</html>",
    ""
  ].join("\n");
}
