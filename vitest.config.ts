import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    // tests/cli rebuilds apps/cli/dist (rm + build); other tests spawn that CLI, so run the CLI group first.
    projects: [
      { extends: true, test: { name: "cli", include: ["tests/cli/**/*.test.ts"], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: "app", include: ["tests/**/*.test.ts"], exclude: ["tests/cli/**"], sequence: { groupOrder: 1 } } },
    ],
    coverage: {
      enabled: true,
      provider: "v8",
      include: ["packages/core/src/**/*.ts"],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
})
