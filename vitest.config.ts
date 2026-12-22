import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules", "dist", ".reference/**"],
    setupFiles: ["test/setup.ts"],
    // A slow PC needs room: the default 5,000 ms was too short for a git test.
    testTimeout: 60_000,
    // On a PC fewer tests run at once; CI keeps the default.
    ...(process.env.CI ? {} : { maxWorkers: 2 }),
    // The Docker tests share one proxy container and network, so their files must not overlap.
    fileParallelism: process.env.BROWNOUT_DOCKER_TESTS !== "1"
  }
});
