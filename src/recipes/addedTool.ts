// The change rules of the recipe `removed-npm-tool`: `package.json` gains exactly one entry, `devDependencies.typescript`,
// and the lockfile gains only what that entry needs. Pure: it reads nothing, calls nothing, and is used by the boundary
// and by the Guard alike. Every object read here is read with own keys only, so that `__proto__` cannot hide a change.

/** The one tool this recipe may add. A constant of its own: it is read from no diagnosis, no migration result, no file. */
export const ADDED_TOOL = "typescript";

const FINAL_VERSION = /^\d+\.\d+\.\d+$/;
const PLATFORM_PACKAGE = /^@typescript\/typescript-[a-z0-9][a-z0-9._-]*$/;
const DEP_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const NPM_FLAGS = ["dev", "optional", "peer", "devOptional"];
const REGISTRY = "https://registry.npmjs.org/";

export interface AddedToolInput {
  basePackageJson: string | null | undefined;
  headPackageJson: string | null | undefined;
  baseLockfile: string | null | undefined;
  headLockfile: string | null | undefined;
  /** The exact version the boundary requires (the candidate's); the Guard gives none. */
  expectedVersion?: string;
}

export interface AddedToolProblemList {
  packageJson: string[];
  lockfile: string[];
}

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const own = (obj: Obj, key: string): unknown => (Object.hasOwn(obj, key) ? obj[key] : undefined);
const ownObj = (obj: Obj, key: string): Obj | undefined => {
  const value = own(obj, key);
  return isObj(value) ? value : undefined;
};

function parseObject(text: string | null | undefined): Obj | undefined {
  if (typeof text !== "string" || text === "") return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isObj(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Deep equality over own keys only. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => same(item, b[i]));
  }
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

/** A copy without some own keys. `Object.fromEntries` defines keys, so a `__proto__` key stays a plain key. */
function without(obj: Obj, drop: (key: string) => boolean): Obj {
  return Object.fromEntries(Object.entries(obj).filter(([key]) => !drop(key)));
}

/** A package.json or root entry without `devDependencies.typescript`; an object that holds nothing else is dropped. */
function withoutTool(pkg: Obj, base: Obj): Obj {
  const dev = ownObj(pkg, "devDependencies");
  if (!dev) return pkg;
  const rest = without(dev, (key) => key === ADDED_TOOL);
  const hadDev = Object.hasOwn(base, "devDependencies");
  if (Object.keys(rest).length === 0 && !hadDev) return without(pkg, (key) => key === "devDependencies");
  return { ...without(pkg, (key) => key === "devDependencies"), devDependencies: rest };
}

function declaredIn(pkg: Obj): string[] {
  return DEP_SECTIONS.filter((section) => {
    const deps = ownObj(pkg, section);
    return deps !== undefined && Object.hasOwn(deps, ADDED_TOOL);
  });
}

function packageJsonProblems(base: Obj | undefined, head: Obj | undefined, expectedVersion?: string): string[] {
  if (!base || !head) return ["package.json is missing or invalid on one side"];
  const problems: string[] = [];

  const already = declaredIn(base);
  if (already.length > 0) problems.push(`'${ADDED_TOOL}' is declared already in ${already.join(", ")}`);

  const added = ownObj(head, "devDependencies");
  const version = added ? own(added, ADDED_TOOL) : undefined;
  if (typeof version !== "string") {
    problems.push(`devDependencies.${ADDED_TOOL} was not added`);
  } else {
    if (!FINAL_VERSION.test(version)) {
      problems.push(`devDependencies.${ADDED_TOOL} is '${version.slice(0, 60)}', not an exact final version`);
    }
    if (expectedVersion !== undefined && version !== expectedVersion) {
      problems.push(`devDependencies.${ADDED_TOOL} is '${version.slice(0, 60)}', not the candidate version ${expectedVersion}`);
    }
  }

  const others = declaredIn(head).filter((section) => section !== "devDependencies");
  if (others.length > 0) problems.push(`'${ADDED_TOOL}' is declared in ${others.join(", ")}`);

  if (!same(withoutTool(head, base), base)) {
    problems.push(`package.json changes more than devDependencies.${ADDED_TOOL}`);
  }
  return problems;
}

/** Compares entries ignoring the flags that npm may recompute. */
function sameIgnoringFlags(a: unknown, b: unknown): boolean {
  if (!isObj(a) || !isObj(b)) return same(a, b);
  return same(
    without(a, (key) => NPM_FLAGS.includes(key)),
    without(b, (key) => NPM_FLAGS.includes(key))
  );
}

/** The `dependencies` tree of lockfile version 2: the same comparison, flags ignored at every depth. */
function sameTreeEntry(a: unknown, b: unknown): boolean {
  if (!isObj(a) || !isObj(b)) return same(a, b);
  const keys = Object.keys(a).filter((key) => !NPM_FLAGS.includes(key));
  const otherKeys = Object.keys(b).filter((key) => !NPM_FLAGS.includes(key));
  if (keys.length !== otherKeys.length) return false;
  return keys.every((key) => {
    if (!Object.hasOwn(b, key)) return false;
    if (key !== "dependencies") return same(a[key], b[key]);
    const x = a[key];
    const y = b[key];
    if (!isObj(x) || !isObj(y)) return same(x, y);
    const names = Object.keys(x);
    return names.length === Object.keys(y).length && names.every((name) => Object.hasOwn(y, name) && sameTreeEntry(x[name], y[name]));
  });
}

/** The problems that every added entry has, whatever its name. */
function addedEntryProblems(name: string, entry: unknown): string[] {
  if (!isObj(entry)) return [`added lockfile entry '${name}' is not an object`];
  const problems: string[] = [];
  const resolved = own(entry, "resolved");
  const integrity = own(entry, "integrity");
  if (typeof resolved !== "string" || !resolved.startsWith(`${REGISTRY}${name}/-/`)) {
    problems.push(`added package '${name}' is not resolved from ${REGISTRY}${name}/-/`);
  }
  if (typeof integrity !== "string" || !integrity.startsWith("sha512-")) {
    problems.push(`added package '${name}' has no sha512 integrity`);
  }
  if (Object.hasOwn(entry, "hasInstallScript")) problems.push(`added package '${name}' has an install script flag`);
  if (Object.hasOwn(entry, "link")) problems.push(`added package '${name}' is a link`);
  return problems;
}

function platformProblems(name: string, entry: unknown, listed: unknown): string[] {
  if (!isObj(entry)) return [];
  const problems: string[] = [];
  if (typeof listed !== "string") {
    problems.push(`added package '${name}' is not listed in the optionalDependencies of ${ADDED_TOOL}`);
  } else if (own(entry, "version") !== listed || !FINAL_VERSION.test(listed)) {
    problems.push(`added package '${name}' is not at exactly the listed version ${listed}`);
  }
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "bundleDependencies"]) {
    if (Object.hasOwn(entry, field)) problems.push(`added package '${name}' has ${field}`);
  }
  return problems;
}

/** The names that a lockfile `packages` or `dependencies` section gains, and their problems. */
function addedNames(names: string[], platforms: Obj, describe: string): string[] {
  return names
    .filter((name) => name !== ADDED_TOOL && !(PLATFORM_PACKAGE.test(name) && Object.hasOwn(platforms, name)))
    .map((name) => `${describe} adds '${name}', which is not '${ADDED_TOOL}' or one of its listed platform packages`);
}

function lockfileProblems(
  base: Obj | undefined,
  head: Obj | undefined,
  declared: string | undefined
): string[] {
  if (!base || !head) return ["package-lock.json is missing or unreadable on one side"];
  const problems: string[] = [];

  const baseVersion = own(base, "lockfileVersion");
  const headVersion = own(head, "lockfileVersion");
  if (baseVersion !== 2 && baseVersion !== 3) problems.push("package-lock.json lockfileVersion is neither 2 nor 3");
  if (baseVersion !== headVersion) problems.push("package-lock.json lockfileVersion changed");

  const basePackages = ownObj(base, "packages");
  const headPackages = ownObj(head, "packages");
  if (!basePackages || !headPackages) return [...problems, "package-lock.json has no 'packages' section on one side"];

  const skipTop = (key: string) => key === "packages" || key === "dependencies";
  if (!same(without(base, skipTop), without(head, skipTop))) {
    problems.push("package-lock.json changes a top-level field");
  }

  // The entries of the base: all still there, unchanged but for the root and the recomputed flags.
  for (const key of Object.keys(basePackages)) {
    if (!Object.hasOwn(headPackages, key)) {
      problems.push(`lockfile entry '${key}' was removed`);
    } else if (key === "") {
      const baseRoot = basePackages[key];
      const headRoot = headPackages[key];
      if (!isObj(baseRoot) || !isObj(headRoot) || !same(withoutTool(headRoot, baseRoot), baseRoot)) {
        problems.push("the root entry of the lockfile changes more than devDependencies." + ADDED_TOOL);
      } else {
        const rootDev = ownObj(headRoot, "devDependencies");
        const rootVersion = rootDev ? own(rootDev, ADDED_TOOL) : undefined;
        if (rootVersion !== declared) problems.push(`the root entry of the lockfile does not declare ${ADDED_TOOL} as package.json does`);
      }
    } else if (!sameIgnoringFlags(basePackages[key], headPackages[key])) {
      problems.push(`lockfile entry '${key}' changed`);
    }
  }
  if (!Object.hasOwn(headPackages, "") && !Object.hasOwn(basePackages, "")) problems.push("the lockfile has no root entry");

  // The entries that are new.
  const addedKeys = Object.keys(headPackages).filter((key) => key !== "" && !Object.hasOwn(basePackages, key));
  const toolKey = `node_modules/${ADDED_TOOL}`;
  const toolEntry = Object.hasOwn(headPackages, toolKey) && !Object.hasOwn(basePackages, toolKey) ? headPackages[toolKey] : undefined;
  if (!isObj(toolEntry)) {
    problems.push(`the lockfile does not add '${toolKey}'`);
  } else if (declared !== undefined && own(toolEntry, "version") !== declared) {
    problems.push(`'${toolKey}' is locked at ${String(own(toolEntry, "version"))}, not at the declared ${declared}`);
  }
  const platforms = (isObj(toolEntry) ? ownObj(toolEntry, "optionalDependencies") : undefined) ?? {};

  const allowedKeys = new Set<string>([toolKey]);
  for (const key of addedKeys) {
    const name = key.startsWith("node_modules/") ? key.slice("node_modules/".length) : "";
    if (key !== toolKey) {
      const ok = name !== "" && PLATFORM_PACKAGE.test(name) && Object.hasOwn(platforms, name);
      if (!ok) {
        problems.push(`the lockfile adds '${key}', which is not '${ADDED_TOOL}' or one of its listed platform packages`);
        continue;
      }
      allowedKeys.add(key);
      problems.push(...platformProblems(name, headPackages[key], platforms[name]));
    }
    problems.push(...addedEntryProblems(name, headPackages[key]));
  }

  // The old `dependencies` tree: kept as it was, and gaining the same packages at most.
  const baseTree = ownObj(base, "dependencies");
  const headTree = ownObj(head, "dependencies");
  if (Object.hasOwn(base, "dependencies") !== Object.hasOwn(head, "dependencies")) {
    problems.push("the 'dependencies' tree of the lockfile appeared or disappeared");
  } else if (baseTree && headTree) {
    for (const name of Object.keys(baseTree)) {
      if (!Object.hasOwn(headTree, name)) problems.push(`'dependencies' entry '${name}' was removed`);
      else if (!sameTreeEntry(baseTree[name], headTree[name])) problems.push(`'dependencies' entry '${name}' changed`);
    }
    const treeAdded = Object.keys(headTree).filter((name) => !Object.hasOwn(baseTree, name));
    problems.push(...addedNames(treeAdded, platforms, "the 'dependencies' tree"));
    for (const name of treeAdded) {
      const entry = headTree[name];
      const wanted = name === ADDED_TOOL ? declared : own(platforms, name);
      if (isObj(entry) && wanted !== undefined && own(entry, "version") !== wanted) {
        problems.push(`'dependencies' entry '${name}' is not at version ${String(wanted)}`);
      }
    }
  } else if (Object.hasOwn(base, "dependencies")) {
    problems.push("the 'dependencies' tree of the lockfile is not an object");
  }

  return problems;
}

/** The problems of the change, split by file. */
export function addedToolProblemsByFile(input: AddedToolInput): AddedToolProblemList {
  const basePkg = parseObject(input.basePackageJson);
  const headPkg = parseObject(input.headPackageJson);
  const packageJson = packageJsonProblems(basePkg, headPkg, input.expectedVersion);

  const added = headPkg ? ownObj(headPkg, "devDependencies") : undefined;
  const declaredValue = added ? own(added, ADDED_TOOL) : undefined;
  const declared = typeof declaredValue === "string" ? declaredValue : undefined;
  const lockfile = lockfileProblems(parseObject(input.baseLockfile), parseObject(input.headLockfile), declared);
  return { packageJson, lockfile };
}

/** Every problem of the change as text; empty means the change is exactly the allowed one. */
export function addedToolProblems(input: AddedToolInput): string[] {
  const { packageJson, lockfile } = addedToolProblemsByFile(input);
  return [...packageJson, ...lockfile];
}
