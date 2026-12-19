// Runs a night until it reaches the named stage, then hangs there until killed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveInside } from "../../src/util/safePath.js";
import { newWorld, startNight } from "../fakes/nightScenario.js";

const [runId, hangAt] = process.argv.slice(2);
if (!runId || !/^[A-Za-z0-9-]{1,64}$/.test(runId)) {
  console.error("Invalid or missing run id specified for runNightChild");
  process.exit(1);
}

const dir = resolveInside(os.tmpdir(), path.join(os.tmpdir(), "brownout-night-" + runId));
const world = newWorld();
world.during = async (stage) => {
  if (stage !== hangAt) return;
  fs.writeFileSync(path.join(dir, "hanging"), stage, "utf8");
  await new Promise(() => {
    setInterval(() => {}, 1000);
  });
};

startNight(dir, world).catch((err) => {
  console.error("runNightChild error:", err);
  process.exit(1);
});
