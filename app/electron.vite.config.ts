import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// The agent core lives in ../core and is bundled from TypeScript source via
// the @core alias (Vite resolves core's NodeNext ".js" imports to .ts files).
// npm dependencies (e.g. the MCP SDK) are externalized and loaded from
// node_modules at runtime; electron-builder packages production deps.
export default defineConfig({
  main: {
    // three is bundled, not loaded from node_modules: main uses only its Meshopt decoder (model3d/glb-plain.ts), an ES
    // module that this CommonJS bundle could not require.
    plugins: [externalizeDepsPlugin({ exclude: ["three"] })],
    resolve: {
      alias: { "@core": resolve(__dirname, "../core/src/index.ts") },
    },
    build: {
      rollupOptions: { input: resolve(__dirname, "src/main/index.ts") },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: { input: resolve(__dirname, "src/preload/index.ts") },
    },
  },
  renderer: {
    plugins: [react()],
    build: {
      // Two pages: the app, and the Mograph stage (the page the editor frames
      // and the recorder captures).
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/renderer/index.html"),
          "mograph-stage": resolve(__dirname, "src/renderer/mograph-stage.html"),
        },
      },
    },
  },
});
