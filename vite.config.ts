import { resolve } from "node:path";
import viteFastify from "@fastify/vite/plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = import.meta.dirname;

// The frontend never imports server code. `__STATIC_MODE__` is a
// compile-time flag (Vite replaces it with a literal), so in static
// builds Rollup drops every scan/fetch branch entirely — the resulting
// bundle is safe to host anywhere (GitHub Pages, CDN, file server).
export default defineConfig(({ mode }) => {
  const isStatic = mode === "static";
  return {
    // Static builds deployed under a sub-path (GitHub Pages project sites,
    // CDN prefixes) set VITE_BASE=/your-repo/ — asset URLs follow it.
    base: process.env.VITE_BASE || "/",
    // @fastify/vite build half: emits the serialized runtime config the
    // Fastify plugin reads in production to serve this build. Skipped for
    // static builds so their output stays a plain dist/index.html tree.
    plugins: [react(), ...(isStatic ? [] : [viteFastify({ spa: true })])],
    define: {
      __STATIC_MODE__: JSON.stringify(isStatic),
    },
    resolve: {
      alias: {
        "@": resolve(here, "src"),
      },
    },
    // NOTE: no /api proxy — in integrated dev (`pnpm dev`) Fastify itself
    // serves the Vite dev middleware, so API and frontend share one origin.
    // The standalone `pnpm dev:ui` serves only the frontend (demo data);
    // scan buttons there report the offline hint until the server runs.
    server: {
      port: 5173,
      watch: {
        // DuckDB holds an exclusive lock on .persist-tracker/scans.duckdb on Windows;
        // exclude it from Vite's chokidar watcher to avoid EBUSY watcher errors.
        ignored: ["**/.persist-tracker/**"],
      },
    },
    build: {
      outDir: "dist",
      sourcemap: false,
    },
  };
});
