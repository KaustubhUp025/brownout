import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules", "dist", ".reference/**"],
    setupFiles: ["test/setup.ts"],
    // The Docker tests share one proxy container and network, so their files must not overlap.
    fileParallelism: process.env.BROWNOUT_DOCKER_TESTS !== "1"
  }
});
