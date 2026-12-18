import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

// Vitest runs the main-process modules outside Electron, so tests can exercise
// the pure seams (e.g. OpenArtClient with a fake McpManager). The @core alias
// mirrors the electron.vite config; Vite resolves the NodeNext ".js" imports
// in core/src and app/src to their .ts sources.
export default defineConfig({
  resolve: {
    alias: { "@core": resolve(__dirname, "../core/src/index.ts") },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    setupFiles: ["test/setup-dom.ts"],
    // No test here starts Cascade. One that ever does starts it hidden: nothing a test runs may
    // open a window on the desktop (src/main/test-hidden.ts; test/test-hidden-guards.test.ts).
    env: { CASCADE_TEST_HIDDEN: "1" },
  },
});