import { GitHubClient } from "../github/gh.js";
import { parseWorkflows } from "./parseWorkflows.js";
import { ImageShiftManifest, ScoredJob, scoreJobRisk, sortScoredJobs } from "./scoreRisk.js";

export interface RunScoutOptions {
  repo: string;
  ref?: string;
  gh: GitHubClient;
  manifest: ImageShiftManifest;
}

export async function runScout({ repo, ref = "main", gh, manifest }: RunScoutOptions): Promise<ScoredJob[]> {
  const workflowFiles = await gh.listWorkflowFiles(repo, ref);
  const parsedWorkflows = parseWorkflows(workflowFiles);

  const scoredJobs: ScoredJob[] = [];
  for (const workflow of parsedWorkflows) {
    for (const job of workflow.jobs) {
      scoredJobs.push(scoreJobRisk(job, manifest));
    }
  }

  return sortScoredJobs(scoredJobs);
}
