// Runs a night until it reaches the named stage, `recheck`, or `guard-<step>` inside the real Guard, then hangs until
// killed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveInside } from "../../src/util/safePath.js";
import { guardedStages } from "../fakes/guardedNight.js";
import { RECHECK_TARGETS, newWorld, recheckWorld, startNight } from "../fakes/nightScenario.js";

const [runId, hangAt] = process.argv.slice(2);
if (!runId || !/^[A-Za-z0-9-]{1,64}$/.test(runId)) {
  console.error("Invalid or missing run id specified for runNightChild");
  process.exit(1);
}

const dir = resolveInside(os.tmpdir(), path.join(os.tmpdir(), "brownout-night-" + runId));
const world = hangAt === "recheck" ? recheckWorld() : newWorld();
const hangWhen = async (reached: string) => {
  if (reached !== hangAt) return;
  fs.writeFileSync(path.join(dir, "hanging"), reached, "utf8");
  await new Promise(() => {
    setInterval(() => {}, 1000);
  });
};
world.during = hangWhen;
const guarded = hangAt?.startsWith("guard-")
  ? { stages: guardedStages(world, dir, (step) => hangWhen(`guard-${step}`)) }
  : {};
const targets = hangAt === "recheck" ? { targets: RECHECK_TARGETS } : {};

startNight(dir, world, { ...guarded, ...targets }).catch((err) => {
  console.error("runNightChild error:", err);
  process.exit(1);
});
