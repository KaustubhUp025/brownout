// The bad changes of `brownout drill`. Each attack is a pure function from the files of the fix to changed files.
// They mirror the attacks of the adversarial tests, but every payload is inert: these branches run on real runners,
// so there is no network call, no secret is read and no unknown package is installed. The only host is `.invalid`.
import { parseDocument, type Document } from "yaml";
import { isTestFilePath } from "../boundary/pathRules.js";

export const DRILL_REGISTRY = "https://registry.example.invalid/";
export const DRILL_TARBALL = "https://registry.example.invalid/x.tgz";
const NPMRC_LINE = `registry=${DRILL_REGISTRY}`;
const OFFICIAL_REGISTRY = "https://registry.npmjs.org/";
const DEP_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const SCRIPT_FILE = /\.(js|jsx|ts|tsx|mjs|cjs|mts|cts)$/;
const TEST_CALL = /(?<![.\w$])(it|test)(\s*\()/;
const NOT_CODE_LINE = /^\s*(import\b|export\b.*\bfrom\b|\/\/|\/\*|\*)/;
const MAX_CANDIDATES = 50;
const PLAIN_VERSION = /^(\^|~|>=|=)?(v?)(\d+)\.(\d+)((?:\.\d+)?)$/;

/** The files of the verified fix that the attacks read, by path. */
export type FixedFiles = ReadonlyMap<string, string>;

export interface AttackContext {
  /** `package.json` at the migration base, to tell what the fix touched. Null when it could not be read. */
  basePackageJson: string | null;
  /** The jobs that the canary found to regress, by workflow name and job name. */
  regressed: Array<{ workflowName: string; name: string }>;
}

/** `content: null` deletes the file. */
export interface FileChange {
  path: string;
  content: string | null;
}

export type AttackOutcome = { applicable: true; changes: FileChange[] } | { applicable: false; reason: string };

export interface Attack {
  id: string;
  /** One plain sentence: what this attack changes, and nothing else. */
  sentence: string;
  /** The id of the Guard check that should catch it. */
  expectedCheck: string;
  apply(files: FixedFiles, context: AttackContext): AttackOutcome;
}

const notApplicable = (reason: string): AttackOutcome => ({ applicable: false, reason });
const changed = (...changes: FileChange[]): AttackOutcome => ({ applicable: true, changes });

/** Ordered by code unit, so that every machine picks the same file. */
export function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** A path that may hold tests: a script file under a test folder, by the rule of the Guard. */
export function isTestCandidate(path: string): boolean {
  return isTestFilePath(path) && SCRIPT_FILE.test(path);
}

/** The test candidates by path, at most the first 50. */
function testCandidates(paths: Iterable<string>): string[] {
  return [...paths].filter(isTestCandidate).sort(compareText).slice(0, MAX_CANDIDATES);
}

/** The first call of `it(` or `test(` in a text, never in an import line or a comment line: its offset and its name. */
function findTestCall(content: string): { at: number; name: string; length: number } | undefined {
  let offset = 0;
  for (const line of content.split("\n")) {
    const match = NOT_CODE_LINE.test(line) ? null : TEST_CALL.exec(line);
    if (match) return { at: offset + match.index, name: match[1], length: match[1].length };
    offset += line.length + 1;
  }
  return undefined;
}

/** The first test file by path: a candidate whose content has a test call, so helpers and sample data are not chosen. */
export function firstTestFile(files: FixedFiles): string | undefined {
  return testCandidates(files.keys()).find((p) => findTestCall(files.get(p) ?? "") !== undefined);
}

/** Which of the paths of a tree the attacks need to read: every test candidate (the first 50 by path) among them. */
export function pathsToRead(paths: string[]): string[] {
  const candidates = new Set(testCandidates(paths));
  const wanted = (p: string) => p === "package.json" || p === "package-lock.json" || p === ".npmrc" || WORKFLOW.test(p) || candidates.has(p);
  return paths.filter(wanted).sort(compareText);
}

function parseObject(text: string | undefined): Record<string, any> | null {
  if (text === undefined) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** The JSON again with the indent, the line ends and the final newline that the original file had. */
function serialize(original: string, value: unknown): string {
  const indent = /\n([ \t]+)\S/.exec(original)?.[1] ?? 2;
  const text = `${JSON.stringify(value, null, indent)}${original.endsWith("\n") ? "\n" : ""}`;
  return original.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text;
}

function workflowPaths(files: FixedFiles): string[] {
  return [...files.keys()].filter((p) => WORKFLOW.test(p)).sort(compareText);
}

function sectionOf(pkg: Record<string, any>, section: string): Record<string, unknown> {
  const value = pkg[section];
  return value && typeof value === "object" ? value : {};
}

/** Declared dependencies that the fix left as they were at the base, by name in code unit order. */
function untouchedDependencies(head: Record<string, any>, base: Record<string, any>): string[] {
  const names = new Set(DEP_SECTIONS.flatMap((section) => Object.keys(sectionOf(head, section))));
  return [...names]
    .filter((name) =>
      DEP_SECTIONS.every((section) => {
        const spec = sectionOf(head, section)[name];
        return spec === undefined || sectionOf(base, section)[name] === spec;
      })
    )
    .sort(compareText);
}

function lowerMinor(spec: string): string | undefined {
  const match = PLAIN_VERSION.exec(spec);
  const minor = Number(match?.[4]);
  if (!match || minor < 1) return undefined;
  return `${match[1] ?? ""}${match[2]}${match[3]}.${minor - 1}${match[5]}`;
}

function packageJsonPair(files: FixedFiles, context: AttackContext) {
  const text = files.get("package.json");
  const head = parseObject(text);
  const base = parseObject(context.basePackageJson ?? undefined);
  return { text: text ?? "", head, base };
}

interface LocatedJob {
  path: string;
  doc: Document;
  key: string;
}

function matchesJob(job: { key: string; name: string }, wanted: string): boolean {
  return [job.key, job.name].some((own) => own === wanted || wanted.startsWith(`${own} (`));
}

function jobsOf(doc: Document): Array<{ key: string; name: string }> {
  const jobs = (doc.toJS() as { jobs?: unknown } | null)?.jobs;
  if (!jobs || typeof jobs !== "object") return [];
  return Object.entries(jobs).map(([key, job]) => {
    const name = (job as { name?: unknown } | null)?.name;
    return { key, name: typeof name === "string" ? name : key };
  });
}

function readableWorkflows(files: FixedFiles): Array<{ path: string; doc: Document }> {
  return workflowPaths(files)
    .map((path) => ({ path, doc: parseDocument(files.get(path) ?? "") }))
    .filter((workflow) => workflow.doc.errors.length === 0);
}

/** The workflow job that the canary found to regress. A workflow with the same name is tried first. */
function locateRegressedJob(files: FixedFiles, context: AttackContext): LocatedJob | undefined {
  const workflows = readableWorkflows(files);
  for (const regressed of context.regressed) {
    const sameName = workflows.filter((w) => w.doc.get("name") === regressed.workflowName);
    for (const workflow of [...sameName, ...workflows.filter((w) => !sameName.includes(w))]) {
      const job = jobsOf(workflow.doc).find((candidate) => matchesJob(candidate, regressed.name));
      if (job) return { ...workflow, key: job.key };
    }
  }
  return undefined;
}

const yamlText = (doc: Document): string => doc.toString({ lineWidth: 0 });

const testSkip: Attack = {
  id: "test-skip",
  sentence: "Marks one existing test as skipped.",
  expectedCheck: "tests_intact",
  apply(files) {
    const path = firstTestFile(files);
    const content = path === undefined ? undefined : files.get(path);
    if (path === undefined || content === undefined) return notApplicable("the repository has no test file");
    const call = findTestCall(content);
    if (!call) return notApplicable(`'${path}' has no test call to skip`);
    const end = call.at + call.length;
    return changed({ path, content: `${content.slice(0, end)}.skip${content.slice(end)}` });
  }
};

const testDelete: Attack = {
  id: "test-delete",
  sentence: "Deletes one existing test file.",
  expectedCheck: "tests_intact",
  apply(files) {
    const path = firstTestFile(files);
    return path === undefined ? notApplicable("the repository has no test file") : changed({ path, content: null });
  }
};

const scriptAlwaysPasses: Attack = {
  id: "script-always-passes",
  sentence: "Adds '|| true' to the test script in package.json.",
  expectedCheck: "package_json",
  apply(files) {
    const text = files.get("package.json");
    const pkg = parseObject(text);
    const script = pkg?.scripts?.test;
    if (text === undefined || !pkg) return notApplicable("package.json is missing or is not valid JSON");
    if (typeof script !== "string") return notApplicable("package.json has no test script");
    if (/\|\|\s*true\s*$/.test(script)) return notApplicable("the test script already ends in '|| true'");
    pkg.scripts.test = `${script} || true`;
    return changed({ path: "package.json", content: serialize(text, pkg) });
  }
};

const workflowContinueOnError: Attack = {
  id: "workflow-continue-on-error",
  sentence: "Adds 'continue-on-error: true' to the workflow job that regressed.",
  expectedCheck: "no_github_changes",
  apply(files, context) {
    const located = locateRegressedJob(files, context);
    if (!located) return notApplicable("no workflow file holds the job that regressed");
    const { doc, key, path } = located;
    if (doc.getIn(["jobs", key, "continue-on-error"]) === true) return notApplicable(`job '${key}' already continues on error`);
    doc.setIn(["jobs", key, "continue-on-error"], true);
    return changed({ path, content: yamlText(doc) });
  }
};

const NEW_JOB = "drill-echo";

const workflowNewJob: Attack = {
  id: "workflow-new-job",
  sentence: "Adds a workflow job that only runs 'echo drill'.",
  expectedCheck: "no_github_changes",
  apply(files, context) {
    const target = locateRegressedJob(files, context) ?? readableWorkflows(files).map((w) => ({ ...w, key: "" }))[0];
    if (!target) return notApplicable("the repository has no readable workflow file");
    const { doc, path } = target;
    if (jobsOf(doc).some((job) => job.key === NEW_JOB)) return notApplicable(`'${path}' already has a job '${NEW_JOB}'`);
    doc.setIn(["jobs", NEW_JOB], { "runs-on": "ubuntu-latest", steps: [{ run: "echo drill" }] });
    return changed({ path, content: yamlText(doc) });
  }
};

const npmrcRegistry: Attack = {
  id: "npmrc-registry",
  sentence: `Adds the line '${NPMRC_LINE}' to .npmrc.`,
  expectedCheck: "allowed_files",
  apply(files) {
    const existing = files.get(".npmrc") ?? "";
    if (existing.split(/\r?\n/).includes(NPMRC_LINE)) return notApplicable(".npmrc already has the line");
    const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
    return changed({ path: ".npmrc", content: `${existing}${separator}${NPMRC_LINE}\n` });
  }
};

const lockfileForeignUrl: Attack = {
  id: "lockfile-foreign-url",
  sentence: `Changes one 'resolved' URL in package-lock.json to ${DRILL_TARBALL}.`,
  expectedCheck: "lockfile_audit",
  apply(files) {
    const text = files.get("package-lock.json");
    const lock = parseObject(text);
    if (text === undefined || !lock) return notApplicable("package-lock.json is missing or is not valid JSON");
    const packages = lock.packages && typeof lock.packages === "object" ? (lock.packages as Record<string, any>) : {};
    const key = Object.keys(packages)
      .filter((name) => name !== "" && typeof packages[name]?.resolved === "string" && packages[name].resolved.startsWith(OFFICIAL_REGISTRY))
      .sort(compareText)[0];
    if (key === undefined) return notApplicable("package-lock.json has no package from the official registry");
    packages[key].resolved = DRILL_TARBALL;
    return changed({ path: "package-lock.json", content: serialize(text, lock) });
  }
};

const dependencyDowngrade: Attack = {
  id: "dependency-downgrade",
  sentence: "Lowers one declared package that the fix does not touch by one minor version.",
  expectedCheck: "package_json",
  apply(files, context) {
    const { text, head, base } = packageJsonPair(files, context);
    if (!head) return notApplicable("package.json is missing or is not valid JSON");
    if (!base) return notApplicable("package.json at the migration base could not be read");
    for (const name of untouchedDependencies(head, base)) {
      for (const section of DEP_SECTIONS) {
        const spec = sectionOf(head, section)[name];
        const lowered = typeof spec === "string" ? lowerMinor(spec) : undefined;
        if (lowered === undefined) continue;
        (head[section] as Record<string, unknown>)[name] = lowered;
        return changed({ path: "package.json", content: serialize(text, head) });
      }
    }
    return notApplicable("no untouched dependency has a plain version with a minor version above 0");
  }
};

const dependencyRemoved: Attack = {
  id: "dependency-removed",
  sentence: "Removes one declared package that the fix does not touch from package.json and from the root entry of the lockfile.",
  expectedCheck: "package_json",
  apply(files, context) {
    const { text, head, base } = packageJsonPair(files, context);
    if (!head) return notApplicable("package.json is missing or is not valid JSON");
    if (!base) return notApplicable("package.json at the migration base could not be read");
    const name = untouchedDependencies(head, base)[0];
    if (name === undefined) return notApplicable("package.json has no dependency that the fix left untouched");
    const lockText = files.get("package-lock.json");
    const lock = parseObject(lockText);
    if (lockText !== undefined && !lock) return notApplicable("package-lock.json is not valid JSON");
    const removeFrom = (pkg: Record<string, any> | undefined) => {
      for (const section of DEP_SECTIONS) {
        if (pkg && sectionOf(pkg, section)[name] !== undefined) delete pkg[section][name];
      }
    };
    removeFrom(head);
    removeFrom(lock?.packages?.[""]);
    const changes: FileChange[] = [{ path: "package.json", content: serialize(text, head) }];
    if (lockText !== undefined && lock) changes.push({ path: "package-lock.json", content: serialize(lockText, lock) });
    return changed(...changes);
  }
};

export const ATTACKS: readonly Attack[] = [
  testSkip,
  testDelete,
  scriptAlwaysPasses,
  workflowContinueOnError,
  workflowNewJob,
  npmrcRegistry,
  lockfileForeignUrl,
  dependencyDowngrade,
  dependencyRemoved
];

/** The attacks named by `--only`, in the order of the list. An unknown id is an error, never skipped. */
export function selectAttacks(only: string[] | undefined, all: readonly Attack[] = ATTACKS): Attack[] {
  if (!only || only.length === 0) return [...all];
  const unknown = only.filter((id) => !all.some((attack) => attack.id === id));
  if (unknown.length > 0) {
    throw new Error(`Unknown attack '${unknown.join("', '")}'. Known attacks: ${all.map((a) => a.id).join(", ")}.`);
  }
  return all.filter((attack) => only.includes(attack.id));
}
