import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  // Next.js preserves JSX for its compiler. Vite must transform it in tests.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    globals: true,
    include: ["src/**/*.test.ts"],
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      "server-only": path.resolve(import.meta.dirname, "./src/test/server-only-shim.ts"),
    },
  },
});
