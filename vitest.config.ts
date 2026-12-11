import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["packages/*/tests/**/*.test.ts", "tests/**/*.test.ts"],
    // Shared fleet host cap: an uncapped standalone run spawns 31 workers (#44009); CLI --maxWorkers still wins.
    maxWorkers: 2,
  },
})
