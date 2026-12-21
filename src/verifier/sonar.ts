// Read-only SonarQube Cloud client. The token is only ever sent in the Authorization header.

export interface PullRequestAnalysis {
  analysedSha: string;
  analysisDate: string;
}

export interface SonarIssue {
  rule: string;
  severity: string;
  type: string;
  file: string;
  line: number | null;
  message: string;
}
export interface FailedCondition {
  metric: string;
  comparator: string;
  threshold: string;
  actual: string;
}
export const MAX_ISSUES = 10;

export interface SonarClient {
  /** The latest analysis of a pull request, or null when there is none yet. */
  getPullRequestAnalysis(projectKey: string, prNumber: number): Promise<PullRequestAnalysis | null>;
  getGateStatus(projectKey: string, prNumber: number): Promise<string>;
  /** Open issues of a pull request, at most MAX_ISSUES. */
  getIssues?(projectKey: string, prNumber: number): Promise<SonarIssue[]>;
  /** The conditions of the gate that failed. */
  getFailedConditions?(projectKey: string, prNumber: number): Promise<FailedCondition[]>;
}

export interface GateResult {
  projectKey: string;
  pullRequest: number;
  status: string;
  analysedSha: string;
  analysisDate: string;
  checkedAt: string;
}

const REQUEST_TIMEOUT_MS = 30000;

/** A problem that may pass by itself: no answer, a busy or failing server, or nothing there yet. */
export class SonarUnavailableError extends Error {
  constructor(problem: string, endpoint: string) {
    super(`SonarQube request failed with ${problem}: ${endpoint}`);
    this.name = "SonarUnavailableError";
  }
}

/** Names the kind of failure only; the request, with its token, stays out. */
function networkProblem(err: unknown, endpoint: string): SonarUnavailableError {
  const { name, cause } = err as { name?: string; cause?: { code?: unknown } };
  if (name === "TimeoutError") return new SonarUnavailableError("a request timeout", endpoint);
  const code = typeof cause?.code === "string" ? ` (${cause.code})` : "";
  return new SonarUnavailableError(`a network error${code}`, endpoint);
}

export class SonarCloudClient implements SonarClient {
  private readonly token: string;

  constructor(
    token: string | undefined,
    private readonly baseUrl = "https://sonarcloud.io",
    private readonly fetchFn: typeof fetch = fetch
  ) {
    if (!token) {
      throw new Error("SONAR_TOKEN is not set.");
    }
    this.token = token;
  }

  /** Returns null on 404; any other failure is thrown, a passing one as `SonarUnavailableError`. */
  private async get(endpoint: string): Promise<any | null> {
    const res = await this.fetchFn(`${this.baseUrl}/${endpoint}`, {
      headers: { authorization: `Basic ${Buffer.from(`${this.token}:`).toString("base64")}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }).catch((err: unknown) => {
      throw networkProblem(err, endpoint);
    });
    if (res.status === 404) return null;
    if (res.status === 429 || res.status >= 500) throw new SonarUnavailableError(`HTTP ${res.status}`, endpoint);
    if (!res.ok) {
      throw new Error(`SonarQube request failed with HTTP ${res.status}: ${endpoint}`);
    }
    return res.json().catch((err: unknown) => {
      // The answer can still break off while it is read; one that is not JSON is a fault.
      throw err instanceof SyntaxError ? err : networkProblem(err, endpoint);
    });
  }

  async getPullRequestAnalysis(projectKey: string, prNumber: number): Promise<PullRequestAnalysis | null> {
    const endpoint = `api/project_pull_requests/list?project=${encodeURIComponent(projectKey)}`;
    const body = await this.get(endpoint);
    if (body === null) return null;
    if (!Array.isArray(body.pullRequests)) {
      throw new Error(`Unexpected SonarQube response: ${endpoint}`);
    }

    const entry = body.pullRequests.find((p: any) => String(p?.key) === String(prNumber));
    if (typeof entry?.commit?.sha !== "string") return null;
    return { analysedSha: entry.commit.sha, analysisDate: String(entry.analysisDate ?? "") };
  }

  async getGateStatus(projectKey: string, prNumber: number): Promise<string> {
    const endpoint = `api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}&pullRequest=${prNumber}`;
    const body = await this.get(endpoint);
    if (body === null) throw new SonarUnavailableError("HTTP 404", endpoint);
    const status = body?.projectStatus?.status;
    if (typeof status !== "string") {
      throw new Error(`Unexpected SonarQube response: ${endpoint}`);
    }
    return status;
  }

  async getIssues(projectKey: string, prNumber: number): Promise<SonarIssue[]> {
    const query = new URLSearchParams({
      componentKeys: projectKey,
      pullRequest: String(prNumber),
      resolved: "false",
      ps: String(MAX_ISSUES),
      s: "SEVERITY",
      asc: "false"
    });
    const endpoint = `api/issues/search?${query}`;
    const body = await this.get(endpoint);
    if (body === null) throw new SonarUnavailableError("HTTP 404", endpoint);
    if (!Array.isArray(body.issues)) throw new Error(`Unexpected SonarQube response: ${endpoint}`);
    const prefix = `${projectKey}:`;
    return body.issues.slice(0, MAX_ISSUES).map((i: any) => {
      const component = String(i?.component ?? "");
      return {
        rule: String(i?.rule ?? ""),
        severity: String(i?.severity ?? ""),
        type: String(i?.type ?? ""),
        file: component.startsWith(prefix) ? component.slice(prefix.length) : component,
        line: Number.isInteger(i?.line) ? i.line : null,
        message: String(i?.message ?? "")
      };
    });
  }

  async getFailedConditions(projectKey: string, prNumber: number): Promise<FailedCondition[]> {
    const endpoint = `api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}&pullRequest=${prNumber}`;
    const body = await this.get(endpoint);
    if (body === null) throw new SonarUnavailableError("HTTP 404", endpoint);
    const conditions = body?.projectStatus?.conditions;
    if (!Array.isArray(conditions)) return [];
    return conditions
      .filter((c: any) => c?.status === "ERROR")
      .slice(0, MAX_ISSUES)
      .map((c: any) => ({
        metric: String(c.metricKey ?? ""),
        comparator: String(c.comparator ?? ""),
        threshold: String(c.errorThreshold ?? ""),
        actual: String(c.actualValue ?? "")
      }));
  }
}

export interface WaitForGateOptions {
  sonar: SonarClient;
  projectKey: string;
  prNumber: number;
  fixSha: string;
  timeoutMs: number;
  pollIntervalMs: number;
}

/** One look: the gate of `fixSha`, or undefined when it cannot be read yet, with the commit last analysed. */
async function pollGate({ sonar, projectKey, prNumber, fixSha }: WaitForGateOptions) {
  const before = await sonar.getPullRequestAnalysis(projectKey, prNumber);
  const seen = before?.analysedSha;
  if (before?.analysedSha !== fixSha) return { seen };

  const status = await sonar.getGateStatus(projectKey, prNumber);
  // The gate answer names no commit, so check that no newer analysis arrived while reading it.
  const after = await sonar.getPullRequestAnalysis(projectKey, prNumber);
  if (after?.analysedSha !== fixSha || after.analysisDate !== before.analysisDate) return { seen };

  const gate: GateResult = {
    projectKey,
    pullRequest: prNumber,
    status,
    analysedSha: fixSha,
    analysisDate: after.analysisDate,
    checkedAt: new Date().toISOString()
  };
  return { seen, gate };
}

/** Waits for an analysis of exactly `fixSha` and returns its gate. Throws when the deadline passes first. */
export async function waitForGate(options: WaitForGateOptions): Promise<GateResult> {
  const { projectKey, prNumber, fixSha, timeoutMs, pollIntervalMs } = options;
  const start = Date.now();
  let lastSeen = "none";
  let lastProblem = "";

  while (Date.now() - start < timeoutMs) {
    try {
      const { seen, gate } = await pollGate(options);
      if (gate) return gate;
      lastSeen = seen ?? lastSeen;
    } catch (err: unknown) {
      if (!(err instanceof SonarUnavailableError)) throw err;
      lastProblem = ` Last problem: ${err.message}`;
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  throw new Error(
    `Timed out waiting for a SonarQube analysis of ${fixSha} on pull request ${prNumber} of '${projectKey}' (last analysed: ${lastSeen}).${lastProblem}`
  );
}
