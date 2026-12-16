import { builtinModules } from "node:module";
import { defineConfig } from "vite";

const nodeBuiltins = builtinModules.flatMap((m) => [m, `node:${m}`]);

export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: false,
    ssr: "server/index.ts",
    target: "node20",
    sourcemap: false,
    rollupOptions: {
      external: [...nodeBuiltins, "fastify", "@fastify/static", "@fastify/vite", "@duckdb/node-api", "trash"],
      output: {
        format: "esm",
        entryFileNames: "server.mjs",
      },
    },
  },
});
