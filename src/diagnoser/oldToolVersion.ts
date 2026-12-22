import type { GitHubClient } from "../github/gh.js";

/** The registry document of `typescript` is 16 MB today. */
const REGISTRY_URL = "https://registry.npmjs.org/typescript";
const REGISTRY_TIMEOUT_MS = 30_000;
const REGISTRY_MAX_BYTES = 40 * 1024 * 1024;
const MAX_REDIRECTS = 3;
/** Only the head of a log can be the runner's own text; a later line may come from a step. */
const LOG_HEAD_LINES = 200;

export interface ImageBuild {
  /** The calendar day of the build, `yyyy-mm-dd`. */
  date: string;
  /** The version as the log prints it, e.g. `20261129.29.1`. */
  version: string;
}

export type OldToolVersion = { version: string; imageVersion: string } | { reason: string };

const LOG_TIMESTAMP = /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z )?/;

function lineText(line: string): string {
  return line.replace(/^\uFEFF/, "").replace(LOG_TIMESTAMP, "").trimEnd();
}

/** `yyyymmdd` as `yyyy-mm-dd`, only for a real calendar date. */
function calendarDate(compact: string): string | undefined {
  const year = Number(compact.slice(0, 4));
  const month = Number(compact.slice(4, 6));
  const day = Number(compact.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return date.toISOString().slice(0, 10);
}

/**
 * The build of the runner image `label` that a log names: the `Version: <yyyymmdd>.<n>(.<n>)` line directly after the
 * line `Image: <label>`. Only the first 200 lines count. No real date, two such image lines or another line between
 * them: undefined.
 */
export function imageBuildDate(log: string, label: string): ImageBuild | undefined {
  const lines = log.split(/\r?\n/, LOG_HEAD_LINES).map(lineText);
  const wanted = `Image: ${label}`;
  const at = lines.flatMap((text, i) => (text === wanted ? [i] : []));
  if (at.length !== 1 || at[0] + 1 >= lines.length) return undefined;
  const match = /^Version: (\d{8}\.\d+(?:\.\d+)?)$/.exec(lines[at[0] + 1]);
  if (!match) return undefined;
  const date = calendarDate(match[1].slice(0, 8));
  return date ? { date, version: match[1] } : undefined;
}

const FINAL_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] - y[i];
  }
  return 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The highest version (by number) of a registry document that is `x.y.z` only, not deprecated, present in `versions`
 * and published before `date` (`yyyy-mm-dd`) at 00:00 UTC.
 */
export function newestReleaseBefore(registryDocument: unknown, date: string): string | undefined {
  if (!isRecord(registryDocument) || !isRecord(registryDocument.versions) || !isRecord(registryDocument.time)) return undefined;
  const cutoff = Date.parse(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(cutoff)) return undefined;
  const { versions, time } = registryDocument;
  let best: string | undefined;
  for (const version of Object.keys(versions)) {
    if (!FINAL_VERSION.test(version)) continue;
    const entry = versions[version];
    if (!isRecord(entry) || entry.deprecated) continue;
    const published = typeof time[version] === "string" ? Date.parse(time[version] as string) : Number.NaN;
    if (Number.isNaN(published) || published >= cutoff) continue;
    if (best === undefined || compareVersions(version, best) > 0) best = version;
  }
  return best;
}

/** The id of a job of `repo` in the form `https://github.com/<repo>/actions/runs/<n>/job/<n>`. */
function jobIdOf(url: unknown, repo: string): number | undefined {
  const prefix = `https://github.com/${repo}/actions/runs/`;
  if (typeof url !== "string" || !url.startsWith(prefix)) return undefined;
  const id = Number(/^\d+\/job\/(\d+)$/.exec(url.slice(prefix.length))?.[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** The registry's answer as text, within the time and size limits and without a redirect to another host. */
async function readRegistry(fetchFn: typeof fetch): Promise<string> {
  const signal = AbortSignal.timeout(REGISTRY_TIMEOUT_MS);
  let url = REGISTRY_URL;
  for (let hops = 0; ; hops++) {
    const res = await fetchFn(url, { signal, redirect: "manual", headers: { accept: "application/json" } });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      const next = location ? new URL(location, url) : undefined;
      if (!next || next.protocol !== "https:" || next.host !== new URL(REGISTRY_URL).host || hops >= MAX_REDIRECTS) {
        throw new Error("the registry redirected somewhere else");
      }
      url = next.href;
      continue;
    }
    if (!res.ok) throw new Error(`the registry answered HTTP ${res.status}`);
    const declared = Number(res.headers.get("content-length"));
    if (declared > REGISTRY_MAX_BYTES) throw new Error("the registry document is too large");
    if (!res.body) {
      const text = await res.text();
      if (text.length > REGISTRY_MAX_BYTES) throw new Error("the registry document is too large");
      return text;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > REGISTRY_MAX_BYTES) {
        await reader.cancel();
        throw new Error("the registry document is too large");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface OldJob {
  conclusion: string | null;
  url: string;
}

/**
 * The TypeScript version that was the newest release when the OLD image of a job was built: the date comes from the log
 * of the job that passed on `oldLabel`, the release from the registry. Any problem gives a reason, never a guess and
 * never `latest`. `fetchFn` is a parameter so that tests need no network.
 */
export async function findOldToolVersion(
  repo: string,
  oldJob: OldJob | null | undefined,
  oldLabel: string,
  gh: Pick<GitHubClient, "getJobLog">,
  fetchFn: typeof fetch = fetch
): Promise<OldToolVersion> {
  if (!oldJob) return { reason: "the canary result has no job on the old image" };
  if (oldJob.conclusion !== "success") return { reason: "the job did not pass on the old image" };
  const jobId = jobIdOf(oldJob.url, repo);
  if (jobId === undefined) return { reason: "the old job has no usable job id in its URL" };

  let build: ImageBuild | undefined;
  try {
    build = imageBuildDate(await gh.getJobLog(repo, jobId), oldLabel);
  } catch (err) {
    return { reason: `the log of the old job could not be read: ${describe(err)}` };
  }
  if (!build) return { reason: `the log of the old job names no build date for image ${oldLabel}` };

  let document: unknown;
  try {
    document = JSON.parse(await readRegistry(fetchFn));
  } catch (err) {
    return { reason: `the registry document of typescript could not be read: ${describe(err)}` };
  }
  const version = newestReleaseBefore(document, build.date);
  if (!version) return { reason: `the registry has no final release of typescript before ${build.date}` };
  return { version, imageVersion: build.version };
}
