// `brownout doctor`: what a new user is missing, one line per check. Read-only: it writes no file and never
// prints the value of a variable, a part of one or its length: only whether it is set.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { MODEL_KEY_ENV } from "./config/model.js";
import { TargetConfig, isRepoAllowed, loadConfig } from "./config.js";
import type { GitHubClient } from "./github/gh.js";
import { checkSignedIn } from "./github/signIn.js";
import { missingPrerequisites } from "./night/preflight.js";
import { WEBHOOK_ENV } from "./util/redact.js";

export type DoctorStatus = "ok" | "missing" | "optional";

export interface DoctorLine {
  status: DoctorStatus;
  text: string;
  /** The one command or setting that repairs it. */
  fix?: string;
}

export interface DoctorReport {
  lines: DoctorLine[];
  works: string[];
  blocked: Array<{ command: string; needs: string[] }>;
  /** True when `scout` and `canary` can run. */
  ok: boolean;
}

export interface DoctorDeps {
  gh: GitHubClient;
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  /** The `engines.node` range. Read from package.json when not given. */
  engine?: string;
  dockerWorks?: () => Promise<boolean>;
  configPath?: string;
}

const NEED_LABELS: Record<string, string> = {
  node: "a newer Node",
  gh: "gh signed in",
  targets: "a target you can push to",
  docker: "Docker",
  model: MODEL_KEY_ENV,
  sonar: "SONAR_TOKEN"
};

const CANARY_NEEDS = ["node", "gh", "targets"];
const PAID_NEEDS = [...CANARY_NEEDS, "docker", "model"];
const COMMAND_NEEDS: Array<[string, string[]]> = [
  ["scout", ["node", "gh"]],
  ["canary", CANARY_NEEDS],
  ["diagnose", ["node", "gh"]],
  ["pin", CANARY_NEEDS],
  ["ready-setup", CANARY_NEEDS],
  ["migrate", PAID_NEEDS],
  ["verify", [...CANARY_NEEDS, "sonar"]],
  ["remediate", [...PAID_NEEDS, "sonar"]],
  ["guard", CANARY_NEEDS],
  ["night --max-usd 0", CANARY_NEEDS],
  ["night (with a budget)", [...PAID_NEEDS, "sonar"]]
];

function engineRange(): string | undefined {
  try {
    const file = fileURLToPath(new URL("../package.json", import.meta.url));
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { engines?: { node?: string } }).engines?.node;
  } catch {
    return undefined;
  }
}

/** True when `version` is at least the `>=x.y.z` of `range`. A range of another shape is not checked. */
export function satisfiesMinimum(version: string, range: string): boolean {
  const match = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(range.trim());
  if (!match) return true;
  const wanted = [match[1], match[2], match[3]].map((part) => Number(part ?? 0));
  const have = version.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((have[i] ?? 0) !== wanted[i]) return (have[i] ?? 0) > wanted[i];
  }
  return true;
}

function shortReason(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return (text.split(/\r?\n/)[0] ?? "").trim().slice(0, 120);
}

interface RepoRead {
  default_branch?: unknown;
  permissions?: { push?: unknown };
}

/** The lines of one target, and whether `canary` can use it. */
async function checkTarget(gh: GitHubClient, repo: string, configured: string | undefined): Promise<{ lines: DoctorLine[]; usable: boolean }> {
  let info: RepoRead;
  try {
    info = (await gh.api<RepoRead>(`repos/${repo}`)) ?? {};
  } catch (err: unknown) {
    const fix = "check the name in brownout.config.json, or ask the owner for access";
    return { lines: [{ status: "missing", text: `${repo}: cannot be read (${shortReason(err)})`, fix }], usable: false };
  }
  const base = configured || (typeof info.default_branch === "string" ? info.default_branch : "");
  const lines: DoctorLine[] = [];
  let baseExists = false;
  if (!base) {
    lines.push({ status: "missing", text: `${repo}: no base branch`, fix: `set "baseRef" for it in brownout.config.json` });
  } else {
    try {
      baseExists = (await gh.getRef(repo, base)) !== null;
    } catch (err: unknown) {
      lines.push({ status: "missing", text: `${repo}: base branch ${base} cannot be read (${shortReason(err)})` });
    }
    if (baseExists) lines.push({ status: "ok", text: `${repo}: readable, base branch ${base} exists` });
    else if (lines.length === 0) {
      lines.push({ status: "missing", text: `${repo}: base branch ${base} does not exist`, fix: `fix "baseRef" for it in brownout.config.json` });
    }
  }
  const canPush = info.permissions?.push === true;
  lines.push(
    canPush
      ? { status: "ok", text: `${repo}: write access (canary pushes branches)` }
      : { status: "missing", text: `${repo}: no write access (canary pushes branches)`, fix: "ask the owner for write access, or fork it and list the fork" }
  );
  return { lines, usable: baseExists && canPush };
}

async function checkTargets(deps: DoctorDeps, repo: string | undefined, signedIn: boolean): Promise<{ lines: DoctorLine[]; ok: boolean }> {
  let targets: Array<{ repo: string; baseRef?: string }>;
  const lines: DoctorLine[] = [];
  try {
    const configured: TargetConfig[] = loadConfig(deps.configPath).targets;
    if (repo) {
      targets = [{ repo, baseRef: configured.find((t) => t.repo === repo)?.baseRef }];
      if (!isRepoAllowed(repo, deps.configPath)) {
        const line = `{ "repo": ${JSON.stringify(repo)}, "baseRef": "<base branch>" }`;
        lines.push({ status: "missing", text: `${repo} is not in brownout.config.json`, fix: `add ${line} to "targets"` });
      }
    } else {
      targets = configured;
    }
  } catch (err: unknown) {
    const text = shortReason(err);
    return { lines: [{ status: "missing", text, fix: "fix brownout.config.json" }], ok: false };
  }
  if (targets.length === 0) {
    const fix = 'add { "repo": "owner/name", "baseRef": "main" } to "targets" in brownout.config.json';
    return { lines: [{ status: "missing", text: "brownout.config.json lists no targets", fix }], ok: false };
  }
  if (!signedIn) {
    lines.push({ status: "missing", text: "targets cannot be checked until gh is signed in", fix: "fix the gh line first" });
    return { lines, ok: false };
  }
  let usableTargets = 0;
  for (const target of targets) {
    const checked = await checkTarget(deps.gh, target.repo, target.baseRef);
    lines.push(...checked.lines);
    const allowed = !repo || isRepoAllowed(repo, deps.configPath);
    if (checked.usable && allowed) usableTargets++;
  }
  return { lines, ok: usableTargets > 0 };
}

export async function runDoctor(options: { repo?: string }, deps: DoctorDeps): Promise<DoctorReport> {
  const env = deps.env ?? process.env;
  const lines: DoctorLine[] = [];
  const missing = new Set<string>();

  const version = deps.nodeVersion ?? process.versions.node;
  const engine = deps.engine ?? engineRange();
  if (engine && !satisfiesMinimum(version, engine)) {
    missing.add("node");
    lines.push({ status: "missing", text: `Node ${version} is older than ${engine}`, fix: `install Node ${engine.replace(/^>=\s*/, "")} or newer` });
  } else {
    lines.push({ status: "ok", text: `Node ${version}${engine ? ` (needs ${engine})` : ""}` });
  }

  const signIn = await checkSignedIn(deps.gh);
  if (signIn.state === "ok") {
    lines.push({ status: "ok", text: "gh is installed and signed in" });
  } else {
    missing.add("gh");
    if (signIn.state === "gh-missing") {
      lines.push({ status: "missing", text: "gh was not found", fix: "install the GitHub CLI: https://cli.github.com" });
    } else if (signIn.state === "signed-out") {
      lines.push({ status: "missing", text: "gh is not signed in", fix: "gh auth login" });
    } else {
      lines.push({ status: "missing", text: signIn.message, fix: "check your connection, then run brownout doctor again" });
    }
  }

  const targets = await checkTargets(deps, options.repo, signIn.state === "ok");
  lines.push(...targets.lines);
  if (!targets.ok) missing.add("targets");

  const absent = await missingPrerequisites(env, deps.dockerWorks);
  const docker = !absent.includes("a working Docker");
  if (docker) lines.push({ status: "ok", text: "Docker is running" });
  else lines.push({ status: "missing", text: "Docker is not running", fix: "start Docker Desktop (or the docker service)" });
  if (!docker) missing.add("docker");
  for (const [id, name, why] of [
    ["model", MODEL_KEY_ENV, "migrate, remediate and the model fallback of diagnose"],
    ["sonar", "SONAR_TOKEN", "verify and remediate"]
  ] as const) {
    if (absent.includes(name)) {
      missing.add(id);
      lines.push({ status: "missing", text: `${name} is not set (${why})`, fix: `set the ${name} environment variable` });
    } else {
      lines.push({ status: "ok", text: `${name} is set` });
    }
  }
  if (env[WEBHOOK_ENV]?.trim()) lines.push({ status: "ok", text: `${WEBHOOK_ENV} is set` });
  else lines.push({ status: "optional", text: `${WEBHOOK_ENV} is not set (no Slack post)`, fix: `set ${WEBHOOK_ENV} to post reports to Slack` });

  const works: string[] = [];
  const blocked: DoctorReport["blocked"] = [];
  for (const [command, needs] of COMMAND_NEEDS) {
    const lacking = needs.filter((need) => missing.has(need)).map((need) => NEED_LABELS[need]);
    if (lacking.length === 0) works.push(command);
    else blocked.push({ command, needs: lacking });
  }
  return { lines, works, blocked, ok: works.includes("scout") && works.includes("canary") };
}

export function renderDoctor(report: DoctorReport): string[] {
  const out = report.lines.map(({ status, text, fix }) => `${status.padEnd(8)} ${text}${status !== "ok" && fix ? `  -> ${fix}` : ""}`);
  out.push("");
  out.push(`Works now: ${report.works.join(", ") || "nothing"}`);
  if (report.blocked.length > 0) {
    out.push(`Needs more: ${report.blocked.map((b) => `${b.command} (${b.needs.join(", ")})`).join("; ")}`);
  }
  return out;
}
