// The only place where report text is escaped. Every string may come from a target repository.
import { hideLocalPaths } from "../util/localPaths.js";
import { safeText } from "../util/redact.js";
import type { Block, Part } from "./document.js";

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
:root{color-scheme:light dark;--fg:#1b1f24;--bg:#fff;--link:#0550ae;--warn:#fff1c2;--line:#d0d7de}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--bg:#0d1117;--link:#79c0ff;--warn:#4d3800;--line:#30363d}}
body{margin:0 auto;max-width:48rem;padding:1rem;font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg);overflow-wrap:anywhere}
a{color:var(--link)}
h2{border-bottom:1px solid var(--line);font-size:1.25rem}
h3{font-size:1.05rem}
.lead{font-weight:700;font-size:1.15rem}
.warning{background:var(--warn);padding:.5rem;border-radius:.3rem}
.item{margin:.25rem 0;padding-left:.75rem;border-left:2px solid var(--line)}
`;

export function renderHtml(title: string, blocks: Block[]): string {
  const body = blocks.map((b) => `${HTML_TAGS[b.type][0]}${renderParts(html, b.parts)}${HTML_TAGS[b.type][1]}`);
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
    ...body,
    "</body>",
    "</html>",
    ""
  ].join("\n");
}
