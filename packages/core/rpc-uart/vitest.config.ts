import { defineConfig } from "vitest/config";

// Without this, `vitest run` from inside the package inherits the root
// config, whose `include` is rooted at the repo (`packages/**/src/...`) and so
// matches nothing here — "No test files found", exit 1, and turbo then kills
// every other test task mid-run. Same arrangement as packages/logger.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
