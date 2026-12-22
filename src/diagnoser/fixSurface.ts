import { GitHubClient, isNotFound } from "../github/gh.js";
import { Ledger } from "../store/ledger.js";
import { sanitizeTerminalOutput, validateComponent } from "../util/sanitize.js";
import type { OldToolVersion } from "./oldToolVersion.js";
import { parseMissingCommand } from "./signatures.js";

export interface FixSurfaceItem {
  path: string;
  line: number;
  declared: string;
  /** `npm-script` is a script line of `package.json` that calls a tool; it is no dependency a run could change. */
  kind: "dependency" | "setup-action" | "run-step" | "npm-script";
}

export interface FixSurfaceResult {
  fixSurface: FixSurfaceItem[];
  candidatePackage?: string;
  candidateVersion?: string;
  /** One plain sentence on why this is the fix surface. */
  reason?: string;
  /** Set when no automatic fix may be started for this diagnosis. */
  needsHuman?: boolean;
}

type Candidate = Pick<FixSurfaceResult, "candidatePackage" | "candidateVersion">;

/** The packages that carry Playwright's version number, in the order the candidate is picked. */
const PLAYWRIGHT_PACKAGES = ["@playwright/test", "playwright", "playwright-core"];

function declaredDependencies(pkgContent: string): Set<string> {
  try {
    const pkg = JSON.parse(pkgContent);
    const sections = [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies, pkg.optionalDependencies];
    return new Set(sections.flatMap((deps) => Object.keys(deps ?? {})));
  } catch {
    // An invalid package.json declares nothing.
    return new Set();
  }
}

async function latestVersion(name: string): Promise<string | undefined> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
      signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { version?: string };
    return typeof data?.version === "string" ? data.version : undefined;
  } catch {
    // offline or network failure
    return undefined;
  }
}

/** The latest published version of the component's package, only for a package that `package.json` declares. */
async function findCandidate(component: string, pkgContent: string): Promise<Candidate> {
  const declared = declaredDependencies(pkgContent);
  const names = component === "playwright" ? PLAYWRIGHT_PACKAGES : [component];
  const candidatePackage = names.find((name) => declared.has(name));
  if (!candidatePackage) return {};
  const candidateVersion = await latestVersion(candidatePackage);
  return candidateVersion ? { candidatePackage, candidateVersion } : {};
}

/** The "Candidate Version" value of the task and the Markdown summary, if there is a candidate. */
export function candidateLabel({ candidatePackage, candidateVersion }: Candidate): string | undefined {
  if (!candidateVersion) return undefined;
  const version = `\`${candidateVersion}\``;
  return candidatePackage ? `${version} of \`${candidatePackage}\`` : version;
}

/** Undefined only when GitHub says the file or folder does not exist; every other error is thrown. */
async function readIfExists<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (err: unknown) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
}

/** True when a shell line runs `command` itself, as the first word of a command, not through `npm run`, `npx` or a script. */
function callsDirectly(text: string, command: string): boolean {
  for (const segment of text.split(/&&|\|\||[;|(]/)) {
    const words = segment.trim().replace(/^["']/, "").split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < words.length && /^[A-Za-z_]\w*=\S*$/.test(words[i])) i++;
    if (words[i] === command) return true;
  }
  return false;
}

/** The lines of a workflow file whose `run` step calls `command` itself, also inside a `run: |` block. */
function directRunLines(content: string, command: string): Array<{ line: number; text: string }> {
  const lines = content.split(/\r?\n/);
  const found: Array<{ line: number; text: string }> = [];
  let blockIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (blockIndent >= 0) {
      const indent = text.length - text.trimStart().length;
      if (text.trim() === "" || indent > blockIndent) {
        if (callsDirectly(text, command)) found.push({ line: i + 1, text: text.trim() });
        continue;
      }
      blockIndent = -1;
    }
    let start = text.trimStart();
    if (start[0] === "-" && (start[1] === " " || start[1] === "\t")) start = start.slice(2).trimStart();
    if (!start.startsWith("run:")) continue;
    const rest = start.slice("run:".length).trim();
    if (/^[|>][+-]?\d*\s*(?:#.*)?$/.test(rest)) {
      blockIndent = text.indexOf("run:");
    } else if (callsDirectly(rest, command)) {
      found.push({ line: i + 1, text: text.trim() });
    }
  }
  return found;
}

/** The script lines of `package.json` that call `command` itself. */
function directScriptLines(pkgContent: string, command: string): Array<{ line: number; text: string }> {
  const lines = pkgContent.split(/\r?\n/);
  const found: Array<{ line: number; text: string }> = [];
  let inScripts = false;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (!inScripts) {
      inScripts = /^\s*"scripts"\s*:\s*\{/.test(text);
      continue;
    }
    if (/^\s*\},?\s*$/.test(text)) break;
    const script = /^\s*"[^"]+"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text);
    if (!script) continue;
    try {
      if (callsDirectly(JSON.parse(script[1]) as string, command)) found.push({ line: i + 1, text: text.trim() });
    } catch {
      // A script value that is no valid JSON string calls nothing.
    }
  }
  return found;
}

/**
 * The fix surface of a command the new image no longer has, by where the log shows it was called:
 * - by the step's `run` itself (bash prints `...: line <n>: X: command not found`): only a workflow edit can fix it,
 *   so the surface is the `run-step` line, which the migrator refuses;
 * - by an npm script (`sh: 1: X: not found`): the surface is the script line, with the kind `npm-script` and
 *   `needsHuman`, so that no paid run starts. Whether `package.json` declares the package or not, no version change
 *   fixes it, so this never returns a `dependency` item.
 * `image` is the label of the image the canary ran on, for the reasons.
 * `lookupVersion` finds the TypeScript version the old image had. It is asked only for `tsc` with `typescript`, when the
 * base has a `package-lock.json`; with no version found the result stays `needsHuman`, with why in the reason.
 */
export async function findRemovedToolFixSurface(
  repo: string,
  baseSha: string,
  command: string,
  packageName: string,
  evidenceLine: string,
  image: string,
  gh: GitHubClient,
  lookupVersion?: () => Promise<OldToolVersion>
): Promise<FixSurfaceResult> {
  const form = parseMissingCommand(evidenceLine)?.form;
  const pkgContent = await readIfExists(gh.readFile(repo, baseSha, "package.json"));
  const imageLabel = sanitizeTerminalOutput(image) || "new";

  if (form === "sh") {
    const scriptLines = pkgContent ? directScriptLines(pkgContent, command) : [];
    const items = scriptLines.map((l) => ({ path: "package.json", line: l.line, declared: l.text, kind: "npm-script" as const }));
    if (pkgContent && declaredDependencies(pkgContent).has(packageName)) {
      return {
        fixSurface: items,
        needsHuman: true,
        reason: `package.json declares \`${packageName}\`, but it was not installed when the script ran, so a human must look at the install step.`
      };
    }
    if (scriptLines.length === 0) {
      return {
        fixSurface: [],
        reason: `The log shows an npm script calling \`${command}\`, but no script of package.json calls it, so a human must find the call.`
      };
    }
    const reason = `An npm script calls \`${command}\`, which the ${imageLabel} image no longer installs globally, and package.json does not declare \`${packageName}\``;
    let notFound = "";
    if (command === "tsc" && packageName === "typescript" && lookupVersion) {
      if ((await readIfExists(gh.readFile(repo, baseSha, "package-lock.json"))) !== undefined) {
        const found = await lookupVersion();
        if ("version" in found) {
          return {
            fixSurface: items,
            candidatePackage: packageName,
            candidateVersion: found.version,
            reason: `${reason}; \`${found.version}\` was the newest release when image ${found.imageVersion} was built.`
          };
        }
        notFound = ` No version of \`${packageName}\` was found: ${found.reason}.`;
      }
    }
    return { fixSurface: items, needsHuman: true, reason: `${reason}, so a human must add it.${notFound}` };
  }

  const workflowFiles = (await readIfExists(gh.listWorkflowFiles(repo, baseSha))) ?? [];
  const fixSurface: FixSurfaceItem[] = workflowFiles.flatMap((file) =>
    directRunLines(file.content, command).map((l) => ({ path: file.path, line: l.line, declared: l.text, kind: "run-step" as const }))
  );
  return {
    fixSurface,
    reason:
      fixSurface.length > 0
        ? `A workflow step runs \`${command}\` itself, which the ${imageLabel} image no longer installs globally, so only a change to the workflow can fix it.`
        : `The log shows \`${command}\` missing, but no workflow step runs it itself, so a human must find the call.`
  };
}

export async function normalizeComponent(
  component: string,
  evidenceLines: string[],
  repo: string,
  baseSha: string,
  gh: GitHubClient,
  ledger?: Ledger
): Promise<string> {
  const validComp = validateComponent(component, ledger);
  if (validComp === "unknown") {
    return "unknown";
  }

  const isOsName = /^(ubuntu|windows|macos|linux|debian|centos|alpine|rhel)(-\d+(\.\d+)?)?$/i.test(validComp);

  if (!isOsName) {
    const directResult = await findFixSurface(repo, baseSha, validComp, gh, ledger);
    if (directResult.fixSurface.length > 0) {
      return validComp;
    }
  }

  const candidateTools: string[] = [];
  const manifestContent = await readIfExists(gh.readFile(repo, baseSha, "package.json"));
  if (manifestContent) {
    try {
      const pkg = JSON.parse(manifestContent);
      const allDeps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.peerDependencies
      };
      for (const dep of Object.keys(allDeps)) {
        candidateTools.push(dep);
        if (dep.includes("/")) {
          candidateTools.push(dep.split("/").pop()!);
        }
      }
    } catch {
      // An invalid package.json only means there are no dependency names to add.
    }
  }

  const common = ["playwright", "puppeteer", "cypress", "jest", "vitest", "docker", "ruby", "python", "node"];
  for (const t of common) {
    if (!candidateTools.includes(t)) candidateTools.push(t);
  }

  const evidenceText = (evidenceLines ?? []).join("\n").toLowerCase();

  for (const tool of candidateTools) {
    const validTool = validateComponent(tool);
    if (validTool === "unknown") continue;
    const toolLower = validTool.replace(/^@/, "");
    if (toolLower && evidenceText.includes(toolLower)) {
      if (toolLower.includes("playwright")) {
        return "playwright";
      }
      return validTool;
    }
  }

  return validComp;
}

export async function findFixSurface(
  repo: string,
  baseSha: string,
  component: string,
  gh: GitHubClient,
  ledger?: Ledger
): Promise<FixSurfaceResult> {
  const validComp = validateComponent(component, ledger);
  if (validComp === "unknown") {
    return { fixSurface: [] };
  }

  const rawItems: FixSurfaceItem[] = [];

  const compLower = validComp;

  // Search packages for npm
  const searchPackages: string[] = [];
  if (compLower === "playwright") {
    searchPackages.push(...PLAYWRIGHT_PACKAGES, "@axe-core/playwright");
  } else {
    searchPackages.push(validComp, `@types/${validComp}`);
  }

  // 1. package.json
  const pkgContent = await readIfExists(gh.readFile(repo, baseSha, "package.json"));
  if (pkgContent) {
    const lines = pkgContent.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lineStr = lines[i];
      for (const pkg of searchPackages) {
        const pkgEscaped = pkg.replace(/[/\\^$*+?.()|[\]{}]/g, "\\$&");
        const pkgRegex = new RegExp(`"${pkgEscaped}"\\s*:`, "i");
        if (pkgRegex.test(lineStr)) {
          rawItems.push({
            path: "package.json",
            line: i + 1,
            declared: lineStr.trim(),
            kind: "dependency"
          });
        }
      }
    }
  }

  // 2. package-lock.json
  const lockContent = await readIfExists(gh.readFile(repo, baseSha, "package-lock.json"));
  if (lockContent) {
    let parsedLock: Record<string, any> | null = null;
    try {
      parsedLock = JSON.parse(lockContent);
    } catch {
      // ignore
    }

    const lines = lockContent.split(/\r?\n/);
    let inBinBlock = false;

    for (let i = 0; i < lines.length; i++) {
      const lineStr = lines[i];

      if (/"bin"\s*:\s*\{/i.test(lineStr)) {
        inBinBlock = true;
      }
      if (inBinBlock && /^\s*\},?\s*$/.test(lineStr)) {
        inBinBlock = false;
        continue;
      }
      if (inBinBlock) {
        continue;
      }

      // Skip package-lock bin lines (e.g. "playwright": "cli.js")
      if (/"[^"]+"\s*:\s*"[^"]+\.js"/i.test(lineStr)) {
        continue;
      }

      for (const pkg of searchPackages) {
        const pkgEscaped = pkg.replace(/[/\\^$*+?.()|[\]{}]/g, "\\$&");
        const lockRegex = new RegExp(`"(node_modules\\/)?${pkgEscaped}"\\s*:`, "i");
        if (lockRegex.test(lineStr)) {
          let versionSuffix = "";
          if (parsedLock && parsedLock.packages) {
            const entry = parsedLock.packages[`node_modules/${pkg}`] || parsedLock.packages[pkg];
            if (entry && typeof entry.version === "string") {
              versionSuffix = ` (version ${entry.version})`;
            }
          }
          rawItems.push({
            path: "package-lock.json",
            line: i + 1,
            declared: `${lineStr.trim()}${versionSuffix}`,
            kind: "dependency"
          });
        }
      }
    }
  }

  // 3. Workflow files (.github/workflows/*.yml)
  const workflowFiles = (await readIfExists(gh.listWorkflowFiles(repo, baseSha))) ?? [];
  for (const file of workflowFiles) {
    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lineStr = lines[i];

      // setup-* action step
      const compEscaped = compLower.replace(/[/\\^$*+?.()|[\]{}]/g, "\\$&");
      const setupRegex = new RegExp(`uses:\\s*.*setup-${compEscaped}`, "i");
      if (setupRegex.test(lineStr)) {
        rawItems.push({
          path: file.path,
          line: i + 1,
          declared: lineStr.trim(),
          kind: "setup-action"
        });
      }

      // run step
      let isRunMatch = false;
      if (compLower === "playwright") {
        isRunMatch = /playwright/i.test(lineStr);
      } else {
        const compRegex = new RegExp(`\\b${compLower.replace(/[/\\^$*+?.()|[\]{}]/g, "\\$&")}\\b`, "i");
        isRunMatch = compRegex.test(lineStr);
      }

      if (isRunMatch && /^\s*(run:|- run:)/.test(lineStr)) {
        rawItems.push({
          path: file.path,
          line: i + 1,
          declared: lineStr.trim(),
          kind: "run-step"
        });
      }
    }
  }

  // Deduplicate: report each declaration once per file
  const seen = new Set<string>();
  const items: FixSurfaceItem[] = [];
  for (const item of rawItems) {
    const key = `${item.path}:::${item.kind}:::${item.declared}`;
    if (!seen.has(key)) {
      seen.add(key);
      items.push(item);
    }
  }

  // 4. Fetch the latest published npm version of the package to upgrade
  return {
    fixSurface: items,
    ...(await findCandidate(validComp, pkgContent ?? "{}"))
  };
}
