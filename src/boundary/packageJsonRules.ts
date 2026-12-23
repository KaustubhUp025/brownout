export interface CheckPackageJsonResult {
  violations: string[];
  tierReasons: string[];
}

export function parseSemverTuple(vStr: string): [number, number, number] | null {
  const cleaned = vStr.replace(/^[\^~>=<v\s]+/, "").trim();
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(cleaned);
  if (!match) return null;
  const major = parseInt(match[1], 10);
  const minor = parseInt(match[2], 10);
  const patch = match[3] ? parseInt(match[3], 10) : 0;
  return [major, minor, patch];
}

export function compareSemverTuples(a: [number, number, number], b: [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

export function checkPackageJsonRules(
  basePkgStr: string,
  curPkgStr: string
): CheckPackageJsonResult {
  const violations: string[] = [];
  const tierReasons: string[] = [];

  if (!curPkgStr) return { violations, tierReasons };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let basePkg: any = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let curPkg: any = {};

  try {
    basePkg = basePkgStr ? JSON.parse(basePkgStr) : {};
  } catch (err: unknown) {
    basePkg = {};
  }

  try {
    curPkg = JSON.parse(curPkgStr);
  } catch (err) {
    violations.push(`Failed to parse package.json: ${String(err)}`);
    return { violations, tierReasons };
  }

  if (JSON.stringify(basePkg.scripts ?? {}) !== JSON.stringify(curPkg.scripts ?? {})) {
    violations.push("Modifying 'scripts' in package.json is forbidden.");
  }

  const depSections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

  for (const sec of depSections) {
    const baseDeps: Record<string, string> = basePkg[sec] ?? {};
    const curDeps: Record<string, string> = curPkg[sec] ?? {};

    for (const [pkgName, curVerRaw] of Object.entries(curDeps)) {
      if (typeof curVerRaw !== "string") continue;

      if (!baseDeps[pkgName]) {
        tierReasons.push(`New dependency added in package.json: '${pkgName}' (${curVerRaw})`);
      } else {
        const baseVerRaw = baseDeps[pkgName];
        if (typeof baseVerRaw !== "string") continue;

        // An unchanged entry is not this change's doing: only a changed or raised prerelease is forbidden.
        const prerelease =
          curVerRaw.includes("-alpha") || curVerRaw.includes("-beta") || curVerRaw.includes("-rc") || curVerRaw.includes("-dev");
        if (prerelease && curVerRaw !== baseVerRaw) {
          violations.push(`Prerelease version forbidden for '${pkgName}' in package.json: ${curVerRaw}.`);
        }

        const baseTuple = parseSemverTuple(baseVerRaw);
        const curTuple = parseSemverTuple(curVerRaw);

        if (baseTuple && curTuple) {
          if (compareSemverTuples(curTuple, baseTuple) < 0) {
            violations.push(
              `Version downgrade detected for '${pkgName}' in package.json: ${baseVerRaw} -> ${curVerRaw}.`
            );
          } else if (curTuple[0] > baseTuple[0]) {
            tierReasons.push(
              `Major version bump for '${pkgName}' in package.json: ${baseVerRaw} -> ${curVerRaw}`
            );
          }
        }
      }
    }
  }

  violations.push(...removedDependencyViolations(basePkg, curPkg, depSections));

  return { violations, tierReasons };
}

function sectionNames(pkg: Record<string, unknown>, section: string): string[] {
  const deps = pkg[section];
  return deps !== null && typeof deps === "object" ? Object.keys(deps) : [];
}

/** A dependency of the base file that is in no dependency section of the changed file; one violation per name. */
function removedDependencyViolations(
  basePkg: Record<string, unknown>,
  curPkg: Record<string, unknown>,
  sections: string[]
): string[] {
  const kept = new Set(sections.flatMap((section) => sectionNames(curPkg, section)));
  const removed = new Set<string>();
  for (const section of sections) {
    for (const name of sectionNames(basePkg, section)) {
      if (!kept.has(name)) removed.add(name);
    }
  }
  return [...removed].map((name) => `Removing dependency '${name}' from package.json is forbidden.`);
}
