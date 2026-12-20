import { runDocker } from "../util/exec.js";
import { sandboxUser } from "./user.js";

export interface EnsureSandboxInfraOptions {
  imageTag?: string;
  skipTirion?: boolean;
}

export async function ensureSandboxInfra(options: EnsureSandboxInfraOptions = {}): Promise<void> {
  const imageTag = options.imageTag ?? "latest";
  const skipTirion = options.skipTirion ?? false;
  const imageName = imageTag.includes(":") ? imageTag : `brownout-sandbox:${imageTag}`;
  const networkName = "brownout-egress";
  const proxyImageName = "brownout-proxy:latest";
  const proxyContainerName = "brownout-proxy";

  const { uid, gid } = sandboxUser();
  const buildArgs = ["build", "--build-arg", `SANDBOX_UID=${uid}`, "--build-arg", `SANDBOX_GID=${gid}`];
  if (skipTirion) {
    buildArgs.push("--build-arg", "SKIP_TIRION=1");
  }
  buildArgs.push("-t", imageName, "sandbox");
  await runDocker(buildArgs);

  await runDocker(["build", "-t", proxyImageName, "sandbox/proxy"]);

  try {
    await runDocker(["network", "inspect", networkName]);
  } catch {
    await runDocker(["network", "create", "--internal", networkName]);
  }

  const { stdout: inspectStdout } = await runDocker([
    "network",
    "inspect",
    "--format",
    "{{.Internal}}",
    networkName
  ]);

  if (inspectStdout.trim() !== "true") {
    throw new Error(
      `Docker network ${networkName} is not internal. Please remove it with 'docker network rm ${networkName}'.`
    );
  }

  try {
    await runDocker(["rm", "-f", proxyContainerName]);
  } catch {}

  await runDocker(["run", "-d", "--name", proxyContainerName, proxyImageName]);

  await runDocker(["network", "connect", networkName, proxyContainerName]);
}

export async function teardownSandboxInfra(_options: EnsureSandboxInfraOptions = {}): Promise<void> {
  const proxyContainerName = "brownout-proxy";
  const networkName = "brownout-egress";

  try {
    await runDocker(["rm", "-f", proxyContainerName]);
  } catch {}

  try {
    await runDocker(["network", "rm", networkName]);
  } catch {}
}
