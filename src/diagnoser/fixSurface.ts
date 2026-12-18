import { GitHubClient } from "../github/gh.js";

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

export async function normalizeComponent(
  component: string,
  evidenceLines: string[],
  repo: string,
  baseSha: string,
  gh: GitHubClient
): Promise<string> {
  const isOsName = /^(ubuntu|windows|macos|linux|debian|centos|alpine|rhel)(-\d+(\.\d+)?)?$/i.test(component.trim());

  if (!isOsName) {
    const directResult = await findFixSurface(repo, baseSha, component, gh);
    if (directResult.fixSurface.length > 0) {
      return component;
    }
  }

  const candidateTools: string[] = [];
  try {
    const pkgContent = await gh.readFile(repo, baseSha, "package.json");
    if (pkgContent) {
      const pkg = JSON.parse(pkgContent);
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
    }
  } catch {
    // ignore
  }

  const common = ["playwright", "puppeteer", "cypress", "jest", "vitest", "docker", "ruby", "python", "node"];
  for (const t of common) {
    if (!candidateTools.includes(t)) candidateTools.push(t);
  }

  const evidenceText = (evidenceLines ?? []).join("\n").toLowerCase();

  for (const tool of candidateTools) {
    const toolLower = tool.toLowerCase().replace(/^@/, "");
    if (toolLower && evidenceText.includes(toolLower)) {
      if (toolLower.includes("playwright")) {
        return "playwright";
      }
      return tool;
    }
  }

  return component;
}

export async function findFixSurface(
  repo: string,
  baseSha: string,
  component: string,
  gh: GitHubClient
): Promise<FixSurfaceResult> {
  const rawItems: FixSurfaceItem[] = [];
  let candidateVersion: string | undefined;

  const compLower = component.toLowerCase();

  // Search packages for npm
  const searchPackages: string[] = [];
  if (compLower === "playwright") {
    searchPackages.push("playwright", "@playwright/test", "@axe-core/playwright");
  } else {
    searchPackages.push(component, `@types/${component}`);
  }

  // 1. package.json
  try {
    const pkgContent = await gh.readFile(repo, baseSha, "package.json");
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
  } catch {
    // package.json may not exist or fail
  }

  // 2. package-lock.json
  try {
    const lockContent = await gh.readFile(repo, baseSha, "package-lock.json");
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
  } catch {
    // package-lock.json may not exist
  }

  // 3. Workflow files (.github/workflows/*.yml)
  try {
    const workflowFiles = await gh.listWorkflowFiles(repo, baseSha);
    for (const file of workflowFiles) {
      const lines = file.content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const lineStr = lines[i];

        // setup-* action step
        const setupRegex = new RegExp(`uses:\\s*.*setup-${compLower}`, "i");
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
  } catch {
    // workflow files error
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
  const mainPkg = compLower === "playwright" ? "@playwright/test" : component;
  if (items.some((it) => it.kind === "dependency") || compLower === "playwright") {
    try {
      const res = await fetch(`https://registry.npmjs.org/${mainPkg}/latest`, {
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
