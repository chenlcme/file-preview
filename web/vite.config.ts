import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

function pdfSupportFiles(): Plugin {
  const require = createRequire(import.meta.url);
  const pdfRoot = dirname(require.resolve("pdfjs-dist/package.json"));
  return {
    name: "pdf-support-files",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: ".gitkeep",
        source: "",
      });
      for (const directory of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
        const path = join(pdfRoot, directory);
        for (const file of readdirSync(path, { withFileTypes: true })) {
          if (file.isFile()) this.emitFile({
            type: "asset",
            fileName: `pdfjs/${directory}/${file.name}`,
            source: readFileSync(join(path, file.name)),
          });
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfSupportFiles()],
  build: {
    outDir: "../internal/webembed/dist",
    emptyOutDir: true,
    // Mermaid ships a generated parser as a single, separately loaded module.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (id.includes("/node_modules/katex/")) return "katex";
          if (id.includes("/node_modules/highlight.js/")) return "highlight";
          if (id.includes("/node_modules/@mermaid-js/parser/")) return "mermaid-parser";
          if (/\/node_modules\/(?:d3(?:-[^/]+)?|dagre-d3-es)\//.test(id)) return "diagram-layout";
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8080",
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (outgoing, incoming) => {
            const origin = incoming.headers.origin;
            const host = incoming.headers.host;
            // Preserve the backend's same-origin check when the dev proxy changes Host.
            if (
              incoming.method === "POST" &&
              incoming.url?.startsWith("/api/action/") &&
              host &&
              (origin === `http://${host}` || origin === `https://${host}`)
            ) {
              outgoing.setHeader("Origin", "http://127.0.0.1:8080");
            }
          });
        },
      },
    },
  },
});
