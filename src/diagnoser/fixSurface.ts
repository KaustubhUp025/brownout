import { GitHubClient, isNotFound } from "../github/gh.js";
import { Ledger } from "../store/ledger.js";
import { validateComponent } from "../util/sanitize.js";

export interface FixSurfaceItem {
  path: string;
  line: number;
  declared: string;
  kind: "dependency" | "setup-action" | "run-step";
}

export interface FixSurfaceResult {
  fixSurface: FixSurfaceItem[];
  candidateVersion?: string;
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
  let candidateVersion: string | undefined;

  const compLower = validComp;

  // Search packages for npm
  const searchPackages: string[] = [];
  if (compLower === "playwright") {
    searchPackages.push("playwright", "@playwright/test", "@axe-core/playwright");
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

  // 4. Fetch latest published npm package version for candidateVersion
  const mainPkg = compLower === "playwright" ? "@playwright/test" : validComp;
  if (items.some((it) => it.kind === "dependency") || compLower === "playwright") {
    try {
      const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(mainPkg)}/latest`, {
        signal: AbortSignal.timeout(3000)
      });
      if (res.ok) {
        const data = (await res.json()) as { version?: string };
        if (data && typeof data.version === "string") {
          candidateVersion = data.version;
        }
      }
    } catch {
      // offline or network failure
    }
  }

  return {
    fixSurface: items,
    candidateVersion
  };
}
