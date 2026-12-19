// What the paid stages of a night need, checked before the night starts so that it does not fail hours later.
import { MODEL_KEY_ENV } from "../config/model.js";
import { isDockerAvailable } from "../sandbox/runner.js";

/** The names of what is missing. Values are never returned. */
export async function missingPrerequisites(
  env: NodeJS.ProcessEnv = process.env,
  dockerWorks: () => Promise<boolean> = isDockerAvailable
): Promise<string[]> {
  const missing = [MODEL_KEY_ENV, "SONAR_TOKEN"].filter((name) => !env[name]?.trim());
  if (!(await dockerWorks())) missing.push("a working Docker");
  return missing;
}
