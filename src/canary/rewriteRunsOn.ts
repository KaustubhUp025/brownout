import { parseDocument, Scalar, YAMLMap, YAMLSeq } from "yaml";

export interface SkippedJob {
  job: string;
  runsOn: string;
  reason: string;
}

export interface RewriteResult {
  content: string;
  rewrittenJobs: string[];
  skippedJobs: SkippedJob[];
}

export function rewriteRunsOn(
  yamlText: string,
  fromLabel: string,
  toLabel: string
): RewriteResult {
  const doc = parseDocument(yamlText);
  const rewrittenJobs: string[] = [];
  const skippedJobs: SkippedJob[] = [];

  const fromSet = new Set(["ubuntu-latest", fromLabel]);

  // Track replacement ranges: { start: number, end: number, newText: string }
  const replacements: Array<{ start: number; end: number; newText: string }> = [];

  const jobsNode = doc.get("jobs");
  if (jobsNode && jobsNode instanceof YAMLMap) {
    for (const pair of jobsNode.items) {
      const jobId = String(pair.key);
      const jobValue = pair.value;

      if (jobValue && jobValue instanceof YAMLMap) {
        const runsOnPair = jobValue.items.find((item) => String(item.key) === "runs-on");
        if (runsOnPair && runsOnPair.value) {
          const valNode = runsOnPair.value;
          const valObj = valNode as { toJSON?: () => unknown } | null | undefined;
          const rawValue = typeof valObj?.toJSON === "function" ? valObj.toJSON() : String(valNode);
          const strValue = String(rawValue);

          if (strValue.includes("${{")) {
            skippedJobs.push({
              job: jobId,
              runsOn: strValue,
              reason: "unresolved expression"
            });
            continue;
          }

          if (typeof rawValue === "string") {
            if (fromSet.has(rawValue)) {
              if (valNode.range && Array.isArray(valNode.range) && valNode.range.length >= 2) {
                replacements.push({
                  start: valNode.range[0],
                  end: valNode.range[1],
                  newText: toLabel
                });
                rewrittenJobs.push(jobId);
              }
            }
          } else if (Array.isArray(rawValue)) {
            if (rawValue.some((item) => typeof item === "string" && item.includes("${{"))) {
              skippedJobs.push({
                job: jobId,
                runsOn: JSON.stringify(rawValue),
                reason: "unresolved expression"
              });
              continue;
            }

            if (valNode instanceof YAMLSeq) {
              let modified = false;
              for (const itemNode of valNode.items) {
                if (itemNode instanceof Scalar && fromSet.has(String(itemNode.value))) {
                  if (itemNode.range && Array.isArray(itemNode.range) && itemNode.range.length >= 2) {
                    replacements.push({
                      start: itemNode.range[0],
                      end: itemNode.range[1],
                      newText: toLabel
                    });
                    modified = true;
                  }
                }
              }
              if (modified) {
                rewrittenJobs.push(jobId);
              }
            }
          }
        }
      }
    }
  }

  // Apply replacements from back to front to preserve offsets
  replacements.sort((a, b) => b.start - a.start);

  let newContent = yamlText;
  for (const rep of replacements) {
    newContent = newContent.slice(0, rep.start) + rep.newText + newContent.slice(rep.end);
  }

  return {
    content: newContent,
    rewrittenJobs,
    skippedJobs
  };
}
