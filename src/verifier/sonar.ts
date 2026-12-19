// Read-only SonarQube Cloud client. The token is only ever sent in the Authorization header.

export interface PullRequestAnalysis {
  analysedSha: string;
  analysisDate: string;
}

export interface SonarClient {
  /** The latest analysis of a pull request, or null when there is none yet. */
  getPullRequestAnalysis(projectKey: string, prNumber: number): Promise<PullRequestAnalysis | null>;
  getGateStatus(projectKey: string, prNumber: number): Promise<string>;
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

  /** Returns null on 404; any other failure is thrown. */
  private async get(endpoint: string): Promise<any | null> {
    const res = await this.fetchFn(`${this.baseUrl}/${endpoint}`, {
      headers: { authorization: `Basic ${Buffer.from(`${this.token}:`).toString("base64")}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`SonarQube request failed with HTTP ${res.status}: ${endpoint}`);
    }
    return res.json();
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
    const status = body?.projectStatus?.status;
    if (typeof status !== "string") {
      throw new Error(`Unexpected SonarQube response: ${endpoint}`);
    }
    return status;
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

/** Waits for an analysis of exactly `fixSha` and returns its gate. Throws when the deadline passes first. */
export async function waitForGate(options: WaitForGateOptions): Promise<GateResult> {
  const { sonar, projectKey, prNumber, fixSha, timeoutMs, pollIntervalMs } = options;
  const start = Date.now();
  let lastSeen = "none";

  while (Date.now() - start < timeoutMs) {
    const before = await sonar.getPullRequestAnalysis(projectKey, prNumber);
    if (before?.analysedSha === fixSha) {
      const status = await sonar.getGateStatus(projectKey, prNumber);
      // The gate answer names no commit, so check that no newer analysis arrived while reading it.
      const after = await sonar.getPullRequestAnalysis(projectKey, prNumber);
      if (after?.analysedSha === fixSha && after.analysisDate === before.analysisDate) {
        return {
          projectKey,
          pullRequest: prNumber,
          status,
          analysedSha: fixSha,
          analysisDate: after.analysisDate,
          checkedAt: new Date().toISOString()
        };
      }
    }
    lastSeen = before?.analysedSha ?? lastSeen;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  throw new Error(
    `Timed out waiting for a SonarQube analysis of ${fixSha} on pull request ${prNumber} of '${projectKey}' (last analysed: ${lastSeen}).`
  );
}
