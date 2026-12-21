// What SonarQube says about a red gate. Every text is untrusted data: one line, no control characters or backticks.
import { cleanFact } from "../migrator/supervisor.js";
import { FailedCondition, MAX_ISSUES, SonarClient, SonarIssue } from "./sonar.js";

export interface SonarRead {
  sonarIssues?: SonarIssue[];
  failedConditions?: FailedCondition[];
  sonarReadError?: string;
}

export function cleanIssues(issues: readonly SonarIssue[] = []): SonarIssue[] {
  return issues.slice(0, MAX_ISSUES).map((i) => ({
    rule: cleanFact(String(i.rule)),
    severity: cleanFact(String(i.severity)),
    type: cleanFact(String(i.type)),
    file: cleanFact(String(i.file)),
    line: Number.isInteger(i.line) ? i.line : null,
    message: cleanFact(String(i.message))
  }));
}

export function cleanConditions(conditions: readonly FailedCondition[] = []): FailedCondition[] {
  return conditions.slice(0, MAX_ISSUES).map((c) => ({
    metric: cleanFact(String(c.metric)),
    comparator: cleanFact(String(c.comparator)),
    threshold: cleanFact(String(c.threshold)),
    actual: cleanFact(String(c.actual))
  }));
}

const problemText = (err: unknown) => cleanFact(err instanceof Error ? err.message : String(err));

/** Reads the open issues and failed conditions of a pull request. A failure is recorded, never thrown. */
export async function readSonarProblems(sonar: SonarClient, projectKey: string, prNumber: number): Promise<SonarRead> {
  const read: SonarRead = { sonarIssues: [], failedConditions: [] };
  const errors: string[] = [];
  try {
    read.sonarIssues = cleanIssues(await sonar.getIssues?.(projectKey, prNumber));
  } catch (err: unknown) {
    errors.push(`issues: ${problemText(err)}`);
  }
  try {
    read.failedConditions = cleanConditions(await sonar.getFailedConditions?.(projectKey, prNumber));
  } catch (err: unknown) {
    errors.push(`conditions: ${problemText(err)}`);
  }
  if (errors.length > 0) read.sonarReadError = errors.join("; ");
  return read;
}
