import { availableParallelism } from "node:os";

import { defineConfig } from "vitest/config";

// Local runs use half the cores so a laptop stays usable; CI keeps Vitest's default.
const localWorkers = process.env.CI
  ? {}
  : { maxWorkers: Math.max(1, Math.floor(availableParallelism() / 2)) };

export default defineConfig({
  test: {
    environment: "node",
    ...localWorkers,
    include: ["packages/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      include: ["packages/core/src/domain/**/*.ts"],
      exclude: [
        "packages/core/src/domain/**/*.test.ts",
        "packages/core/src/domain/**/*.d.ts",
      ],
      reporter: ["text", "json-summary", "html"],
      thresholds: {
        statements: 95,
        branches: 95,
      },
    },
  },
});
