import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      // Part 1 scope: the six engine modules. Part 2 (routes/components) can widen this.
      include: ["src/lib/engines/**"],
      reporter: ["text", "html"],
      thresholds: { lines: 85, functions: 85, branches: 80 },
    },
  },
  resolve: {
    alias: {
      // Mirrors tsconfig.json paths: { "@/*": ["./src/*"] }
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
